from __future__ import annotations

import sys
import wave
from pathlib import Path

import numpy as np
import pytest


@pytest.fixture(scope="session")
def audio_fixture(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """A quiet tonal bed with clear 120 BPM clicks, written without external assets."""
    root = tmp_path_factory.mktemp("media")
    path = root / "click-track.wav"
    sample_rate, duration = 22050, 24
    time = np.arange(sample_rate * duration, dtype=np.float64) / sample_rate
    signal = 0.055 * np.sin(2 * np.pi * 220 * time) + 0.025 * np.sin(2 * np.pi * 330 * time)
    beat_interval = 0.5
    for start in np.arange(0, duration, beat_interval):
        index = int(start * sample_rate)
        length = min(int(0.055 * sample_rate), len(signal) - index)
        decay = np.exp(-np.linspace(0, 7, length))
        signal[index : index + length] += 0.72 * decay * np.sin(2 * np.pi * 950 * np.arange(length) / sample_rate)
    pcm = np.int16(np.clip(signal, -1, 1) * 32767)
    with wave.open(str(path), "wb") as target:
        target.setnchannels(1)
        target.setsampwidth(2)
        target.setframerate(sample_rate)
        target.writeframes(pcm.tobytes())
    return path


@pytest.fixture(scope="session")
def lrc_fixture() -> str:
    return """[00:00.00]雨落在旧站台的玻璃上
[00:04.00]我把回忆握成一束微光
[00:08.00]列车穿过没有名字的夜晚
[00:12.00]你在人海里轻声说别回头
[00:15.00]我看见黎明从缝隙里升起
[00:18.00]所有告别都变成了温柔的拥抱
[00:21.00]带着回声出发，向着光亮奔跑
"""
