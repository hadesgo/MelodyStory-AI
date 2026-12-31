from __future__ import annotations

import asyncio
import base64
import json
import math
import os
import re
import secrets
import socket
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from typing import Any, TYPE_CHECKING

from PIL import Image

from .adapters import ModelAdapter, _safe_child
from .errors import ServiceError
from .protocol import new_id, terminate_process
from .schemas import GenerateImageRequest, GenerateVideoRequest

if TYPE_CHECKING:
    from .model_registry import RegisteredModel


_MAX_JSON_BYTES = 8_000_000
_MAX_IMAGE_BYTES = 32_000_000
_MAX_VIDEO_BYTES = 512_000_000
_MAX_SOURCE_IMAGE_BYTES = 32_000_000
_IMAGE_FORMATS = {"PNG": ("png", "image/png"), "JPEG": ("jpg", "image/jpeg"), "WEBP": ("webp", "image/webp")}
_SOURCE_IMAGE_FORMATS = {"PNG": "image/png", "JPEG": "image/jpeg"}
_PLAYABLE_MP4_CODECS = {"h264", "av1"}
_LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}
_DATA_URL = re.compile(r"data:image/[^;\s\"']+;base64,[A-Za-z0-9+/=]+")


# Nunchux Optimized text-to-image models documented at
# https://docs.nunchux.ai/nunchux-optimized/text-to-image
IMAGE_MODELS: dict[str, dict[str, Any]] = {
    "nunchux-flux.2-klein-4b": {"negative": False},
    "nunchux-flux.2-klein-9b": {"negative": False},
    "nunchux-flux.2-klein-4b-base": {"negative": True, "max_resolution": "2048x2048"},
    "nunchux-flux.2-klein-9b-base": {"negative": True, "max_resolution": "2048x2048"},
    "nunchux-flux.1-schnell": {"negative": False},
    "nunchux-flux.1-dev": {"negative": True, "max_resolution": "2048x2048", "tiers": ["radical_speed"]},
    "nunchux-flux.2-dev": {"negative": False, "max_resolution": "2048x2048", "tiers": ["radical_speed"]},
    "nunchux-flux.2-dev-flash": {"negative": False, "max_resolution": "2048x2048", "tiers": ["radical_value"], "default_tier": "radical_value"},
    "nunchux-flux.3-image-klein": {"negative": False, "max_resolution": "4096x4096"},
    "nunchux-flux.3-image-klein-base": {"negative": True, "max_resolution": "4096x4096"},
    "nunchux-qwen-image": {"negative": True, "max_resolution": "2048x2048", "tiers": ["radical_speed"]},
    "nunchux-qwen-image-2512-lightning": {"negative": False, "max_resolution": "2048x2048"},
    "nunchux-qwen-image-2512": {"negative": True, "max_resolution": "2048x2048"},
    "nunchux-qwen-image-2.1": {"negative": True, "max_resolution": "2752x2752"},
    "nunchux-qwen-image-2.1-turbo": {"negative": False, "max_resolution": "2752x2752"},
    "nunchux-hidream-o1-image": {"negative": False},
    "nunchux-hidream-o1-image-flash": {"negative": False},
    "nunchux-ideogram-4": {"negative": False, "max_resolution": "2048x2048"},
    "nunchux-ideogram-4-flash": {"negative": False, "max_resolution": "2048x2048"},
    "nunchux-z-image-turbo": {"negative": False, "max_resolution": "2048x2048"},
    "nunchux-krea-2-turbo": {"negative": False, "max_resolution": "2048x2048"},
    "nunchux-cosmos-3-super-t2i": {"negative": False, "max_resolution": "1280x1280", "tiers": ["radical_speed"]},
}

# LTX is the Nunchux Optimized video family that accepts a local PNG/JPEG as
# an inline data URI for image-to-video. MiniMax/Cosmos image inputs require
# public HTTPS URLs and are intentionally rejected at registration.
LTX_VIDEO_MODELS = {"nunchux-ltx-2.5-video", "nunchux-ltx-2.3-video"}
_LTX_RESOLUTIONS = {(1280, 720), (1920, 1080)}
_IMAGE_PARAMETERS = {"width", "height", "seed", "tier", "steps", "guidance_scale", "true_cfg_scale", "prompt_expansion", "rendering_speed"}
_VIDEO_PARAMETERS = {"seed", "audio"}


