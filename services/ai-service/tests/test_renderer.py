from __future__ import annotations

import asyncio
import hashlib
import json
import shutil
import subprocess
from pathlib import Path

import pytest
from PIL import Image
from pydantic import ValidationError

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


def test_render_applies_transitions_and_preserves_the_requested_music_duration(audio_fixture, tmp_path: Path):
    audio = tmp_path / "song.wav"
    shutil.copyfile(audio_fixture, audio)
    for name, color in (("red.png", "#c43b3b"), ("green.png", "#3f9a67"), ("blue.png", "#3d69bd"), ("yellow.png", "#d6ad3f")):
        Image.new("RGB", (320, 180), color).save(tmp_path / name)
    subprocess.run(
        ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-loop", "1", "-i", str(tmp_path / "green.png"), "-t", "1", "-r", "12", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(tmp_path / "green.mp4")],
        check=True,
        timeout=15,
    )
    request = RenderRequest(
        project_id="project-1",
        project_dir=str(tmp_path),
        audio_path=audio.name,
        clips=[
            RenderClip(start=0, end=1, image_path="red.png", transition_type="fade", transition_duration=0.2),
            RenderClip(start=1, end=2, video_path="green.mp4", source_start=0, source_end=1, transition_type="dissolve", transition_duration=0.4),
            RenderClip(start=2, end=3, image_path="blue.png", transition_type="wipe_left", transition_duration=0.4),
            RenderClip(start=3, end=4, image_path="yellow.png", transition_type="slide_left", transition_duration=0.4),
        ],
        subtitles=[RenderSubtitle(start=0.5, end=2.5, text="转场时仍然保留字幕")],
        duration=4.5,
        width=320,
        height=180,
        fps=12,
        output_name="transitions.mp4",
    )
    result = asyncio.run(render_movie(request, "ffmpeg", _noop_progress))
    output = tmp_path / result["relative_path"]
    assert output.is_file() and output.stat().st_size > 0
    assert result["duration"] == 4.5
    assert result["transition_count"] == 4
    assert result["subtitle_path"] is not None
    assert (tmp_path / result["subtitle_path"]).is_file()
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name", "-of", "json", str(output)],
        check=True,
        capture_output=True,
        text=True,
        timeout=15,
    )
    metadata = json.loads(probe.stdout)
    assert abs(float(metadata["format"]["duration"]) - 4.5) < 0.15
    streams = {(stream["codec_type"], stream["codec_name"]) for stream in metadata["streams"]}
    assert ("video", "h264") in streams and ("audio", "aac") in streams and ("subtitle", "mov_text") in streams


def test_render_rejects_transition_longer_than_its_clip(audio_fixture, tmp_path: Path):
    audio = tmp_path / "song.wav"
    shutil.copyfile(audio_fixture, audio)
    invalid = RenderRequest(
        project_id="project-1",
        project_dir=str(tmp_path),
        audio_path=audio.name,
        clips=[RenderClip(start=0, end=0.5, transition_type="dissolve", transition_duration=0.8)],
        duration=1,
        width=320,
        height=180,
        fps=12,
    )
    with pytest.raises(ServiceError) as invalid_transition:
        asyncio.run(render_movie(invalid, "missing-ffmpeg", _noop_progress))
    assert invalid_transition.value.code == "INVALID_REQUEST"
    assert "转场不能长于片段" in invalid_transition.value.message


def test_render_contract_rejects_ambiguous_media_and_oversized_output_names():
    with pytest.raises(ValidationError, match="不能同时指定图片和视频"):
        RenderClip(start=0, end=1, image_path="frame.png", video_path="shot.mp4")
    with pytest.raises(ValidationError, match="不能为空"):
        RenderClip(start=0, end=1, image_path="   ")
    with pytest.raises(ValidationError):
        RenderRequest(project_id="project-1", project_dir="project", audio_path="song.wav", clips=[], output_name="x" * 121)


def test_transition_after_a_gap_keeps_scheduled_boundaries_and_music_duration(audio_fixture, tmp_path: Path):
    audio = tmp_path / "song.wav"
    shutil.copyfile(audio_fixture, audio)
    Image.new("RGB", (320, 180), "#c43b3b").save(tmp_path / "first.png")
    Image.new("RGB", (320, 180), "#3d69bd").save(tmp_path / "second.png")
    request = RenderRequest(
        project_id="project-1",
        project_dir=str(tmp_path),
        audio_path=audio.name,
        clips=[
            RenderClip(start=0, end=1, image_path="first.png"),
            RenderClip(start=1.5, end=2.5, image_path="second.png", transition_type="wipe_left", transition_duration=0.4),
        ],
        duration=3,
        width=320,
        height=180,
        fps=12,
        output_name="gap-transition.mp4",
    )
    result = asyncio.run(render_movie(request, "ffmpeg", _noop_progress))
    output = tmp_path / result["relative_path"]
    assert output.is_file() and output.stat().st_size > 0
    assert result["duration"] == 3 and result["transition_count"] == 1
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(output)],
        check=True,
        capture_output=True,
        text=True,
        timeout=15,
    )
    assert abs(float(probe.stdout.strip()) - 3) < 0.15
