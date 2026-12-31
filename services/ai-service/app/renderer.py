from __future__ import annotations

import asyncio
import re
from pathlib import Path

from .errors import ServiceError
from .protocol import new_id, terminate_process
from .schemas import RenderRequest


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
    clips = sorted(request.clips, key=lambda clip: clip.start)
    if not clips:
        raise ServiceError("INVALID_REQUEST", "时间轴没有可渲染片段", 422)
    timeline: list[tuple[str, str | None, float, str, float]] = []
    cursor = 0.0
    for clip in clips:
        if clip.end <= clip.start:
            raise ServiceError("INVALID_REQUEST", "片段结束时间必须晚于开始时间", 422)
        if clip.start < cursor - 0.02:
            raise ServiceError("INVALID_REQUEST", "渲染片段不能重叠", 422)
        if clip.start > cursor + 0.02:
            timeline.append(("color", None, clip.start - cursor, "", 0.0))
        if clip.source_end is not None and (
            clip.source_end <= clip.source_start
            or abs((clip.source_end - clip.source_start) - (clip.end - clip.start)) > 0.05
        ):
            raise ServiceError("INVALID_REQUEST", "渲染片段的素材源时间与时间轴时长不一致", 422)
        if clip.image_path:
            media = _resolve_inside(root, clip.image_path)
            if not media.is_file():
                raise ServiceError("FILE_NOT_FOUND", f"关键帧不存在：{clip.image_path}", 404)
            timeline.append(("image", str(media), clip.end - clip.start, clip.text, 0.0))
        elif clip.video_path:
            media = _resolve_inside(root, clip.video_path)
            if not media.is_file():
                raise ServiceError("FILE_NOT_FOUND", f"视频素材不存在：{clip.video_path}", 404)
            timeline.append(("video", str(media), clip.end - clip.start, clip.text, clip.source_start))
        else:
            timeline.append(("color", None, clip.end - clip.start, clip.text, 0.0))
        cursor = clip.end
    total = cursor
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
    srt_content = "\n\n".join(f"{index}\n{_format_srt_time(start)} --> {_format_srt_time(end, start)}\n{text}" for index, (start, end, text) in enumerate(subtitle_entries, 1))
    if subtitle_entries:
        srt_path.write_text(srt_content, "utf-8")
    command = [ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-progress", "pipe:1", "-nostats"]
    for kind, media, duration, _, source_start in timeline:
        if kind == "image":
            command += ["-loop", "1", "-framerate", str(request.fps), "-t", f"{duration:.3f}", "-i", media]
        elif kind == "video":
            command += ["-ss", f"{source_start:.3f}", "-stream_loop", "-1", "-t", f"{duration:.3f}", "-i", media]
        else:
            command += ["-f", "lavfi", "-t", f"{duration:.3f}", "-i", f"color=c=0x071923:s={width}x{height}:r={request.fps}"]
    audio_index = len(timeline)
    command += ["-i", str(audio)]
    if subtitle_entries:
        command += ["-i", str(srt_path)]
    filters = []
    for index, (kind, _, _, _, _) in enumerate(timeline):
        filters.append(f"[{index}:v]scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},fps={request.fps},setsar=1,format=yuv420p[v{index}]")
    joined = "".join(f"[v{index}]" for index in range(len(timeline)))
    filters.append(f"{joined}concat=n={len(timeline)}:v=1:a=0[outv]")
    command += ["-filter_complex", ";".join(filters), "-map", "[outv]", "-map", f"{audio_index}:a:0", "-t", f"{total:.3f}"]
    if subtitle_entries:
        subtitle_index = audio_index + 1
        command += ["-map", f"{subtitle_index}:s:0", "-c:s", "mov_text", "-metadata:s:s:0", "language=zho"]
    command += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-c:a", "aac", "-b:a", "192k", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(output)]
    process = await asyncio.create_subprocess_exec(*command, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)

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
    return {"id": new_id(), "asset_type": "video", "relative_path": output.relative_to(root).as_posix(), "subtitle_path": srt_path.relative_to(root).as_posix() if subtitle_entries else None, "mime_type": "video/mp4", "file_size": output.stat().st_size, "duration": round(total, 3), "width": width, "height": height, "fps": request.fps, "video_codec": "h264", "audio_codec": "aac"}
