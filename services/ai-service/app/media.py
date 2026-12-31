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
    LyricUnderstanding,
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


_IMAGERY_LEXICON: list[tuple[str, tuple[str, ...], str]] = [
    ("雨", ("雨", "rain", "raining"), "情绪的遮掩与释放"),
    ("光", ("光", "黎明", "晨", "light", "dawn", "shine"), "穿出困境的方向与希望"),
    ("夜", ("夜", "月光", "星空", "night", "moon", "star"), "独处、回望与未说出口的心事"),
    ("站台与列车", ("站台", "车站", "列车", "火车", "station", "train"), "相遇、错过与人生阶段的转换"),
    ("风", ("风", "wind", "breeze"), "无法握住却持续改变方向的力量"),
    ("海与潮汐", ("海", "潮", "浪", "sea", "ocean", "tide", "wave"), "反复靠近又退去的情绪"),
    ("花", ("花", "玫瑰", "flower", "rose", "bloom"), "短暂、盛放与记忆的保存"),
    ("梦", ("梦", "dream", "sleep"), "现实之外仍未完成的心愿"),
    ("道路", ("路", "远方", "旅途", "road", "way", "journey"), "离开与寻找之间的选择"),
    ("窗与门", ("窗", "门", "window", "door"), "隔开内外世界、等待被打开的关系"),
    ("时间与钟表", ("时间", "钟", "秒针", "昨天", "明天", "time", "clock", "yesterday", "tomorrow"), "无法停住却能被重新理解的过程"),
    ("回忆", ("回忆", "记忆", "曾经", "memory", "remember", "past"), "过去如何参与当下的选择"),
    ("火", ("火", "燃烧", "fire", "burn", "flame"), "消耗自己也要向前的热望"),
]

_THEME_LEXICON: list[tuple[str, tuple[str, ...], str]] = [
    ("告别与释怀", ("再见", "告别", "别回头", "离开", "goodbye", "farewell", "leave"), "承认失去，并带着记忆继续生活"),
    ("等待与重逢", ("等待", "重逢", "回来", "等你", "wait", "return", "reunion"), "在时间中确认一份关系是否仍然成立"),
    ("寻找与成长", ("寻找", "奔跑", "远方", "出发", "find", "run", "journey"), "穿过不确定，找到自己的方向"),
    ("爱与陪伴", ("拥抱", "相爱", "陪伴", "牵手", "love", "together", "embrace"), "在彼此的选择里获得勇气"),
    ("孤独与自洽", ("孤单", "一个人", "沉默", "alone", "lonely", "silence"), "学会与自己的回声相处"),
    ("珍惜当下", ("此刻", "现在", "今天", "当下", "now", "today", "present"), "看见正在发生、尚未失去的生活"),
]

_TIME_LEXICON = ("春", "夏", "秋", "冬", "清晨", "黎明", "黄昏", "夜晚", "昨天", "明天", "去年", "曾经", "spring", "summer", "autumn", "winter", "morning", "dawn", "night", "yesterday", "tomorrow")
_SPACE_LEXICON = ("城市", "街", "站台", "车站", "房间", "屋顶", "海", "山", "车窗", "路", "city", "street", "station", "room", "roof", "sea", "mountain", "road")


def _emotion_band(valence: float, arousal: float) -> str:
    if valence >= 0.25:
        return "明亮而高扬" if arousal >= 0.6 else "温暖而安定"
    if valence <= -0.25:
        return "激烈而冲突" if arousal >= 0.6 else "忧伤而内省"
    return "推动感强" if arousal >= 0.6 else "克制而沉静"


