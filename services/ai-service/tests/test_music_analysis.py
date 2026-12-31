from __future__ import annotations

import asyncio

import numpy as np
import pytest

from app.config import Settings
from app.media import analyze_audio
from app.schemas import AnalyzeOptions


def test_signal_analysis_produces_editable_structured_result(audio_fixture, lrc_fixture, tmp_path):
    settings = Settings(None, tmp_path, "ffmpeg", "ffprobe", 1)
    result = asyncio.run(analyze_audio(str(audio_fixture), "asset-audio", lrc_fixture, AnalyzeOptions(), settings))

    assert 117 <= result.bpm <= 123
    assert abs(result.duration - 24) < 0.1
    assert len(result.beats) >= 40
    assert all(0 <= beat.timestamp < result.duration for beat in result.beats)
    assert len(result.sections) >= 2
    assert result.sections[0].start_time == 0
    assert result.sections[-1].end_time == pytest.approx(result.duration, abs=0.02)
    assert [line.text for line in result.lyrics][0] == "雨落在旧站台的玻璃上"
    assert result.lyrics[0].start_time == 0
    assert len(result.lyrics) == 7
    assert len(result.emotion_curve) >= 12
    assert all(-1 <= point.valence <= 1 for point in result.emotion_curve)
    assert result.metadata["analyzer"] == "melodystory-signal-v2"
    assert {"rms", "spectral_centroid", "chroma_major_minor", "lyrics_valence"}.issubset(result.metadata["emotion_features"])
    waveform = result.metadata["waveform"]
    assert len(waveform) == 144
    assert all(0 <= value <= 1 for value in waveform)
    assert max(waveform) == 1
    assert max(waveform) - min(waveform) > 0.2
    understanding = result.lyric_understanding
    assert understanding is not None
    assert understanding.source == "local-lexical-v1"
    assert "告别" in understanding.core_theme or "记忆" in understanding.core_theme
    assert understanding.key_imagery and any("雨" in item or "光" in item for item in understanding.key_imagery)
    assert understanding.main_characters and understanding.relationships and understanding.time_and_space
    assert understanding.metaphors and understanding.story_conflict and understanding.ending_tendency
    assert understanding.emotional_shift and understanding.evidence
    assert 0 < understanding.confidence <= 0.92


def test_emotion_curve_combines_harmonic_brightness_timbre_and_dynamics():
    from app.media import emotion_curve

    sample_rate = 22050
    duration = 8
    time_axis = np.arange(sample_rate * duration, dtype=np.float64) / sample_rate
    pulse = 0.7 + 0.3 * np.sin(2 * np.pi * 2 * time_axis)
    major = pulse * (np.sin(2 * np.pi * 261.63 * time_axis) + np.sin(2 * np.pi * 329.63 * time_axis) + np.sin(2 * np.pi * 392.0 * time_axis))
    minor = pulse * (np.sin(2 * np.pi * 261.63 * time_axis) + np.sin(2 * np.pi * 311.13 * time_axis) + np.sin(2 * np.pi * 392.0 * time_axis))

    major_curve = emotion_curve(major, sample_rate, duration, [], [])
    minor_curve = emotion_curve(minor, sample_rate, duration, [], [])

    assert all(point.source == "audio-features" for point in major_curve)
    assert np.mean([point.valence for point in major_curve]) > np.mean([point.valence for point in minor_curve]) + 0.05
    assert any(point.arousal != major_curve[0].arousal for point in major_curve[1:])


def test_plain_lyrics_receive_deterministic_timing():
    from app.media import parse_lyrics
    from app.schemas import SongSection

    sections = [SongSection(id="full", section_type="full", start_time=0, end_time=30, confidence=1, order_index=0)]
    lines = parse_lyrics("first line\nsecond line\nthird line", 30, sections)
    assert [round(line.start_time, 2) for line in lines] == [0, 10, 20]
    assert lines[-1].end_time == 30


def test_lrc_timestamps_after_audio_end_are_ignored():
    from app.media import parse_lyrics

    lines = parse_lyrics("[00:01.00]inside\n[00:20.00]outside", 10, [])
    assert [(line.text, line.start_time, line.end_time) for line in lines] == [("inside", 1.0, 10.0)]
    assert parse_lyrics("[00:20.00]outside", 10, []) == []


def test_srt_lyrics_keep_explicit_timing_bom_crlf_and_multiline_text():
    from app.media import parse_lyrics
    from app.schemas import SongSection

    sections = [
        SongSection(id="verse", section_type="verse", start_time=0, end_time=4, confidence=1, order_index=0),
        SongSection(id="chorus", section_type="chorus", start_time=4, end_time=30, confidence=1, order_index=1),
    ]
    srt = (
        "\ufeff1\r\n00:00:01,250 --> 00:00:03,750\r\n雨落在旧站台\r\n玻璃上有光\r\n\r\n"
        "2\r\n00:00:04.000 --> 00:00:07.500 align:start position:10%\r\n<i>拥抱</i> &amp; goodbye\r\n"
    )

    lines = parse_lyrics(srt, 30, sections)

    assert [line.text for line in lines] == ["雨落在旧站台 玻璃上有光", "拥抱 & goodbye"]
    assert [(line.start_time, line.end_time) for line in lines] == [(1.25, 3.75), (4.0, 7.5)]
    assert [line.section_id for line in lines] == ["verse", "chorus"]
    assert [line.metadata["source"] for line in lines] == ["srt_timing", "srt_timing"]


def test_srt_lyrics_clip_to_audio_duration_and_reject_broken_timecodes():
    from app.errors import ServiceError
    from app.media import parse_lyrics

    lines = parse_lyrics(
        "1\n00:00:09,500 --> 00:00:12,000\nlast line\n\n2\n00:00:13,000 --> 00:00:15,000\noutside\n",
        10,
        [],
    )
    assert [(line.start_time, line.end_time) for line in lines] == [(9.5, 10.0)]

    with pytest.raises(ServiceError) as error:
        parse_lyrics("1\n00:00:05,000 --> 00:00:04,000\ninvalid\n", 10, [])
    assert error.value.code == "FILE_INVALID"

    with pytest.raises(ServiceError) as malformed:
        parse_lyrics(
            "1\n00:00:01,000 --> 00:00:02,000\nvalid\n\n2\n00:03,000 --> 00:04,000\nmissing hours\n",
            10,
            [],
        )
    assert malformed.value.code == "FILE_INVALID"
