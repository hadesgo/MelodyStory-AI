from __future__ import annotations

import asyncio
import hashlib
import math
import os
import random
from abc import ABC, abstractmethod
from pathlib import Path
from typing import Any, Awaitable, Callable

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from .errors import ServiceError
from .protocol import new_id, terminate_process
from .schemas import GenerateImageRequest, GenerateVideoRequest


class ModelAdapter(ABC):
    model_id: str
    model_type: str
    poll_interval_seconds = 0.25

    @abstractmethod
    async def get_capabilities(self) -> dict[str, Any]: ...

    @abstractmethod
    async def submit(self, request: Any) -> dict[str, Any]: ...

    async def validate_input(self, request: Any) -> None:
        return None

    async def get_status(self, task_id: str) -> dict[str, Any]:
        return {"task_id": task_id, "status": "unknown"}

    async def get_result(self, task_id: str) -> dict[str, Any]:
        raise ServiceError("TASK_NOT_FOUND", "适配器未保存该任务结果", 404)

    async def cancel(self, task_id: str) -> bool:
        return False


def _safe_child(root: Path, relative: str) -> Path:
    root = root.expanduser().resolve()
    target = (root / relative).resolve()
    if not target.is_relative_to(root):
        raise ServiceError("INVALID_REQUEST", "文件路径越过项目目录", 400)
    return target


def _integer_parameter(value: Any, default: int, name: str) -> int:
    if value is None:
        return default
    if isinstance(value, bool):
        raise ServiceError("INVALID_REQUEST", f"参数 {name} 必须是整数", 400)
    try:
        converted = int(value)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ServiceError("INVALID_REQUEST", f"参数 {name} 必须是整数", 400) from exc
    if isinstance(value, float) and not value.is_integer():
        raise ServiceError("INVALID_REQUEST", f"参数 {name} 必须是整数", 400)
    return converted


