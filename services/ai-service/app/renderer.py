from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass
from pathlib import Path

from .errors import ServiceError
from .protocol import new_id, terminate_process
from .schemas import RenderClip, RenderRequest


_XFADE_TRANSITIONS = {
    "dissolve": "dissolve",
    "fade": "fade",
    "wipe_left": "wipeleft",
    "slide_left": "slideleft",
}


@dataclass
class _Segment:
    kind: str
    media: str | None
    start: float
    end: float
    source_start: float = 0.0
    text: str = ""
    transition_type: str = "cut"
    transition_duration: float = 0.0

    @property
    def duration(self) -> float:
        return self.end - self.start


def _format_srt_time(seconds: float, after: float | None = None) -> str:
    millis = int(round(seconds * 1000))
    if after is not None:
        millis = max(millis, int(round(after * 1000)) + 1)
    hours, millis = divmod(millis, 3_600_000)
    minutes, millis = divmod(millis, 60_000)
    secs, millis = divmod(millis, 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d},{millis:03d}"


def _resolve_inside(root: Path, value: str) -> Path:
    candidate = Path(value)
    if not candidate.is_absolute():
        candidate = root / candidate
    candidate = candidate.resolve()
    if not candidate.is_relative_to(root):
        raise ServiceError("INVALID_REQUEST", "渲染素材不在授权项目目录内", 400)
    return candidate


def _incoming_transition(clip: RenderClip) -> tuple[str, float]:
    kind = "cut" if clip.transition_type == "soft_cut" else clip.transition_type
    if kind == "cut" or clip.transition_duration < 0.05:
        return "cut", 0.0
    return kind, clip.transition_duration


def _append_gap(segments: list[_Segment], start: float, end: float) -> None:
    if end > start + 0.02:
        segments.append(_Segment("color", None, start, end))


def _build_segments(request: RenderRequest, root: Path) -> tuple[list[_Segment], float]:
    clips = sorted(request.clips, key=lambda clip: clip.start)
    if not clips:
        raise ServiceError("INVALID_REQUEST", "时间轴没有可渲染片段", 422)
    implicit_total = max(clip.end for clip in clips)
    total = request.duration if request.duration is not None else implicit_total
    if total + 0.02 < implicit_total:
        raise ServiceError("INVALID_REQUEST", "画面片段超出设定的成片时长", 422)

    segments: list[_Segment] = []
    cursor = 0.0
    for clip in clips:
        if clip.end <= clip.start:
            raise ServiceError("INVALID_REQUEST", "片段结束时间必须晚于开始时间", 422)
        if clip.end > total + 0.02:
            raise ServiceError("INVALID_REQUEST", "画面片段超出设定的成片时长", 422)
        if clip.start < cursor - 0.02:
            raise ServiceError("INVALID_REQUEST", "渲染片段不能重叠", 422)
        _append_gap(segments, cursor, clip.start)
        if clip.source_end is not None and (
            clip.source_end <= clip.source_start
            or abs((clip.source_end - clip.source_start) - (clip.end - clip.start)) > 0.05
        ):
            raise ServiceError("INVALID_REQUEST", "渲染片段的素材源时间与时间轴时长不一致", 422)
        transition_type, transition_duration = _incoming_transition(clip)
        if transition_duration > 0:
            if transition_duration > clip.end - clip.start + 0.001:
                raise ServiceError("INVALID_REQUEST", "转场不能长于片段本身", 422)
            if clip.start > 0.02 and transition_duration > clip.start + 0.02:
                raise ServiceError("INVALID_REQUEST", "转场早于时间轴起点", 422)
        if clip.image_path:
            media = _resolve_inside(root, clip.image_path)
            if not media.is_file():
                raise ServiceError("FILE_NOT_FOUND", f"关键帧不存在：{clip.image_path}", 404)
            kind, source = "image", str(media)
        elif clip.video_path:
            media = _resolve_inside(root, clip.video_path)
            if not media.is_file():
                raise ServiceError("FILE_NOT_FOUND", f"视频素材不存在：{clip.video_path}", 404)
            kind, source = "video", str(media)
        else:
            kind, source = "color", None
        segments.append(
            _Segment(
                kind=kind,
                media=source,
                start=clip.start,
                end=clip.end,
                source_start=clip.source_start,
                text=clip.text,
                transition_type=transition_type,
                transition_duration=transition_duration,
            )
        )
        cursor = clip.end
    _append_gap(segments, cursor, total)
    if not segments:
        raise ServiceError("INVALID_REQUEST", "时间轴没有可渲染片段", 422)
    return segments, total