def understand_lyrics(
    lyrics: list[LyricLine],
    sections: list[SongSection],
    curve: list[EmotionPoint],
) -> LyricUnderstanding:
    """Derive an evidence-linked reading from the supplied lyrics.

    This is a local lexical reading, not a claim of a generative-model
    interpretation. The source is persisted so callers can label it honestly.
    """
    text = "\n".join(line.text for line in lyrics)
    lowered = text.lower()

    def hits(words: tuple[str, ...]) -> int:
        return sum(lowered.count(word.lower()) for word in words)

    imagery_scored = sorted(
        ((hits(words), name, gloss) for name, words, gloss in _IMAGERY_LEXICON),
        reverse=True,
    )
    imagery = [(count, name, gloss) for count, name, gloss in imagery_scored if count > 0]
    # Keep lexicon order as the tie breaker so equally frequent themes choose
    # the earlier, more specific farewell/interpretation reading.
    theme_hit, theme_name, theme_statement = max(
        ((hits(words), name, statement) for name, words, statement in _THEME_LEXICON),
        key=lambda item: item[0],
    )
    if theme_hit == 0:
        theme_name = "记忆与前行" if hits(("回忆", "memory", "明天", "tomorrow")) else "在变化中辨认自己"
        theme_statement = "让过去留下的线索，帮助人物做出面向当下的选择"

    first_person = hits(("我", "我的", "我们", "me", "my", "i ", "we "))
    second_person = hits(("你", "你的", "你们", "you", "your"))
    third_person = hits(("他", "她", "他们", "he ", "she ", "they "))
    if first_person >= second_person and first_person >= third_person:
        perspective = "第一人称：叙述者回望仍与自己有关的经历"
        characters = ["第一人称叙述者"] + (["被呼唤的‘你’"] if second_person else [])
    elif second_person >= first_person and second_person >= third_person:
        perspective = "第二人称：把听众放进被诉说者的位置"
        characters = ["言说者", "被呼唤的‘你’"]
    else:
        perspective = "第三人称：以旁观视角拼接人物行动"
        characters = ["歌中的行动者"]

    relationships = [
        "叙述者与‘你’之间存在回望、告别或重新确认的关系"
        if second_person
        else "主要关系发生在叙述者与其过去之间，并投射到同行者身上"
    ]
    if hits(("拥抱", "牵手", "陪伴", "together", "embrace")):
        relationships.append("陪伴为人物提供承受真相的空间")

    time_hits = [word for word in _TIME_LEXICON if word.lower() in lowered]
    space_hits = [word for word in _SPACE_LEXICON if word.lower() in lowered]
    time_and_space = []
    if time_hits:
        time_and_space.append("时间线索：" + "、".join(dict.fromkeys(time_hits[:5])))
    if space_hits:
        time_and_space.append("空间线索：" + "、".join(dict.fromkeys(space_hits[:5])))
    if not time_and_space:
        time_and_space = ["未出现明确时空，故事可在现实与心理空间之间切换"]

    valence = float(np.mean([point.valence for point in curve])) if curve else float(np.mean([float(line.metadata.get("valence", 0)) for line in lyrics]))
    arousal = float(np.mean([point.arousal for point in curve])) if curve else 0.45
    if len(curve) >= 6:
        third = max(1, len(curve) // 3)
        opening, ending = curve[:third], curve[-third:]
        opening_v, opening_a = float(np.mean([p.valence for p in opening])), float(np.mean([p.arousal for p in opening]))
        ending_v, ending_a = float(np.mean([p.valence for p in ending])), float(np.mean([p.arousal for p in ending]))
    else:
        opening_v, ending_v, opening_a, ending_a = valence, valence, arousal, arousal
    emotional_shift = f"由{_emotion_band(opening_v, opening_a)}转向{_emotion_band(ending_v, ending_a)}"
    if ending_v >= 0.2:
        ending_tendency = "倾向带着理解继续出发的温暖或释然结局"
    elif ending_v <= -0.2:
        ending_tendency = "倾向保留遗憾的开放式结局，让未完成成为余韵"
    else:
        ending_tendency = "倾向留白与顿悟并存的开放式结局"

    metaphor_pool = [f"「{name}」可读作{gloss}" for _, name, gloss in imagery[:4]]
    if not metaphor_pool:
        metaphor_pool = ["歌词尚未提供稳定意象，需在故事创作中主动建立可重复的视觉母题"]
    conflict = f"人物被「{theme_name}」牵动，想保留熟悉的状态，却必须通过一次主动选择完成{theme_statement}。"

    evidence: list[str] = []
    if imagery:
        top_word = imagery[0][1].split("与")[0]
        evidence = [line.text[:64] for line in lyrics if top_word in line.text][:3]
    if not evidence and lyrics:
        evidence = [lyrics[0].text[:64], lyrics[-1].text[:64]]
    coverage = sum(1 for line in lyrics if any(name.split("与")[0] in line.text for _, name, _ in imagery[:3]))
    confidence = round(min(0.92, 0.32 + min(0.28, len(lyrics) * 0.025) + min(0.2, theme_hit * 0.04) + min(0.12, coverage / max(1, len(lyrics)) * 0.12)), 3)
    return LyricUnderstanding(
        core_theme=f"{theme_name}：{theme_statement}。",
        narrative_perspective=perspective,
        main_characters=characters,
        relationships=relationships,
        time_and_space=time_and_space,
        emotional_shift=emotional_shift,
        key_imagery=[f"{name}（{count} 次）" for count, name, _ in imagery[:6]],
        metaphors=metaphor_pool,
        story_conflict=conflict,
        ending_tendency=ending_tendency,
        evidence=evidence,
        confidence=confidence,
    )


def emotion_curve(samples: np.ndarray, sample_rate: int, duration: float, lyrics: list[LyricLine], sections: list[SongSection]) -> list[EmotionPoint]:
    frames = min(120, max(12, int(duration / 2)))
    hop = max(1, len(samples) // frames)
    chunks = [samples[i * hop : (i + 1) * hop].astype(np.float64) for i in range(frames)]
    rms = np.array([np.sqrt(np.mean(chunk**2)) if len(chunk) else 0.0 for chunk in chunks])
    brightness_values: list[float] = []
    flux_values: list[float] = []
    timbre_values: list[float] = []
    harmonic_bias: list[float] = []
    chroma_clarity: list[float] = []
    previous_shape: np.ndarray | None = None
    for chunk in chunks:
        analysis = chunk[: min(len(chunk), 32768)]
        if len(analysis) < 32:
            brightness_values.append(0.5)
            flux_values.append(0.0)
            timbre_values.append(0.0)
            harmonic_bias.append(0.0)
            chroma_clarity.append(0.0)
            continue
        windowed = analysis * np.hanning(len(analysis))
        frequencies = np.fft.rfftfreq(len(windowed), 1 / sample_rate)
        power = np.abs(np.fft.rfft(windowed)) ** 2
        audible = (frequencies >= 55) & (frequencies <= 2400)
        audible_power = power[audible]
        audible_freqs = frequencies[audible]
        total_power = float(np.sum(audible_power))
        zero_crossings = float(np.count_nonzero(np.diff(np.signbit(analysis[: min(len(analysis), sample_rate * 2)])))) / max(1, len(analysis[: min(len(analysis), sample_rate * 2)]) - 1)
        timbre_values.append(max(0.0, min(1.0, zero_crossings / 0.22)))
        if total_power <= 1e-12:
            brightness_values.append(0.5)
            flux_values.append(0.0)
            harmonic_bias.append(0.0)
            chroma_clarity.append(0.0)
            previous_shape = None
            continue
        centroid = float(np.sum(audible_freqs * audible_power) / total_power)
        brightness_values.append(max(0.0, min(1.0, centroid / 2400.0)))
        shape = audible_power / total_power
        flux_values.append(float(np.mean(np.abs(shape - previous_shape))) if previous_shape is not None else 0.0)
        previous_shape = shape
        midi = 69 + 12 * np.log2(np.maximum(audible_freqs, 1.0) / 440.0)
        pitch_class = np.mod(np.rint(midi).astype(np.int64), 12)
        chroma = np.bincount(pitch_class, weights=audible_power, minlength=12)
        chroma /= max(float(np.sum(chroma)), 1e-12)
        major = max(float(np.mean(chroma[np.mod(root + np.array([0, 4, 7]), 12)])) for root in range(12))
        minor = max(float(np.mean(chroma[np.mod(root + np.array([0, 3, 7]), 12)])) for root in range(12))
        harmonic_bias.append((major - minor) / max(major + minor, 1e-12))
        chroma_clarity.append(max(0.0, min(1.0, (float(np.max(chroma)) - 1 / 12) / (11 / 12))))
    energy_curve = _normalise(rms)
    flux_curve = _normalise(np.asarray(flux_values))
    points: list[EmotionPoint] = []
    for index in range(frames):
        timestamp = index * duration / frames
        lyric_valence = [float(line.metadata.get("valence", 0)) for line in lyrics if line.start_time is not None and abs(line.start_time - timestamp) < 2.5]
        brightness = brightness_values[index]
        audio_valence = float(np.clip(harmonic_bias[index] * 0.72 + (brightness - 0.5) * 0.4 + (chroma_clarity[index] - 0.5) * 0.18, -1, 1))
        if lyric_valence:
            valence = float(np.clip(np.mean(lyric_valence) * 0.65 + audio_valence * 0.35, -1, 1))
        else:
            valence = audio_valence
        energy = float(np.clip(energy_curve[index] * 0.54 + brightness * 0.18 + flux_curve[index] * 0.16 + timbre_values[index] * 0.12, 0, 1))
        intensity = min(1.0, energy * 0.72 + abs(valence) * 0.35)
        if valence >= 0.35:
            label = "明亮" if energy > 0.6 else "温暖"
        elif valence <= -0.35:
            label = "澎湃" if energy > 0.65 else "忧伤"
        else:
            label = "激昂" if energy > 0.7 else "内省"
        points.append(EmotionPoint(timestamp=round(timestamp, 3), valence=round(max(-1, min(1, valence)), 3), arousal=round(energy, 3), intensity=round(intensity, 3), emotion_label=label, source="audio+lyrics" if lyric_valence else "audio-features"))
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


async def probe_audio(audio_path: str, settings) -> dict:
    path = Path(audio_path).expanduser().resolve()
    if not path.is_file():
        raise ServiceError("FILE_NOT_FOUND", f"音频文件不存在：{path}", 404)
    probe, _ = await _run_process(
        settings.ffprobe,
        "-v",
        "error",
        "-show_entries",
        "format=duration,format_name:stream=codec_name,sample_rate,channels,duration",
        "-of",
        "json",
        str(path),
        timeout=30,
    )
    try:
        info = json.loads(probe.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ServiceError("FILE_INVALID", "无法解析音频元数据", 422) from exc
    streams = info.get("streams", [])
    audio_stream = next((stream for stream in streams if stream.get("sample_rate")), {})
    format_info = info.get("format", {})
    raw_duration = format_info.get("duration", audio_stream.get("duration", 0))
    try:
        duration = max(0.0, float(raw_duration))
    except (TypeError, ValueError):
        duration = 0.0
    return {
        "duration": round(duration, 3),
        "sample_rate": int(audio_stream.get("sample_rate", 0) or 0),
        "channels": int(audio_stream.get("channels", 0) or 0),
        "format": str(format_info.get("format_name", path.suffix.lstrip("."))),
        "codec": str(audio_stream.get("codec_name", "unknown")),
    }


async def analyze_audio(audio_path: str, audio_asset_id: str, lyrics_text: str | None, options: AnalyzeOptions, settings) -> MusicAnalysis:
    path = Path(audio_path).expanduser().resolve()
    if not path.is_file():
        raise ServiceError("FILE_NOT_FOUND", f"音频文件不存在：{path}", 404)
    audio_info = await probe_audio(audio_path, settings)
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
    lyric_understanding = understand_lyrics(lyrics, sections, emotion) if lyrics else None
    signal_confidence = min(1.0, len(samples) / (sample_rate * 20)) * 0.82
    return MusicAnalysis(
        id=new_id(), audio_asset_id=audio_asset_id, duration=round(duration, 3), bpm=bpm, time_signature="4/4",
        beats=beats, sections=sections, lyrics=lyrics, emotion_curve=emotion,
        lyric_understanding=lyric_understanding,
        confidence=round(signal_confidence, 3),
        metadata={"sample_rate": audio_info["sample_rate"] or sample_rate, "channels": audio_info["channels"] or 1, "format": audio_info["format"] or path.suffix.lstrip("."), "codec": audio_info["codec"], "analyzer": "melodystory-signal-v2", "emotion_features": ["rms", "spectral_centroid", "spectral_flux", "timbre_zero_crossing", "chroma_major_minor", "lyrics_valence"], "waveform": waveform_peaks(samples)},
    )
