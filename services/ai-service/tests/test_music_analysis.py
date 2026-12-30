from __future__ import annotations

import asyncio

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
    assert result.metadata["analyzer"] == "melodystory-signal-v1"


def test_plain_lyrics_receive_deterministic_timing():
    from app.media import parse_lyrics
    from app.schemas import SongSection

    sections = [SongSection(id="full", section_type="full", start_time=0, end_time=30, confidence=1, order_index=0)]
    lines = parse_lyrics("first line\nsecond line\nthird line", 30, sections)
    assert [round(line.start_time, 2) for line in lines] == [0, 10, 20]
    assert lines[-1].end_time == 30
