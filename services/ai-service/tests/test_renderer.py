from __future__ import annotations

import asyncio
import hashlib
import shutil
from pathlib import Path

import pytest

from app.errors import ServiceError
from app.renderer import render_movie
from app.schemas import RenderClip, RenderRequest, RenderSubtitle


async def _noop_progress(*_args):
    return None


def test_repeated_render_names_create_distinct_immutable_files(audio_fixture, tmp_path: Path):
    audio = tmp_path / "song.wav"
    shutil.copyfile(audio_fixture, audio)

    def render(duration: float):
        request = RenderRequest(
            project_id="project-1",
            project_dir=str(tmp_path),
            audio_path=audio.name,
            clips=[RenderClip(start=0, end=duration, text="placeholder")],
            width=320,
            height=180,
            fps=12,
            output_name="same-name.mp4",
        )
        return asyncio.run(render_movie(request, "ffmpeg", _noop_progress))

    first = render(0.2)
    first_path = tmp_path / first["relative_path"]
    first_checksum = hashlib.sha256(first_path.read_bytes()).hexdigest()
    second = render(0.3)
    second_path = tmp_path / second["relative_path"]

    assert first["relative_path"] != second["relative_path"]
    assert first["relative_path"].startswith("renders/same-name-")
    assert first_path.is_file() and second_path.is_file()
    assert hashlib.sha256(first_path.read_bytes()).hexdigest() == first_checksum
    assert first["subtitle_path"] is None and second["subtitle_path"] is None


def test_render_rejects_overlapping_subtitles_and_mismatched_source_windows(audio_fixture, tmp_path: Path):
    audio = tmp_path / "song.wav"
    shutil.copyfile(audio_fixture, audio)
    overlapping = RenderRequest(
        project_id="project-1",
        project_dir=str(tmp_path),
        audio_path=audio.name,
        clips=[RenderClip(start=0, end=3)],
        subtitles=[RenderSubtitle(start=0, end=2, text="第一句"), RenderSubtitle(start=1.5, end=3, text="第二句")],
        width=320,
        height=180,
        fps=12,
    )
    with pytest.raises(ServiceError) as overlap:
        asyncio.run(render_movie(overlapping, "missing-ffmpeg", _noop_progress))
    assert overlap.value.code == "INVALID_REQUEST" and "字幕时间不能重叠" in overlap.value.message

    mismatched = RenderRequest(
        project_id="project-1",
        project_dir=str(tmp_path),
        audio_path=audio.name,
        clips=[RenderClip(start=0, end=2, source_start=0, source_end=3)],
        width=320,
        height=180,
        fps=12,
    )
    with pytest.raises(ServiceError) as window:
        asyncio.run(render_movie(mismatched, "missing-ffmpeg", _noop_progress))
    assert window.value.code == "INVALID_REQUEST" and "素材源时间" in window.value.message