def _video_filters(
    segments: list[_Segment],
    width: int,
    height: int,
    fps: int,
    underlay_index: int | None,
) -> tuple[list[str], str]:
    filters: list[str] = []
    for index, segment in enumerate(segments):
        # A transition after the first segment overlaps the incoming clip by its
        # duration. Cloning its final frame supplies that handle without reading
        # beyond source_end, and keeps every scheduled boundary exact.
        tail = segment.transition_duration if index > 0 else 0.0
        tail_filter = f",tpad=stop_mode=clone:stop_duration={tail:.3f}" if tail > 0 else ""
        filters.append(
            f"[{index}:v]scale={width}:{height}:force_original_aspect_ratio=increase,"
            f"crop={width}:{height},fps={fps},format=yuv420p,setsar=1,"
            f"trim=duration={segment.duration:.3f}{tail_filter},"
            f"setpts=PTS-STARTPTS,settb=AVTB[v{index}]"
        )

    if underlay_index is not None:
        duration = min(segments[0].transition_duration, segments[0].duration)
        filters.append(
            f"[{underlay_index}:v]scale={width}:{height},fps={fps},format=yuv420p,setsar=1,"
            f"trim=duration={duration:.3f},setpts=PTS-STARTPTS,settb=AVTB[transition-base]"
        )

    composite = ""
    for index, segment in enumerate(segments):
        if index == 0:
            if segment.transition_duration > 0:
                kind = _XFADE_TRANSITIONS[segment.transition_type]
                duration = min(segment.transition_duration, segment.duration)
                filters.append(
                    f"[transition-base][v0]xfade=transition={kind}:"
                    f"duration={duration:.3f}:offset=0.000[composite0]"
                )
                composite = "composite0"
            else:
                composite = "v0"
            continue
        output = f"composite{index}"
        if segment.transition_duration > 0:
            kind = _XFADE_TRANSITIONS[segment.transition_type]
            offset = max(0.0, segment.start - segment.transition_duration)
            filters.append(
                f"[{composite}][v{index}]xfade=transition={kind}:"
                f"duration={segment.transition_duration:.3f}:offset={offset:.3f}[{output}]"
            )
        else:
            filters.append(f"[{composite}][v{index}]concat=n=2:v=1:a=0[{output}]")
        composite = output
    return filters, composite


