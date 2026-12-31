from __future__ import annotations

import asyncio
import html
import json
import math
import re
from collections import Counter
from pathlib import Path

import numpy as np

from .errors import ServiceError
from .protocol import new_id, terminate_process
from .schemas import (
    AnalyzeOptions,
    BeatEvent,
    EmotionPoint,
    LyricLine,
    MusicAnalysis,
    SongSection,
)

_LRC_TIME = re.compile(r"\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]")
_LRC_METADATA = re.compile(r"^\[[a-zA-Z]{1,16}:.*\]$")
_SRT_TIME = re.compile(
    r"^(\d{1,3}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*"
    r"(\d{1,3}):(\d{2}):(\d{2})[,.](\d{1,3})(?:\s+.*)?$"
)
_SRT_SIGNAL = re.compile(r"(?m)^\s*\d{1,3}:\d{2}(?::\d{2})?[,.]\d{1,3}\s*-->")


def _subtitle_milliseconds(hours: str, minutes: str, seconds: str, fraction: str) -> int:
    return (
        int(hours) * 3_600_000
        + int(minutes) * 60_000
        + int(seconds) * 1_000
        + int((fraction + "000")[:3])
    )


def _parse_srt(text: str) -> list[tuple[float, float, str]]:
    """Parse SRT cues while preserving each cue's explicit end time."""
    lines = text.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n").split("\n")
    cues: list[tuple[float, float, str]] = []
    index = 0
    while index < len(lines):
        timing = _SRT_TIME.match(lines[index].strip())
        if not timing:
            index += 1
            continue
        groups = timing.groups()
        if int(groups[1]) >= 60 or int(groups[2]) >= 60 or int(groups[5]) >= 60 or int(groups[6]) >= 60:
            raise ServiceError("FILE_INVALID", "SRT 时间码中的分钟或秒数超出范围", 422)
        start_ms = _subtitle_milliseconds(*groups[:4])
        end_ms = _subtitle_milliseconds(*groups[4:])
        if end_ms <= start_ms:
            raise ServiceError("FILE_INVALID", "SRT 字幕的结束时间必须晚于开始时间", 422)
        index += 1
        body: list[str] = []
        while index < len(lines):
            line = lines[index].strip()
            if not line:
                index += 1
                break
            if _SRT_TIME.match(line):
                if body and body[-1].isdigit():
                    body.pop()
                break
            if line.isdigit() and index + 1 < len(lines) and _SRT_TIME.match(lines[index + 1].strip()):
                break
            body.append(line)
            index += 1
        content = html.unescape(re.sub(r"<[^>]+>", "", " ".join(body))).strip()
        if content:
            cues.append((start_ms / 1000, end_ms / 1000, content))
    if len(cues) != len(_SRT_SIGNAL.findall(text)):
        raise ServiceError("FILE_INVALID", "SRT 文件包含无效或空白字幕时间码", 422)
    return cues


async def _run_process(*args: str, timeout: int = 180) -> tuple[bytes, bytes]:
    try:
        process = await asyncio.create_subprocess_exec(
            *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
        )
    except FileNotFoundError as exc:
        raise ServiceError("MODEL_UNAVAILABLE", f"找不到媒体程序：{args[0]}", 503) from exc
    try:
        stdout, stderr = await asyncio.wait_for(process.communicate(), timeout=timeout)
    except asyncio.CancelledError:
        await terminate_process(process)
        raise
    except TimeoutError as exc:
        await terminate_process(process)
        raise ServiceError("MODEL_TIMEOUT", "媒体处理超时", 504) from exc
    if process.returncode != 0:
        raise ServiceError("FILE_INVALID", stderr.decode("utf-8", errors="replace")[-800:], 422)
    return stdout, stderr


def _moving_average(values: np.ndarray, size: int) -> np.ndarray:
    if len(values) == 0:
        return values
    size = max(1, min(size, len(values)))
    kernel = np.ones(size, dtype=np.float64) / size
    return np.convolve(values, kernel, mode="same")


def _normalise(values: np.ndarray) -> np.ndarray:
    low, high = np.percentile(values, [5, 95]) if len(values) else (0.0, 0.0)
    if high - low < 1e-9:
        return np.zeros_like(values)
    return np.clip((values - low) / (high - low), 0, 1)