def validate_nunchux_configuration(model_type: str, model_name: str, generation_mode: str | None) -> None:
    """Reject model IDs and modes that this synchronous adapter cannot execute."""
    if model_type == "image":
        if model_name not in IMAGE_MODELS:
            raise ServiceError("INVALID_REQUEST", "Nunchux 适配器只接受官方文档列出的 Optimized 文生图模型 ID", 422)
        if generation_mode is not None:
            raise ServiceError("INVALID_REQUEST", "generation_mode 只适用于 Nunchux 视频模型", 422)
        return
    if model_type == "video":
        if model_name not in LTX_VIDEO_MODELS:
            raise ServiceError("INVALID_REQUEST", "Nunchux 当前只接入 LTX 2.5/2.3 同步文生视频与本地关键帧图生视频；需要公网素材 URL 的模型未接入", 422)
        if generation_mode not in {"text_to_video", "image_to_video"}:
            raise ServiceError("INVALID_REQUEST", "Nunchux LTX 模型必须显式登记 text_to_video 或 image_to_video", 422)
        return
    raise ServiceError("INVALID_REQUEST", "Nunchux 适配器只支持图像和视频模型", 422)


class _RejectRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ANN001
        return None


def _api_root(endpoint: str) -> str:
    root = endpoint.rstrip("/")
    return root[:-3] if root.endswith("/v1") else root


def _credential_header(credential_env: str | None) -> tuple[str, str]:
    if not credential_env:
        raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 模型缺少凭证环境变量名", 503)
    value = os.getenv(credential_env)
    if not value:
        raise ServiceError("MODEL_UNAVAILABLE", f"缺少模型凭证环境变量 {credential_env}", 503)
    return "X-API-Key", value


def _sanitize_detail(value: Any) -> str:
    if isinstance(value, str):
        detail = value
    else:
        try:
            detail = json.dumps(value, ensure_ascii=False)
        except (TypeError, ValueError):
            detail = str(value)
    return _DATA_URL.sub("[image-data]", detail)[:500]


def _error_summary(data: Any, fallback: str) -> tuple[str, str] | None:
    raw = data
    if isinstance(data, dict):
        raw = data.get("error") or data.get("detail") or data.get("message")
    if raw is None:
        return None
    code = ""
    request_id = ""
    if isinstance(raw, dict):
        code = str(raw.get("code") or "")
        request_id = str(raw.get("request_id") or "")
        message = raw.get("message") or raw.get("msg") or raw
    else:
        message = raw
    return code, _sanitize_detail(message) or fallback


def _request_json(
    endpoint: str,
    credential_env: str | None,
    method: str,
    path: str,
    payload: dict[str, Any] | None = None,
    timeout: float = 60,
) -> tuple[Any, dict[str, str]]:
    header_name, header_value = _credential_header(credential_env)
    headers = {"Accept": "application/json", header_name: header_value}
    data = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(f"{endpoint}{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.build_opener(_RejectRedirects()).open(request, timeout=timeout) as response:
            raw = response.read(_MAX_JSON_BYTES + 1)
            response_headers = {key.lower(): value for key, value in response.headers.items()}
        if len(raw) > _MAX_JSON_BYTES:
            raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 响应超过 8 MB 安全上限", 502)
        return (json.loads(raw.decode("utf-8")) if raw.strip() else {}), response_headers
    except urllib.error.HTTPError as exc:
        raw = exc.read(8192).decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw)
        except (TypeError, ValueError):
            parsed = raw
        summary = _error_summary(parsed, f"HTTP {exc.code}") or ("", f"HTTP {exc.code}")
        provider_code, provider_message = summary
        correlation = exc.headers.get("X-Correlation-Id") if exc.headers is not None else None
        details: dict[str, Any] = {"provider_status": exc.code, "provider_message": provider_message}
        if provider_code:
            details["provider_code"] = provider_code
        if correlation:
            details["provider_request_id"] = correlation
        raise ServiceError("MODEL_UNAVAILABLE", f"Nunchux 返回 HTTP {exc.code}：{provider_message}", 502, details) from exc
    except (TimeoutError, socket.timeout) as exc:
        raise ServiceError("MODEL_TIMEOUT", "Nunchux 请求超时", 504) from exc
    except (urllib.error.URLError, OSError, ValueError, UnicodeDecodeError) as exc:
        raise ServiceError("MODEL_UNAVAILABLE", "无法连接或解析 Nunchux 响应", 503) from exc