async def render_movie(request: RenderRequest, ffmpeg: str, progress) -> dict:
    root = Path(request.project_dir).expanduser().resolve()
    audio = _resolve_inside(root, request.audio_path)
    if not audio.is_file():
        raise ServiceError("FILE_NOT_FOUND", "导出所需的音频文件不存在", 404)
    # Every render is a new immutable asset. Keep the requested name as a readable
    # prefix, but never reuse an existing path in renders/.
    safe_name = re.sub(r"[^A-Za-z0-9._-]", "-", request.output_name)
    safe_stem = safe_name[:-4] if safe_name.lower().endswith(".mp4") else safe_name
    safe_stem = safe_stem.strip("._-") or "render"
    safe_name = f"{safe_stem}-{new_id().split('-', 1)[0]}.mp4"
    renders = _resolve_inside(root, "renders")
    renders.mkdir(parents=True, exist_ok=True)
    output = _resolve_inside(root, f"renders/{safe_name}")
    width, height = request.width - request.width % 2, request.height - request.height % 2
    segments, total = _build_segments(request, root)

    srt_path = renders / f"{output.stem}.srt"
    subtitle_entries: list[tuple[float, float, str]] = []
    previous_subtitle_end = 0.0
    for subtitle in sorted(request.subtitles, key=lambda item: (item.start, item.end)):
        text = subtitle.text.strip()
        if not text:
            continue
        if subtitle.end <= subtitle.start:
            raise ServiceError("INVALID_REQUEST", "字幕结束时间必须晚于开始时间", 422)
        if subtitle.end > total + 0.05:
            raise ServiceError("INVALID_REQUEST", f"字幕时间 {subtitle.end:.3f}s 超出成片时长 {total:.3f}s", 422)
        if subtitle.start < previous_subtitle_end - 0.001:
            raise ServiceError("INVALID_REQUEST", "字幕时间不能重叠", 422)
        subtitle_entries.append((subtitle.start, subtitle.end, text))
        previous_subtitle_end = subtitle.end
    srt_content = "\n\n".join(
        f"{index}\n{_format_srt_time(start)} --> {_format_srt_time(end, start)}\n{text}"
        for index, (start, end, text) in enumerate(subtitle_entries, 1)
    )
    if subtitle_entries:
        srt_path.write_text(srt_content, "utf-8")

    command = [ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-progress", "pipe:1", "-nostats"]
    for segment in segments:
        effective = segment.duration
        if segment.kind == "image":
            command += ["-loop", "1", "-framerate", str(request.fps), "-t", f"{effective:.3f}", "-i", segment.media or ""]
        elif segment.kind == "video":
            command += ["-ss", f"{segment.source_start:.3f}", "-stream_loop", "-1", "-t", f"{effective:.3f}", "-i", segment.media or ""]
        else:
            command += ["-f", "lavfi", "-t", f"{effective:.3f}", "-i", f"color=c=0x071923:s={width}x{height}:r={request.fps}"]
    underlay_index = len(segments) if segments[0].transition_duration > 0 else None
    if underlay_index is not None:
        command += ["-f", "lavfi", "-t", f"{segments[0].transition_duration:.3f}", "-i", f"color=c=0x071923:s={width}x{height}:r={request.fps}"]
    audio_index = len(segments) + (1 if underlay_index is not None else 0)
    command += ["-i", str(audio)]
    if subtitle_entries:
        command += ["-i", str(srt_path)]
    filters, final_video = _video_filters(segments, width, height, request.fps, underlay_index)
    command += ["-filter_complex", ";".join(filters), "-map", f"[{final_video}]", "-map", f"{audio_index}:a:0", "-t", f"{total:.3f}"]
    if subtitle_entries:
        subtitle_index = audio_index + 1
        command += ["-map", f"{subtitle_index}:s:0", "-c:s", "mov_text", "-metadata:s:s:0", "language=zho"]
    command += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-c:a", "aac", "-b:a", "192k", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(output)]
    try:
        process = await asyncio.create_subprocess_exec(*command, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    except OSError as error:
        output.unlink(missing_ok=True)
        srt_path.unlink(missing_ok=True)
        raise ServiceError("MODEL_UNAVAILABLE", "无法启动 FFmpeg 渲染进程", 503) from error

    async def drain_stderr() -> bytes:
        return await process.stderr.read() if process.stderr else b""

    stderr_task = asyncio.create_task(drain_stderr())
    assert process.stdout is not None
    try:
        while True:
            line = await process.stdout.readline()
            if not line:
                break
            text = line.decode("utf-8", errors="replace").strip()
            if text.startswith("out_time_us="):
                try:
                    seconds = int(text.split("=", 1)[1]) / 1_000_000
                    maybe = progress(min(97, seconds / max(total, 0.1) * 100), "rendering", f"正在渲染 {seconds:05.1f}s / {total:05.1f}s")
                    if asyncio.iscoroutine(maybe):
                        await maybe
                except ValueError:
                    pass
        stderr = await stderr_task
    except BaseException:
        await terminate_process(process)
        stderr_task.cancel()
        await asyncio.gather(stderr_task, return_exceptions=True)
        output.unlink(missing_ok=True)
        srt_path.unlink(missing_ok=True)
        raise
    code = await process.wait()
    if code != 0 or not output.is_file():
        output.unlink(missing_ok=True)
        srt_path.unlink(missing_ok=True)
        raise ServiceError("MODEL_UNAVAILABLE", stderr.decode("utf-8", errors="replace")[-1000:] or "渲染失败", 500)
    transition_count = sum(1 for segment in segments if segment.transition_duration > 0)
    return {"id": new_id(), "asset_type": "video", "relative_path": output.relative_to(root).as_posix(), "subtitle_path": srt_path.relative_to(root).as_posix() if subtitle_entries else None, "mime_type": "video/mp4", "file_size": output.stat().st_size, "duration": round(total, 3), "width": width, "height": height, "fps": request.fps, "video_codec": "h264", "audio_codec": "aac", "transition_count": transition_count}