def estimate_bpm(samples: np.ndarray, sample_rate: int) -> tuple[float, np.ndarray]:
    hop = 512
    window = 1024
    frames = max(1, 1 + (len(samples) - window) // hop)
    if len(samples) < window or frames < 16:
        return 120.0, np.zeros(1)
    # Energy flux is cheap, works for full songs and is sufficient for an editable first pass.
    reshaped = np.lib.stride_tricks.sliding_window_view(samples, window)[::hop]
    energy = np.sqrt(np.mean(reshaped.astype(np.float64) ** 2, axis=1))
    flux = np.maximum(0, np.diff(energy, prepend=energy[0]))
    onset = _normalise(_moving_average(flux, 3))
    onset = onset - onset.mean()
    frame_rate = sample_rate / hop
    min_lag, max_lag = int(frame_rate * 60 / 190), int(frame_rate * 60 / 55)
    max_lag = min(max_lag, len(onset) - 2)
    if max_lag <= min_lag:
        return 120.0, onset
    autocorr = np.array([np.dot(onset[:-lag], onset[lag:]) for lag in range(min_lag, max_lag + 1)])
    lag = int(np.argmax(autocorr)) + min_lag
    bpm = 60.0 * frame_rate / lag
    # Correct octave errors using a mild preference for the 85-150 BPM editing range.
    while bpm < 85:
        bpm *= 2
    while bpm > 155:
        bpm /= 2
    return float(round(bpm, 2)), onset


def _detect_beats(onset: np.ndarray, bpm: float, duration: float, sample_rate: int, hop: int) -> list[BeatEvent]:
    fallback = np.zeros(max(1, int(duration * 30) + 1))
    if len(onset) <= 2:
        onset = fallback
    frame_rate = sample_rate / hop
    period = 60.0 / bpm
    # Search phase on a quantised grid. Energy-flux peaks make the estimate responsive to syncopation.
    best_phase, best_score = 0.0, -math.inf
    for phase in np.linspace(0, period, 48, endpoint=False):
        positions = np.arange(phase, duration, period)
        indexes = np.minimum((positions * frame_rate).astype(int), len(onset) - 1)
        score = float(onset[indexes].sum() / max(1, len(indexes)))
        if score > best_score:
            best_phase, best_score = float(phase), score
    beats: list[BeatEvent] = []
    for index, timestamp in enumerate(np.arange(best_phase, duration, period)):
        frame = min(int(timestamp * frame_rate), len(onset) - 1)
        local = onset[max(0, frame - 1) : min(len(onset), frame + 2)]
        strength = float(np.max(local)) if len(local) else 0.0
        beats.append(
            BeatEvent(
                timestamp=round(float(timestamp), 4),
                beat_index=index,
                bar_index=index // 4,
                strength=round(max(0.2, min(1.0, strength)), 3),
                event_type="downbeat" if index % 4 == 0 else "beat",
            )
        )
    return beats


def _section_labels(count: int) -> list[str]:
    patterns = {
        1: ["verse"], 2: ["verse", "chorus"], 3: ["verse", "chorus", "outro"],
        4: ["intro", "verse", "chorus", "outro"],
        5: ["intro", "verse", "chorus", "bridge", "outro"],
        6: ["intro", "verse", "pre_chorus", "chorus", "bridge", "outro"],
        7: ["intro", "verse", "pre_chorus", "chorus", "verse", "chorus", "outro"],
        8: ["intro", "verse", "pre_chorus", "chorus", "verse", "bridge", "chorus", "outro"],
    }
    return patterns.get(count, ["verse"] * count)


def detect_sections(onset: np.ndarray, bpm: float, duration: float, sample_rate: int, hop: int) -> list[SongSection]:
    count = min(8, max(1, int(round(duration / 28))))
    # Keep short audition clips understandable as a single section.
    if duration <= 24:
        count = 1 if duration < 12 else 2
    frame_rate = sample_rate / hop
    smooth = _moving_average(onset if len(onset) else np.zeros(1), max(1, int(frame_rate * 3)))
    period = 16 * 4 * 60 / bpm
    nominal = period if count > 1 and period * count <= duration * 1.45 else duration / count
    boundaries = [0.0]
    for index in range(1, count):
        target = index * duration / count
        candidates = np.arange(max(boundaries[-1] + 3, target * 0.78), min(duration - 3, target * 1.22), 0.25)
        if len(candidates) == 0:
            boundary = target
        else:
            frames = np.minimum((candidates * frame_rate).astype(int), len(smooth) - 1)
            # Prefer a local energy valley close to the nominal phrase boundary.
            penalty = np.abs(candidates - target) / max(1.0, target * 0.2)
            boundary = float(candidates[np.argmin(smooth[frames] + 0.07 * penalty)])
        boundaries.append(boundary)
    boundaries.append(duration)
    labels = _section_labels(count)
    sections: list[SongSection] = []
    for index, label in enumerate(labels):
        start, end = boundaries[index], boundaries[index + 1]
        start_frame, end_frame = int(start * frame_rate), max(int(end * frame_rate), int(start * frame_rate) + 1)
        energy = float(np.mean(smooth[start_frame : min(end_frame, len(smooth))])) if len(smooth) else 0.5
        sections.append(
            SongSection(
                id=new_id(), section_type=label, label={
                    "intro": "序曲", "verse": "主歌", "pre_chorus": "导歌", "chorus": "副歌",
                    "bridge": "桥段", "outro": "尾声",
                }.get(label, label), start_time=round(start, 3), end_time=round(end, 3),
                confidence=round(0.62 + 0.2 * (1 - min(1, abs((end - start) - nominal) / max(nominal, 1))), 3),
                order_index=index, energy=round(max(0, min(1, energy)), 3),
            )
        )
    energies = [section.energy for section in sections]
    if len(energies) > 1:
        low, high = min(energies), max(energies)
        for section in sections:
            section.energy = round((section.energy - low) / (high - low), 3) if high > low else 0.5
    return sections


_EMOTION_LEXICON: dict[str, tuple[float, list[str]]] = {
    "希望": (0.65, ["光", "黎明", "太阳", "梦", "fly", "light", "dawn", "dream", "rise"]),
    "眷恋": (0.38, ["回忆", "温柔", "拥抱", "岁月", "memory", "home", "stay", "heart"]),
    "忧伤": (-0.65, ["泪", "再见", "孤单", "失去", "雨", "tears", "goodbye", "alone", "lost", "rain"]),
    "炽热": (0.45, ["燃烧", "奔跑", "自由", "火焰", "fire", "run", "free", "burn"]),
    "迷茫": (-0.32, ["迷雾", "寻找", "远方", "夜", "silence", "shadow", "find", "night"]),
}


def parse_lyrics(text: str | None, duration: float, sections: list[SongSection]) -> list[LyricLine]:
    if not text or not text.strip():
        return []
    normalized = text.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
    if _SRT_SIGNAL.search(normalized):
        cues = _parse_srt(normalized)
        timed: list[tuple[float, float | None, str, str]] = [
            (min(duration, max(0.0, start)), min(duration, max(0.0, end)), content, "srt_timing")
            for start, end, content in cues
        ]
        timed = [entry for entry in timed if entry[1] > entry[0]]
        if not timed:
            raise ServiceError("FILE_INVALID", "SRT 字幕没有落在音频时长内", 422)
        plain_indexes: list[int] = []
    else:
        raw_lines = [line.strip() for line in normalized.split("\n") if line.strip()]
        timed = []
        for line in raw_lines:
            matches = _LRC_TIME.findall(line)
            content = _LRC_TIME.sub("", line).strip()
            if matches and content:
                for minute, second, fraction in matches:
                    millis = int((fraction + "000")[:3]) if fraction else 0
                    timed.append((int(minute) * 60 + int(second) + millis / 1000, None, content, "lrc_timing"))
            elif _LRC_METADATA.match(line):
                continue
            elif content:
                timed.append((-1.0, None, content, "estimated_timing"))
        timed.sort(key=lambda item: item[0])
        plain_indexes = [index for index, entry in enumerate(timed) if entry[0] < 0]
    # LRC metadata can contain timestamps after the decoded audio ends. They do
    # not form a valid lyric interval and must not leak into the analysis.
    timed = [entry for entry in timed if entry[0] < duration - 0.001]
    if not timed:
        return []
    if len(plain_indexes) == len(timed):
        step = duration / max(1, len(timed))
        timed = [(index * step, None, entry[2], entry[3]) for index, entry in enumerate(timed)]
    elif plain_indexes:
        cursor = 0.0
        assigned = []
        for stamp, end, content, source in timed:
            if stamp < 0:
                assigned.append((cursor, end, content, source))
                cursor += duration / max(1, len(timed))
            else:
                assigned.append((stamp, end, content, source))
                cursor = stamp
        timed = sorted(
            (min(stamp, max(0, duration - 0.1)), end, content, source)
            for stamp, end, content, source in assigned
        )
    result: list[LyricLine] = []
    lower_text = text.lower()
    for index, (start, explicit_end, content, source) in enumerate(timed):
        if explicit_end is not None:
            end = explicit_end
        else:
            following = timed[index + 1][0] if index + 1 < len(timed) else duration
            end = min(duration, max(start + 0.2, following))
        section = next((s for s in sections if s.start_time <= start < s.end_time), sections[-1] if sections else None)
        scores = []
        for label, (valence, words) in _EMOTION_LEXICON.items():
            hits = sum(1 for word in words if word in lower_text or word in content.lower())
            if hits:
                scores.append((hits, abs(valence), label, valence))
        dominant = max(scores, default=(0, 0, "平静", 0.0))
        result.append(
            LyricLine(
                id=new_id(), line_index=index, text=content, start_time=round(start, 3), end_time=round(end, 3),
                section_id=section.id if section else None, emotion=dominant[2],
                metadata={"valence": dominant[3], "source": source},
            )
        )
    return result


def emotion_curve(samples: np.ndarray, sample_rate: int, duration: float, lyrics: list[LyricLine], sections: list[SongSection]) -> list[EmotionPoint]:
    frames = min(120, max(12, int(duration / 2)))
    hop = max(1, len(samples) // frames)
    rms = np.array([np.sqrt(np.mean(samples[i * hop : (i + 1) * hop] ** 2)) for i in range(frames)])
    arousal = _normalise(rms)
    points: list[EmotionPoint] = []
    for index in range(frames):
        timestamp = index * duration / frames
        lyric_valence = [float(line.metadata.get("valence", 0)) for line in lyrics if line.start_time is not None and abs(line.start_time - timestamp) < 2.5]
        valence = float(np.mean(lyric_valence)) if lyric_valence else 0.08
        energy = float(arousal[index])
        intensity = min(1.0, energy * 0.72 + abs(valence) * 0.35)
        if valence >= 0.35:
            label = "明亮" if energy > 0.6 else "温暖"
        elif valence <= -0.35:
            label = "澎湃" if energy > 0.65 else "忧伤"
        else:
            label = "激昂" if energy > 0.7 else "内省"
        points.append(EmotionPoint(timestamp=round(timestamp, 3), valence=round(max(-1, min(1, valence)), 3), arousal=round(energy, 3), intensity=round(intensity, 3), emotion_label=label))
    return points


def waveform_peaks(samples: np.ndarray, bins: int = 144) -> list[float]:
    """Return a normalized RMS waveform that is compact enough for the project JSON."""
    if len(samples) == 0 or bins <= 0:
        return []
    chunks = np.array_split(samples, bins)
    rms = np.array(
        [float(np.sqrt(np.mean(chunk.astype(np.float64) ** 2))) if len(chunk) else 0.0 for chunk in chunks]
    )
    peak = float(np.max(rms)) if len(rms) else 0.0
    if peak <= 0:
        return [0.0] * bins
    return [round(float(value / peak), 3) for value in rms]


async def analyze_audio(audio_path: str, audio_asset_id: str, lyrics_text: str | None, options: AnalyzeOptions, settings) -> MusicAnalysis:
    path = Path(audio_path).expanduser().resolve()
    if not path.is_file():
        raise ServiceError("FILE_NOT_FOUND", f"音频文件不存在：{path}", 404)
    probe, _ = await _run_process(settings.ffprobe, "-v", "error", "-show_entries", "format=duration,format_name:stream=codec_name,sample_rate,channels", "-of", "json", str(path))
    info = json.loads(probe.decode("utf-8"))
    streams = info.get("streams", [])
    audio_stream = next((stream for stream in streams if stream.get("sample_rate")), {})
    raw, _ = await _run_process(settings.ffmpeg, "-v", "error", "-i", str(path), "-f", "f32le", "-ac", "1", "-ar", "22050", "pipe:1", timeout=240)
    samples = np.frombuffer(raw, dtype=np.float32)
    if len(samples) < 1024:
        raise ServiceError("FILE_INVALID", "音频内容为空或无法解码", 422)
    sample_rate = 22050
    duration = len(samples) / sample_rate
    bpm, onset = estimate_bpm(samples, sample_rate)
    beats = _detect_beats(onset, bpm, duration, sample_rate, 512) if options.detect_beats else []
    sections = detect_sections(onset, bpm, duration, sample_rate, 512) if options.detect_structure else [SongSection(id=new_id(), section_type="full", label="全曲", start_time=0, end_time=round(duration, 3), confidence=1, order_index=0, energy=0.5)]
    lyrics = parse_lyrics(lyrics_text, duration, sections) if options.analyze_lyrics else []
    emotion = emotion_curve(samples, sample_rate, duration, lyrics, sections) if options.detect_emotion else []
    signal_confidence = min(1.0, len(samples) / (sample_rate * 20)) * 0.82
    return MusicAnalysis(
        id=new_id(), audio_asset_id=audio_asset_id, duration=round(duration, 3), bpm=bpm, time_signature="4/4",
        beats=beats, sections=sections, lyrics=lyrics, emotion_curve=emotion,
        confidence=round(signal_confidence, 3),
        metadata={"sample_rate": int(audio_stream.get("sample_rate", sample_rate)), "channels": audio_stream.get("channels", 1), "format": info.get("format", {}).get("format_name", path.suffix.lstrip(".")), "codec": audio_stream.get("codec_name", "unknown"), "analyzer": "melodystory-signal-v1", "waveform": waveform_peaks(samples)},
    )