def _font(size: int) -> ImageFont.ImageFont:
    candidates = [Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts/msyh.ttc", Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts/simhei.ttf", Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")]
    for candidate in candidates:
        if candidate.exists():
            try:
                return ImageFont.truetype(str(candidate), size)
            except OSError:
                pass
    return ImageFont.load_default()


def create_procedural_keyframe(request: GenerateImageRequest, project_dir: Path) -> dict[str, Any]:
    width = _integer_parameter(request.parameters.get("width"), 1280, "width")
    height = _integer_parameter(request.parameters.get("height"), 720, "height")
    if not 256 <= width <= 2048 or not 256 <= height <= 2048:
        raise ServiceError("INVALID_REQUEST", "演示适配器仅接受 256–2048 像素画幅", 400)
    width -= width % 2
    height -= height % 2
    seed = _integer_parameter(request.parameters.get("seed"), -1, "seed")
    if seed < 0:
        seed = int.from_bytes(hashlib.sha256(f"{request.shot_id}:{request.prompt}".encode()).digest()[:4], "big")
    rng = random.Random(seed)
    palette_bank = [(7, 25, 35), (16, 48, 67), (231, 165, 68), (214, 83, 61), (244, 233, 216), (56, 189, 248)]
    base, tint, glow, accent, cream, cyan = palette_bank
    y = np.linspace(0, 1, height)[:, None]
    x = np.linspace(0, 1, width)[None, :]
    wave = (np.sin(x * 5 + seed % 7) + 1) * 0.5
    r = base[0] + (tint[0] - base[0]) * (0.25 + y * 0.6) + glow[0] * 0.10 * wave * (1 - y)
    g = base[1] + (tint[1] - base[1]) * (0.25 + y * 0.6) + glow[1] * 0.08 * wave * (1 - y)
    b = base[2] + (tint[2] - base[2]) * (0.25 + y * 0.6) + cyan[2] * 0.06 * wave * (1 - y)
    pixels = np.stack([r, g, b], axis=2)
    pixels = np.clip(pixels, 0, 255).astype(np.uint8)
    image = Image.fromarray(pixels, "RGB").convert("RGBA")
    overlay = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    # Abstract light architecture: a consistent visual grammar across generated placeholders.
    horizon = int(height * (0.58 + rng.random() * 0.12))
    for depth in range(7, 0, -1):
        margin = int(width * depth / 16)
        alpha = 10 + (7 - depth) * 5
        draw.rectangle((margin, horizon - depth * 13, width - margin, horizon + depth * 6), outline=(*cream, alpha), width=2)
    sun_x, sun_y, radius = int(width * (0.2 + rng.random() * 0.6)), int(height * 0.39), int(min(width, height) * 0.16)
    for grow in range(18, 0, -1):
        rr = radius + grow * 4
        draw.ellipse((sun_x - rr, sun_y - rr, sun_x + rr, sun_y + rr), fill=(*glow, max(1, 16 - grow // 2)))
    draw.ellipse((sun_x - radius, sun_y - radius, sun_x + radius, sun_y + radius), fill=(*glow, 205))
    silhouette_shift = rng.randint(-width // 7, width // 7)
    px = width // 2 + silhouette_shift
    draw.ellipse((px - radius // 5, horizon - radius * 2, px + radius // 5, horizon - radius), fill=(5, 18, 27, 225))
    draw.pieslice((px - radius // 2, horizon - radius * 1.35, px + radius // 2, horizon + radius * 0.55), 180, 360, fill=(5, 18, 27, 225))
    draw.line((px - 22, horizon - 4, px - 32, height), fill=(5, 18, 27, 225), width=max(10, width // 90))
    draw.line((px + 22, horizon - 4, px + 32, height), fill=(5, 18, 27, 225), width=max(10, width // 90))
    for _ in range(28):
        rx, ry = rng.randint(0, width), rng.randint(int(height * 0.1), horizon)
        draw.ellipse((rx, ry, rx + rng.randint(2, 5), ry + rng.randint(2, 5)), fill=(*cream, rng.randint(25, 80)))
    draw.rectangle((0, 0, width, int(height * 0.075)), fill=(4, 14, 22, 150))
    draw.rectangle((0, height - int(height * 0.085), width, height), fill=(4, 14, 22, 175))
    draw.text((int(width * 0.035), int(height * 0.025)), f"MELODYSTORY  /  {request.shot_code}  /  LOCAL CONCEPT FRAME", font=_font(max(13, width // 68)), fill=(*cream, 220))
    draw.line((int(width * 0.035), height - int(height * 0.048), int(width * 0.26), height - int(height * 0.048)), fill=(*accent, 230), width=3)
    image = Image.alpha_composite(image, overlay).convert("RGB")
    safe_code = "".join(char for char in request.shot_code if char.isalnum() or char in "-_-") or "shot"
    relative = Path("assets/generated/images") / f"{safe_code}_{uuid_short()}.png"
    output = _safe_child(project_dir, str(relative))
    output.parent.mkdir(parents=True, exist_ok=True)
    image.save(output, "PNG", optimize=True)
    return {"id": new_id(), "shot_id": request.shot_id, "asset_type": "image", "relative_path": relative.as_posix(), "mime_type": "image/png", "file_size": output.stat().st_size, "width": width, "height": height, "provider": "local-procedural", "model_id": "local-procedural-v1", "model_version": "1.0.0", "generation_mode": "text_to_image", "seed": seed, "parameters": {**request.parameters, "width": width, "height": height, "seed": seed}, "prompt": request.prompt, "negative_prompt": request.negative_prompt}


def uuid_short() -> str:
    return new_id().split("-")[0]


class LocalProceduralImageAdapter(ModelAdapter):
    model_id = "local-procedural-v1"
    model_type = "image"

    async def get_capabilities(self) -> dict[str, Any]:
        return {"model_id": self.model_id, "model_type": self.model_type, "supported_tasks": ["text_to_image"], "supported_inputs": ["text"], "supported_outputs": ["image/png"], "max_resolution": "2048x2048", "supports_reference_images": False, "supports_character_reference": False, "supports_negative_prompt": False, "supports_seed": True, "deployment": "local", "cost": "free", "description": "离线程序化概念帧适配器；用于无模型环境下验证完整创作链路"}

    async def validate_input(self, request: GenerateImageRequest) -> None:
        if request.negative_prompt.strip():
            raise ServiceError("INVALID_REQUEST", "local-procedural-v1 不消费反向提示词；请留空或选择声明支持的工作流", 422)

    async def submit(self, request: GenerateImageRequest) -> dict[str, Any]:
        return await asyncio.to_thread(create_procedural_keyframe, request, Path(request.project_dir))


async def create_procedural_video(request: GenerateVideoRequest, project_dir: Path, ffmpeg: str) -> dict[str, Any]:
    if request.generation_mode != "image_to_video":
        raise ServiceError("MODEL_UNAVAILABLE", "local-procedural-v1 只支持图生视频；文生视频请选择已加载的视频模型", 409)
    if not request.source_image:
        raise ServiceError("INVALID_REQUEST", "图生视频请求缺少源关键帧", 422)
    if request.width > 1920 or request.height > 1080:
        raise ServiceError("INVALID_REQUEST", "local-procedural-v1 视频尺寸不能超过 1920×1080", 422)
    root = project_dir.expanduser().resolve()
    source = Path(request.source_image)
    if not source.is_absolute():
        source = root / source
    source = source.resolve()
    if not source.is_file() or not source.is_relative_to(root):
        raise ServiceError("FILE_NOT_FOUND", "源关键帧不存在或不在项目目录内", 404)
    safe_code = "".join(char for char in request.shot_code if char.isalnum() or char in "-_-") or "shot"
    relative = Path("assets/generated/videos") / f"{safe_code}_{uuid_short()}.mp4"
    output = _safe_child(root, str(relative))
    output.parent.mkdir(parents=True, exist_ok=True)
    width = request.width - request.width % 2
    height = request.height - request.height % 2
    vf = f"scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},zoompan=z='min(zoom+0.0007,1.06)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s={width}x{height}:fps={request.fps},format=yuv420p"
    command = [ffmpeg, "-y", "-v", "error", "-loop", "1", "-i", str(source), "-t", str(request.duration), "-vf", vf, "-r", str(request.fps), "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-an", "-movflags", "+faststart", str(output)]
    process = await asyncio.create_subprocess_exec(*command, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    try:
        _, stderr = await process.communicate()
    except asyncio.CancelledError:
        await terminate_process(process)
        raise
    if process.returncode != 0 or not output.exists():
        raise ServiceError("MODEL_UNAVAILABLE", stderr.decode("utf-8", errors="replace")[-800:] or "FFmpeg 无法合成视频", 500)
    return {"id": new_id(), "shot_id": request.shot_id, "asset_type": "video", "relative_path": relative.as_posix(), "mime_type": "video/mp4", "file_size": output.stat().st_size, "width": width, "height": height, "duration": request.duration, "fps": request.fps, "provider": "local-procedural", "model_id": "local-procedural-v1", "model_version": "1.0.0", "generation_mode": request.generation_mode, "parameters": {"width": width, "height": height, "duration": request.duration, "fps": request.fps, **request.parameters}, "prompt": request.prompt, "negative_prompt": request.negative_prompt}


class LocalProceduralVideoAdapter(ModelAdapter):
    model_id = "local-procedural-v1"
    model_type = "video"

    def __init__(self, ffmpeg: str):
        self.ffmpeg = ffmpeg

    async def get_capabilities(self) -> dict[str, Any]:
        return {"model_id": self.model_id, "model_type": self.model_type, "supported_tasks": ["image_to_video"], "supported_inputs": ["image/png", "image/jpeg"], "supported_outputs": ["video/mp4"], "max_resolution": "1920x1080", "max_duration": 30, "supports_reference_images": True, "supports_character_reference": False, "supports_negative_prompt": False, "supports_seed": False, "deployment": "local", "cost": "free", "description": "离线关键帧动画适配器，使用 FFmpeg 生成可渲染镜头"}

    async def validate_input(self, request: GenerateVideoRequest) -> None:
        if request.negative_prompt.strip():
            raise ServiceError("INVALID_REQUEST", "local-procedural-v1 不消费反向提示词；请留空或选择声明支持的工作流", 422)
        seed = _integer_parameter(request.parameters.get("seed"), -1, "seed")
        if seed >= 0:
            raise ServiceError("INVALID_REQUEST", "local-procedural-v1 不支持固定随机种子；请使用 -1 或选择声明支持的模型", 422)

    async def submit(self, request: GenerateVideoRequest) -> dict[str, Any]:
        return await create_procedural_video(request, Path(request.project_dir), self.ffmpeg)


async def _cancel_provider(adapter: ModelAdapter, task_id: str, timeout: float = 5.0) -> None:
    try:
        cancelled = await asyncio.shield(asyncio.wait_for(adapter.cancel(task_id), timeout=timeout))
    except ServiceError:
        raise
    except Exception as exc:
        raise ServiceError("TASK_CANCEL_FAILED", "无法确认模型服务已停止任务", 502) from exc
    if cancelled is not True:
        raise ServiceError("TASK_CANCEL_FAILED", "模型服务未确认任务已取消", 502)


async def run_adapter(
    adapter: ModelAdapter,
    request: Any,
    progress: Callable[[float, str, str], Awaitable[None]],
) -> dict[str, Any]:
    """Drive the uniform adapter lifecycle without duplicating polling in each media adapter."""
    await adapter.validate_input(request)
    submitted = await adapter.submit(request)
    task_id = submitted.get("task_id") if isinstance(submitted, dict) else None
    if not task_id:
        return submitted
    if submitted.get("status") == "completed":
        return await adapter.get_result(task_id)
    provider_terminal = False
    try:
        while True:
            state = await adapter.get_status(task_id)
            status = state.get("status", "running")
            if status == "completed":
                provider_terminal = True
                await progress(96, "fetching", "正在取回并校验模型输出")
                return await adapter.get_result(task_id)
            if status == "failed":
                provider_terminal = True
                error = state.get("error") if isinstance(state.get("error"), dict) else {}
                raise ServiceError(
                    str(error.get("code") or "MODEL_UNAVAILABLE"),
                    str(error.get("message") or "模型未能完成生成任务"),
                    502,
                    error.get("details") if isinstance(error.get("details"), dict) else {},
                )
            if status == "cancelled":
                provider_terminal = True
                raise asyncio.CancelledError()
            value = state.get("progress")
            if not isinstance(value, (int, float)):
                value = 55 if status == "running" else 35
            await progress(max(5.0, min(90.0, float(value))), str(state.get("stage") or status), "模型正在生成" if status == "running" else "等待模型队列")
            await asyncio.sleep(adapter.poll_interval_seconds)
    except asyncio.CancelledError:
        if not provider_terminal:
            await _cancel_provider(adapter, task_id)
        raise
    except Exception:
        if not provider_terminal:
            try:
                await _cancel_provider(adapter, task_id)
            except Exception:
                # Preserve the provider/result error that caused this cleanup path.
                pass
        raise