async def _await_sync(function, *args):
    """A cancelled synchronous provider call must not be reported as confirmed cancellation."""
    try:
        return await asyncio.to_thread(function, *args)
    except asyncio.CancelledError as exc:
        raise ServiceError("TASK_CANCEL_FAILED", "Nunchux 同步生成请求无法确认远端已停止，可能仍会继续完成并计费", 502) from exc


def _validated_output_url(value: Any, endpoint: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 响应缺少可下载的输出地址", 502)
    url = value.strip()
    parsed = urllib.parse.urlparse(url)
    try:
        parsed.port
    except ValueError as exc:
        raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 输出地址端口无效", 502) from exc
    if parsed.scheme != "https" and not (
        parsed.scheme == "http"
        and (parsed.hostname or "").lower() in _LOOPBACK_HOSTS
        and (urllib.parse.urlparse(endpoint).hostname or "").lower() in _LOOPBACK_HOSTS
    ):
        raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 输出地址必须使用 HTTPS；仅本机测试服务可使用 loopback HTTP", 502)
    if not parsed.hostname or parsed.username or parsed.password or parsed.fragment:
        raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 输出地址格式无效", 502)
    return url


def _download_output(url: str, target: Path, limit: int) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    request = urllib.request.Request(url, headers={"Accept": "*/*"}, method="GET")
    try:
        # Output URLs never receive the Nunchux API key and redirects are rejected.
        with urllib.request.build_opener(_RejectRedirects()).open(request, timeout=180) as response:
            declared = response.headers.get("Content-Length")
            if declared and declared.isdigit() and int(declared) > limit:
                raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 输出文件超过安全上限", 502)
            written = 0
            with target.open("xb") as output:
                while True:
                    chunk = response.read(min(1024 * 1024, limit - written + 1))
                    if not chunk:
                        break
                    written += len(chunk)
                    if written > limit:
                        raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 输出文件超过安全上限", 502)
                    output.write(chunk)
            if written == 0:
                raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 返回了空文件", 502)
    except urllib.error.HTTPError as exc:
        error: Exception = ServiceError("MODEL_UNAVAILABLE", f"下载 Nunchux 输出返回 HTTP {exc.code}", 502)
    except (TimeoutError, socket.timeout) as exc:
        error = ServiceError("MODEL_TIMEOUT", "下载 Nunchux 输出文件超时", 504)
    except (urllib.error.URLError, OSError) as exc:
        error = ServiceError("MODEL_UNAVAILABLE", "无法下载 Nunchux 输出文件", 503)
    except Exception as exc:  # cleanup must preserve stable errors
        error = exc
    else:
        return
    try:
        target.unlink(missing_ok=True)
    except OSError:
        pass
    if isinstance(error, ServiceError):
        raise error
    raise ServiceError("MODEL_UNAVAILABLE", "保存 Nunchux 输出文件失败", 503) from error


def _integer(value: Any, default: int, name: str, minimum: int, maximum: int) -> int:
    if value is None:
        return default
    if isinstance(value, bool):
        raise ServiceError("INVALID_REQUEST", f"参数 {name} 必须是整数", 422)
    try:
        converted = int(value)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ServiceError("INVALID_REQUEST", f"参数 {name} 必须是整数", 422) from exc
    if isinstance(value, float) and not value.is_integer():
        raise ServiceError("INVALID_REQUEST", f"参数 {name} 必须是整数", 422)
    if not minimum <= converted <= maximum:
        raise ServiceError("INVALID_REQUEST", f"参数 {name} 超出范围 {minimum}–{maximum}", 422)
    return converted


def _number(value: Any, name: str, minimum: float, maximum: float) -> float:
    if isinstance(value, bool):
        raise ServiceError("INVALID_REQUEST", f"参数 {name} 必须是数字", 422)
    try:
        converted = float(value)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ServiceError("INVALID_REQUEST", f"参数 {name} 必须是数字", 422) from exc
    if not math.isfinite(converted) or not minimum <= converted <= maximum:
        raise ServiceError("INVALID_REQUEST", f"参数 {name} 超出范围 {minimum}–{maximum}", 422)
    return converted


def _resolve_source_image(request: GenerateVideoRequest) -> Path:
    if not request.source_image:
        raise ServiceError("INVALID_REQUEST", "图生视频请求缺少源关键帧", 422)
    root = Path(request.project_dir).expanduser().resolve()
    source = Path(request.source_image)
    if not source.is_absolute():
        source = root / source
    source = source.resolve()
    if not source.is_file() or not source.is_relative_to(root):
        raise ServiceError("FILE_NOT_FOUND", "源关键帧不存在或不在项目目录内", 404)
    return source


def _source_image_data_url(request: GenerateVideoRequest) -> str:
    source = _resolve_source_image(request)
    if source.stat().st_size > _MAX_SOURCE_IMAGE_BYTES:
        raise ServiceError("INVALID_REQUEST", "Nunchux 图生视频源图不能超过 32 MB", 413)
    raw = source.read_bytes()
    try:
        with Image.open(BytesIO(raw)) as image:
            image_format = image.format
            width, height = image.size
            if width <= 0 or height <= 0 or width > 4096 or height > 4096 or width * height > 16_777_216:
                raise ServiceError("INVALID_REQUEST", "Nunchux 图生视频源图尺寸超过安全上限", 413)
            image.verify()
    except ServiceError:
        raise
    except Exception as exc:
        raise ServiceError("INVALID_REQUEST", "Nunchux 图生视频源图不是可解码的 PNG 或 JPEG", 422) from exc
    if image_format not in _SOURCE_IMAGE_FORMATS:
        raise ServiceError("INVALID_REQUEST", "Nunchux LTX 图生视频源图只支持 PNG 或 JPEG", 422)
    mime = _SOURCE_IMAGE_FORMATS[image_format]
    return f"data:{mime};base64,{base64.b64encode(raw).decode('ascii')}"


@dataclass
class _CompletedRequest:
    request: GenerateImageRequest | GenerateVideoRequest
    seed: int


class NunchuxOptimizedAdapter(ModelAdapter):
    """Synchronous Nunchux Optimized image and LTX video adapter."""

    def __init__(self, record: "RegisteredModel", ffprobe: str = "ffprobe"):
        self.record = record
        self.model_id = record.id
        self.model_type = record.model_type
        self.ffprobe = ffprobe
        self.endpoint = _api_root(record.endpoint)

    def _video_capabilities(self) -> tuple[list[str], list[str], bool]:
        mode = self.record.generation_mode
        if self.record.model_name not in LTX_VIDEO_MODELS or mode not in {"text_to_video", "image_to_video"}:
            raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 视频模型缺少受支持的 LTX 模型 ID 或生成模式", 409)
        source = mode == "image_to_video"
        inputs = ["text", *(["image/png", "image/jpeg"] if source else [])]
        return [mode], inputs, source

    async def get_capabilities(self) -> dict[str, Any]:
        base = {
            "model_id": self.model_id,
            "model_type": self.model_type,
            "supports_character_reference": False,
            "deployment": self.record.deployment_type,
            "cost": "provider-dependent",
            "quality_tier": self.record.quality_tier,
            "estimated_cost_usd": self.record.estimated_cost_usd,
            "expected_latency_seconds": self.record.expected_latency_seconds,
            "min_vram_gb": self.record.min_vram_gb,
            "license_name": self.record.license_name,
            "transport": "nunchux_optimized_sync",
        }
        if self.model_type == "image":
            model = IMAGE_MODELS.get(self.record.model_name)
            if model is None:
                raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 文生图模型 ID 不受支持", 409)
            return {
                **base,
                "supported_tasks": ["text_to_image"],
                "supported_inputs": ["text"],
                "supported_outputs": ["image/png", "image/jpeg", "image/webp"],
                "max_resolution": model.get("max_resolution") or "4096x4096",
                "max_duration": None,
                "supports_reference_images": False,
                "supports_negative_prompt": bool(model.get("negative")),
                "supports_seed": True,
                "description": f"Nunchux Optimized 同步文生图适配器 · {self.record.model_name}",
            }
        tasks, inputs, source = self._video_capabilities()
        return {
            **base,
            "supported_tasks": tasks,
            "supported_inputs": inputs,
            "supported_outputs": ["video/mp4"],
            "max_resolution": "1920x1080",
            "max_duration": 15,
            "supported_resolutions": ["1280x720", "1920x1080"],
            "supported_frame_rates": [24],
            "supports_reference_images": source,
            "supports_negative_prompt": False,
            "supports_seed": True,
            "description": f"Nunchux Optimized LTX 同步视频适配器 · {self.record.model_name} · {tasks[0]}",
        }

    async def test_connection(self) -> dict[str, Any]:
        response, _ = await _await_sync(_request_json, self.endpoint, self.record.credential_env, "GET", "/v1/credits", None, 30)
        if not isinstance(response, dict):
            raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 账户响应格式无效", 502)
        return {
            "connected": True,
            "visible_models": 0,
            "account": {
                "plan_level": response.get("plan_level"),
                "credits_remaining": response.get("credits_remaining"),
                "rpm_limit": response.get("rpm_limit"),
                "concurrent_limit": response.get("concurrent_limit"),
            },
        }

    @staticmethod
    def _unknown_parameters(parameters: dict[str, Any], allowed: set[str]) -> None:
        unknown = sorted(set(parameters) - allowed)
        if unknown:
            raise ServiceError("INVALID_REQUEST", f"Nunchux 适配器不接受参数：{', '.join(unknown)}", 422)

    def _tier(self, parameters: dict[str, Any], model: dict[str, Any] | None = None) -> str:
        model = model or {}
        tiers = model.get("tiers", ["radical_speed", "radical_value"])
        tier = str(parameters.get("tier") or model.get("default_tier") or "radical_speed")
        if tier not in tiers:
            raise ServiceError("INVALID_REQUEST", f"模型 {self.record.model_name} 不支持 tier={tier}", 422)
        return tier

    async def validate_input(self, request: Any) -> None:
        if self.model_type == "image":
            if not isinstance(request, GenerateImageRequest):
                raise ServiceError("INVALID_REQUEST", "图像模型需要图像生成请求", 422)
            model = IMAGE_MODELS.get(self.record.model_name)
            if model is None:
                raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 文生图模型 ID 不受支持", 409)
            if not request.prompt.strip():
                raise ServiceError("INVALID_REQUEST", "Nunchux 文生图提示词不能为空", 422)
            parameters = request.parameters if isinstance(request.parameters, dict) else {}
            self._unknown_parameters(parameters, _IMAGE_PARAMETERS)
            _integer(parameters.get("width"), 1024, "width", 256, 4096)
            _integer(parameters.get("height"), 1024, "height", 256, 4096)
            _integer(parameters.get("seed"), -1, "seed", -1, 2**31 - 1)
            if request.negative_prompt.strip() and not model.get("negative"):
                raise ServiceError("INVALID_REQUEST", f"模型 {self.record.model_name} 不支持 negative_prompt；请清空反向提示词", 422)
            if parameters.get("steps") is not None:
                _integer(parameters["steps"], 28, "steps", 1, 100)
            for key in ("guidance_scale", "true_cfg_scale"):
                if parameters.get(key) is not None:
                    _number(parameters[key], key, 0, 20)
            expansion = parameters.get("prompt_expansion")
            if expansion is not None and expansion not in {"off", "fast", "standard", "balanced", "quality"}:
                raise ServiceError("INVALID_REQUEST", "prompt_expansion 不是受支持的模式", 422)
            if parameters.get("rendering_speed") is not None:
                if self.record.model_name not in {"nunchux-ideogram-4", "nunchux-ideogram-4-flash"}:
                    raise ServiceError("INVALID_REQUEST", "rendering_speed 只适用于 Ideogram 4 模型", 422)
                if parameters["rendering_speed"] not in {"turbo", "balanced", "quality"}:
                    raise ServiceError("INVALID_REQUEST", "rendering_speed 不是受支持的模式", 422)
            self._tier(parameters, model)
            return

        if not isinstance(request, GenerateVideoRequest):
            raise ServiceError("INVALID_REQUEST", "视频模型需要视频生成请求", 422)
        if request.generation_mode != self.record.generation_mode:
            expected = "图生视频" if self.record.generation_mode == "image_to_video" else "文生视频"
            raise ServiceError("INVALID_REQUEST", f"所选 Nunchux LTX 模型登记为{expected}，不能接收 {request.generation_mode} 请求", 422)
        if not request.prompt.strip():
            raise ServiceError("INVALID_REQUEST", "Nunchux 视频提示词不能为空", 422)
        if request.negative_prompt.strip():
            raise ServiceError("INVALID_REQUEST", "Nunchux LTX 不接收 negative_prompt；请清空反向提示词", 422)
        if (request.width, request.height) not in _LTX_RESOLUTIONS:
            raise ServiceError("INVALID_REQUEST", "Nunchux LTX 视频尺寸只支持 1280×720 或 1920×1080", 422)
        if not 1 <= float(request.duration) <= 15:
            raise ServiceError("INVALID_REQUEST", "Nunchux LTX 视频时长必须在 1 到 15 秒之间", 422)
        if request.fps != 24:
            raise ServiceError("INVALID_REQUEST", "Nunchux LTX 固定以 24 FPS 输出；请将请求帧率设为 24", 422)
        parameters = request.parameters if isinstance(request.parameters, dict) else {}
        self._unknown_parameters(parameters, _VIDEO_PARAMETERS)
        _integer(parameters.get("seed"), -1, "seed", -1, 2**31 - 1)
        if parameters.get("audio") is not None and not isinstance(parameters["audio"], bool):
            raise ServiceError("INVALID_REQUEST", "参数 audio 必须是布尔值", 422)
        if request.generation_mode == "image_to_video":
            _resolve_source_image(request)

    def _image_payload(self, request: GenerateImageRequest) -> tuple[dict[str, Any], int]:
        model = IMAGE_MODELS[self.record.model_name]
        parameters = request.parameters if isinstance(request.parameters, dict) else {}
        width = _integer(parameters.get("width"), 1024, "width", 256, 4096)
        height = _integer(parameters.get("height"), 1024, "height", 256, 4096)
        raw_seed = _integer(parameters.get("seed"), -1, "seed", -1, 2**31 - 1)
        seed = raw_seed if raw_seed >= 0 else secrets.randbelow(2**31)
        tier = self._tier(parameters, model)
        payload: dict[str, Any] = {
            "model": self.record.model_name,
            "prompt": request.prompt,
            "width": width,
            "height": height,
            "tier": tier,
            "seed": seed,
            "response_format": "url",
        }
        if request.negative_prompt:
            payload["negative_prompt"] = request.negative_prompt
        if parameters.get("steps") is not None:
            payload["steps"] = _integer(parameters["steps"], 28, "steps", 1, 100)
        for key in ("guidance_scale", "true_cfg_scale"):
            if parameters.get(key) is not None:
                payload[key] = _number(parameters[key], key, 0, 20)
        if parameters.get("prompt_expansion") is not None:
            payload["prompt_expansion"] = parameters["prompt_expansion"]
        if self.record.model_name in {"nunchux-ideogram-4", "nunchux-ideogram-4-flash"}:
            rendering_speed = parameters.get("rendering_speed")
            if rendering_speed is not None:
                if rendering_speed not in {"turbo", "balanced", "quality"}:
                    raise ServiceError("INVALID_REQUEST", "rendering_speed 不是受支持的模式", 422)
                payload["extra"] = {"rendering_speed": rendering_speed}
        return payload, seed

    def _video_payload(self, request: GenerateVideoRequest, image_url: str | None) -> tuple[dict[str, Any], int, str]:
        parameters = request.parameters if isinstance(request.parameters, dict) else {}
        raw_seed = _integer(parameters.get("seed"), -1, "seed", -1, 2**31 - 1)
        seed = raw_seed if raw_seed >= 0 else secrets.randbelow(2**31)
        payload: dict[str, Any] = {
            "model": self.record.model_name,
            "prompt": request.prompt,
            "width": request.width,
            "height": request.height,
            "duration": float(request.duration),
            "seed": seed,
            "response_format": "url",
            "extra": {"audio": bool(parameters.get("audio", False))},
        }
        if image_url is not None:
            payload["messages"] = [{
                "role": "user",
                "content": [{"type": "image_url", "image_url": {"url": image_url}}],
            }]
        return payload, seed, "/v1/video/animations" if image_url is not None else "/v1/video/generations"

    async def submit(self, request: Any) -> dict[str, Any]:
        await self.validate_input(request)
        if isinstance(request, GenerateImageRequest):
            payload, seed = self._image_payload(request)
            path = "/v1/images/generations"
        else:
            image_url = await _await_sync(_source_image_data_url, request) if request.generation_mode == "image_to_video" else None
            payload, seed, path = self._video_payload(request, image_url)
        response, response_headers = await _await_sync(
            _request_json,
            self.endpoint,
            self.record.credential_env,
            "POST",
            path,
            payload,
            600,
        )
        if not isinstance(response, dict):
            raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 生成响应格式无效", 502)
        response_model = response.get("model")
        if not isinstance(response_model, str) or response_model != self.record.model_name:
            raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 返回的实际模型与登记模型不一致", 502)
        items = response.get("data")
        if not isinstance(items, list) or len(items) != 1 or not isinstance(items[0], dict):
            raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 响应必须恰好包含一个生成结果", 502)
        output_url = _validated_output_url(items[0].get("url"), self.endpoint)
        completed = _CompletedRequest(request=request, seed=seed)
        return await self._persist_result(completed, output_url, response, response_headers)

    async def _persist_result(
        self,
        completed: _CompletedRequest,
        output_url: str,
        response: dict[str, Any],
        response_headers: dict[str, str],
    ) -> dict[str, Any]:
        request = completed.request
        root = Path(request.project_dir).expanduser().resolve()
        safe_code = "".join(char for char in request.shot_code if char.isalnum() or char in "-_") or "shot"
        folder = "assets/generated/images" if self.model_type == "image" else "assets/generated/videos"
        part = _safe_child(root, f"{folder}/{safe_code}_{new_id().split('-')[0]}.part")
        target = part
        try:
            await _await_sync(_download_output, output_url, part, _MAX_IMAGE_BYTES if self.model_type == "image" else _MAX_VIDEO_BYTES)
            if self.model_type == "image":
                extension, mime, width, height = await asyncio.to_thread(self._validate_image, part)
                target = part.with_suffix(f".{extension}")
                part.replace(target)
                extra: dict[str, Any] = {"asset_type": "image"}
            else:
                header = await asyncio.to_thread(self._read_header, part)
                if len(header) < 12 or header[4:8] != b"ftyp":
                    raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 返回的视频不是可识别的 MP4 文件", 502)
                target = part.with_suffix(".mp4")
                part.replace(target)
                width, height, duration, actual_fps, codec = await self._probe_video(target)
                if codec not in _PLAYABLE_MP4_CODECS:
                    raise ServiceError("MODEL_UNAVAILABLE", f"Nunchux 视频编码 {codec} 不在可播放 MP4 白名单内", 502)
                extra = {"asset_type": "video", "duration": duration, "fps": actual_fps, "video_codec": codec}
                mime = "video/mp4"
        except ServiceError:
            await asyncio.to_thread(self._cleanup, part, target)
            raise
        except asyncio.CancelledError:
            await asyncio.to_thread(self._cleanup, part, target)
            raise
        except Exception as exc:
            await asyncio.to_thread(self._cleanup, part, target)
            raise ServiceError("MODEL_UNAVAILABLE", "保存或校验 Nunchux 输出失败", 502) from exc

        parameters = dict(request.parameters)
        parameters.update({"width": width, "height": height, "seed": completed.seed})
        if isinstance(request, GenerateVideoRequest):
            parameters.update({"duration": request.duration, "fps": request.fps, "generation_mode": request.generation_mode, "audio": bool(parameters.get("audio", False))})
        provider_request_id = response_headers.get("x-correlation-id") or response.get("request_id")
        result: dict[str, Any] = {
            "id": new_id(),
            "shot_id": request.shot_id,
            **extra,
            "relative_path": target.relative_to(root).as_posix(),
            "mime_type": mime,
            "file_size": target.stat().st_size,
            "width": width,
            "height": height,
            "provider": "Nunchux AI",
            "model_id": self.record.id,
            "model_version": self.record.model_version or str(response.get("model") or "registered"),
            "provider_model": response.get("model"),
            "provider_tier": response.get("tier"),
            "prompt": request.prompt,
            "negative_prompt": getattr(request, "negative_prompt", ""),
            "seed": completed.seed,
            "parameters": parameters,
            "generation_mode": "text_to_image" if self.model_type == "image" else request.generation_mode,
            "transport": "nunchux_optimized_sync",
        }
        item = response.get("data", [{}])[0]
        if isinstance(item, dict) and isinstance(item.get("revised_prompt"), str):
            result["revised_prompt"] = item["revised_prompt"]
        if provider_request_id:
            result["provider_request_id"] = str(provider_request_id)
        return result

    @staticmethod
    def _cleanup(*paths: Path) -> None:
        for path in paths:
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass

    @staticmethod
    def _read_header(path: Path) -> bytes:
        with path.open("rb") as input_file:
            return input_file.read(16)

    @staticmethod
    def _validate_image(path: Path) -> tuple[str, str, int, int]:
        try:
            with Image.open(path) as image:
                image_format = image.format
                width, height = image.size
                if width <= 0 or height <= 0 or width > 8192 or height > 8192 or width * height > 16_777_216:
                    raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 返回图像尺寸超过安全上限", 502)
                image.verify()
        except ServiceError:
            raise
        except Exception as exc:
            raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 返回图像无法解码", 502) from exc
        if image_format not in _IMAGE_FORMATS:
            raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 返回图像格式不在 PNG、JPEG、WebP 白名单内", 502)
        extension, mime = _IMAGE_FORMATS[image_format]
        return extension, mime, width, height

    async def _probe_video(self, path: Path) -> tuple[int, int, float, float, str]:
        process = await asyncio.create_subprocess_exec(
            self.ffprobe,
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height,codec_name,avg_frame_rate:format=duration",
            "-of",
            "json",
            str(path),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        try:
            stdout, _ = await asyncio.wait_for(process.communicate(), timeout=20)
        except TimeoutError as exc:
            await terminate_process(process)
            raise ServiceError("MODEL_TIMEOUT", "FFprobe 校验 Nunchux 视频超时", 504) from exc
        except asyncio.CancelledError:
            await terminate_process(process)
            raise
        if process.returncode != 0:
            raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 返回的视频无法通过 FFprobe 解码", 502)
        try:
            payload = json.loads(stdout.decode("utf-8"))
            stream = payload["streams"][0]
            width, height = int(stream["width"]), int(stream["height"])
            duration = float(payload["format"]["duration"])
            codec = str(stream["codec_name"])
            numerator, denominator = str(stream["avg_frame_rate"]).split("/", 1)
            fps = float(numerator) / float(denominator)
        except (KeyError, IndexError, TypeError, ValueError, ZeroDivisionError, json.JSONDecodeError) as exc:
            raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 视频缺少有效画面或时长元数据", 502) from exc
        if width <= 0 or height <= 0 or duration <= 0 or fps <= 0 or not math.isfinite(fps) or not codec:
            raise ServiceError("MODEL_UNAVAILABLE", "Nunchux 视频尺寸或时长无效", 502)
        return width, height, duration, fps, codec
