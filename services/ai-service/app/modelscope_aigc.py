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
_VIDEO_FORMATS = {"mp4": "video/mp4", "webm": "video/webm"}
_PLAYABLE_CODECS = {"mp4": {"h264", "av1"}, "webm": {"vp8", "vp9", "av1"}}
_LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}
_DATA_URL = re.compile(r"data:image/[^;\s\"']+;base64,[A-Za-z0-9+/=]+")


class _RejectRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ANN001
        return None


def _api_root(endpoint: str) -> str:
    root = endpoint.rstrip("/")
    return root[:-3] if root.endswith("/v1") else root


def _credential_headers(credential_env: str | None) -> dict[str, str]:
    if not credential_env:
        return {}
    value = os.getenv(credential_env)
    if not value:
        raise ServiceError("MODEL_UNAVAILABLE", f"缺少模型凭证环境变量 {credential_env}", 503)
    return {"Authorization": f"Bearer {value}"}


def _sanitize_detail(value: Any) -> str:
    if isinstance(value, str):
        detail = value
    else:
        try:
            detail = json.dumps(value, ensure_ascii=False)
        except (TypeError, ValueError):
            detail = str(value)
    return _DATA_URL.sub("[image-data]", detail)[:500]


def _provider_failure(data: Any, fallback: str) -> ServiceError:
    if isinstance(data, dict):
        raw = data.get("errors") or data.get("error") or data.get("message") or data.get("detail")
        if isinstance(raw, list) and raw:
            raw = raw[0]
        if isinstance(raw, dict):
            raw = raw.get("message") or raw.get("msg") or raw
        detail = _sanitize_detail(raw) if raw else fallback
    else:
        detail = fallback
    return ServiceError("MODEL_UNAVAILABLE", f"模型服务生成失败：{detail}", 502)


def _request_json(
    endpoint: str,
    credential_env: str | None,
    method: str,
    path: str,
    payload: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = 60,
) -> Any:
    request_headers = {"Accept": "application/json", **_credential_headers(credential_env), **(headers or {})}
    data = None
    if payload is not None:
        request_headers["Content-Type"] = "application/json"
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(f"{endpoint}{path}", data=data, headers=request_headers, method=method)
    try:
        with urllib.request.build_opener(_RejectRedirects()).open(request, timeout=timeout) as response:
            raw = response.read(_MAX_JSON_BYTES + 1)
        if len(raw) > _MAX_JSON_BYTES:
            raise ServiceError("MODEL_UNAVAILABLE", "模型服务响应超过 8 MB 安全上限", 502)
        return json.loads(raw.decode("utf-8")) if raw.strip() else {}
    except urllib.error.HTTPError as exc:
        detail = _sanitize_detail(exc.read(500).decode("utf-8", errors="replace"))
        raise ServiceError(
            "MODEL_UNAVAILABLE",
            f"模型服务返回 HTTP {exc.code}",
            502,
            {"provider_status": exc.code, "provider_message": detail},
        ) from exc
    except (TimeoutError, socket.timeout) as exc:
        raise ServiceError("MODEL_TIMEOUT", "模型服务请求超时", 504) from exc
    except (urllib.error.URLError, OSError, ValueError, UnicodeDecodeError) as exc:
        raise ServiceError("MODEL_UNAVAILABLE", "无法连接或解析模型服务响应", 503) from exc


def _validated_output_url(value: Any, endpoint: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ServiceError("MODEL_UNAVAILABLE", "魔塔任务没有返回可下载的输出地址", 502)
    url = value.strip()
    parsed = urllib.parse.urlparse(url)
    try:
        parsed.port
    except ValueError as exc:
        raise ServiceError("MODEL_UNAVAILABLE", "魔塔输出地址端口无效", 502) from exc
    if not parsed.hostname or parsed.username or parsed.password:
        raise ServiceError("MODEL_UNAVAILABLE", "魔塔输出地址格式无效", 502)
    endpoint_host = (urllib.parse.urlparse(endpoint).hostname or "").lower()
    hostname = parsed.hostname.lower()
    if parsed.scheme == "https":
        return url
    if parsed.scheme == "http" and hostname in _LOOPBACK_HOSTS and endpoint_host in _LOOPBACK_HOSTS:
        return url
    raise ServiceError("MODEL_UNAVAILABLE", "魔塔输出地址必须使用 HTTPS；仅本机测试服务可使用 loopback HTTP", 502)


def _download_output(url: str, endpoint: str, target: Path, limit: int) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    request = urllib.request.Request(_validated_output_url(url, endpoint), headers={"Accept": "*/*"}, method="GET")
    try:
        # Output URLs are deliberately called without the ModelScope bearer token.
        with urllib.request.build_opener(_RejectRedirects()).open(request, timeout=180) as response:
            declared = response.headers.get("Content-Length")
            if declared and declared.isdigit() and int(declared) > limit:
                raise ServiceError("MODEL_UNAVAILABLE", "魔塔输出文件超过安全上限", 502)
            written = 0
            with target.open("xb") as output:
                while True:
                    chunk = response.read(min(1024 * 1024, limit - written + 1))
                    if not chunk:
                        break
                    written += len(chunk)
                    if written > limit:
                        raise ServiceError("MODEL_UNAVAILABLE", "魔塔输出文件超过安全上限", 502)
                    output.write(chunk)
            if written == 0:
                raise ServiceError("MODEL_UNAVAILABLE", "魔塔返回了空文件", 502)
    except urllib.error.HTTPError as exc:
        error: Exception = ServiceError("MODEL_UNAVAILABLE", f"下载魔塔输出返回 HTTP {exc.code}", 502)
    except (TimeoutError, socket.timeout) as exc:
        error = ServiceError("MODEL_TIMEOUT", "下载魔塔输出文件超时", 504)
    except (urllib.error.URLError, OSError) as exc:
        error = ServiceError("MODEL_UNAVAILABLE", "无法下载魔塔输出文件", 503)
    except Exception as exc:
        error = exc
    else:
        return
    try:
        target.unlink(missing_ok=True)
    except OSError:
        pass
    if isinstance(error, ServiceError):
        raise error
    raise ServiceError("MODEL_UNAVAILABLE", "保存魔塔输出文件失败", 503) from error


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
        raise ServiceError("INVALID_REQUEST", "魔塔图生视频源图不能超过 32 MB", 413)
    with source.open("rb") as input_file:
        raw = input_file.read(_MAX_SOURCE_IMAGE_BYTES + 1)
    if len(raw) > _MAX_SOURCE_IMAGE_BYTES:
        raise ServiceError("INVALID_REQUEST", "魔塔图生视频源图不能超过 32 MB", 413)
    try:
        with Image.open(BytesIO(raw)) as image:
            image_format = image.format
            width, height = image.size
            if width <= 0 or height <= 0 or width > 4096 or height > 4096 or width * height > 16_777_216:
                raise ServiceError("INVALID_REQUEST", "魔塔图生视频源图尺寸超过安全上限", 413)
            image.verify()
    except ServiceError:
        raise
    except Exception as exc:
        raise ServiceError("INVALID_REQUEST", "魔塔图生视频源图不是可解码的 PNG、JPEG 或 WebP", 422) from exc
    if image_format not in _IMAGE_FORMATS:
        raise ServiceError("INVALID_REQUEST", "魔塔图生视频源图只支持 PNG、JPEG 或 WebP", 422)
    mime = _IMAGE_FORMATS[image_format][1]
    return f"data:{mime};base64,{base64.b64encode(raw).decode('ascii')}"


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


def _guidance(parameters: dict[str, Any]) -> float | None:
    value = parameters.get("guidance")
    if value is None:
        return None
    if isinstance(value, bool):
        raise ServiceError("INVALID_REQUEST", "参数 guidance 必须是数字", 422)
    try:
        converted = float(value)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ServiceError("INVALID_REQUEST", "参数 guidance 必须是数字", 422) from exc
    if not math.isfinite(converted) or not 1.5 <= converted <= 20:
        raise ServiceError("INVALID_REQUEST", "参数 guidance 超出范围 1.5–20", 422)
    return converted


@dataclass
class _Pending:
    request: GenerateImageRequest | GenerateVideoRequest
    seed: int
    provider_task_id: str


class ModelScopeAIGCAdapter(ModelAdapter):
    """ModelScope API-Inference asynchronous image/video AIGC adapter."""

    # The official examples poll remote AIGC tasks every five seconds. A lower
    # rate also avoids turning a slow render into HTTP 429 throttling.
    poll_interval_seconds = 5.0

    def __init__(self, record: "RegisteredModel", ffprobe: str = "ffprobe"):
        self.record = record
        self.model_id = record.id
        self.model_type = record.model_type
        self.ffprobe = ffprobe
        self.endpoint = _api_root(record.endpoint)
        self._pending: dict[str, _Pending] = {}

    def _task_type(self) -> str:
        return "image_generation" if self.model_type == "image" else "video_generation"

    async def get_capabilities(self) -> dict[str, Any]:
        if self.model_type == "image":
            tasks = ["text_to_image"]
            inputs = ["text"]
            outputs = ["image/png", "image/jpeg", "image/webp"]
            max_resolution = "2048x2048"
            max_duration = None
            source = False
        elif self.model_type == "video" and self.record.generation_mode in {"text_to_video", "image_to_video"}:
            tasks = [self.record.generation_mode]
            source = self.record.generation_mode == "image_to_video"
            inputs = ["text", *(["image/png", "image/jpeg", "image/webp"] if source else [])]
            outputs = ["video/mp4", "video/webm"]
            max_resolution = "4096x4096"
            max_duration = 10
        else:
            raise ServiceError("MODEL_UNAVAILABLE", "魔塔 AIGC 模型缺少有效的模型类型或视频生成模式", 409)
        return {
            "model_id": self.model_id,
            "model_type": self.model_type,
            "supported_tasks": tasks,
            "supported_inputs": inputs,
            "supported_outputs": outputs,
            "max_resolution": max_resolution,
            "max_duration": max_duration,
            "supports_reference_images": source,
            "supports_character_reference": False,
            "supports_negative_prompt": True,
            "supports_seed": True,
            "deployment": self.record.deployment_type,
            "cost": "provider-dependent",
            "quality_tier": self.record.quality_tier,
            "estimated_cost_usd": self.record.estimated_cost_usd,
            "expected_latency_seconds": self.record.expected_latency_seconds,
            "min_vram_gb": self.record.min_vram_gb,
            "license_name": self.record.license_name,
            "transport": "modelscope_aigc_async",
            "async_task_type": self._task_type(),
            "description": f"魔塔 API-Inference AIGC 异步适配器 · {self.record.model_name}",
        }

    async def test_connection(self) -> dict[str, Any]:
        response = await asyncio.to_thread(_request_json, self.endpoint, self.record.credential_env, "GET", "/v1/models")
        models = response.get("data", response.get("models", [])) if isinstance(response, dict) else []
        return {"connected": True, "visible_models": len(models) if isinstance(models, list) else 0}

    async def validate_input(self, request: Any) -> None:
        if self.model_type == "image":
            if not isinstance(request, GenerateImageRequest):
                raise ServiceError("INVALID_REQUEST", "图像模型需要图像生成请求", 422)
            if not request.prompt.strip() or len(request.prompt) > 2000:
                raise ServiceError("INVALID_REQUEST", "魔塔文生图提示词不能为空且不能超过 2000 字", 422)
            if len(request.negative_prompt) > 4000:
                raise ServiceError("INVALID_REQUEST", "魔塔反向提示词不能超过 4000 字", 422)
            parameters = request.parameters if isinstance(request.parameters, dict) else {}
            _integer(parameters.get("width"), 1024, "width", 64, 2048)
            _integer(parameters.get("height"), 1024, "height", 64, 2048)
            _integer(parameters.get("seed"), -1, "seed", -1, 2**31 - 1)
            if parameters.get("steps") is not None:
                _integer(parameters["steps"], 30, "steps", 1, 100)
            _guidance(parameters)
            return

        if not isinstance(request, GenerateVideoRequest):
            raise ServiceError("INVALID_REQUEST", "视频模型需要视频生成请求", 422)
        if not request.prompt.strip() or len(request.prompt) > 8000:
            raise ServiceError("INVALID_REQUEST", "魔塔视频提示词不能为空且不能超过 8000 字", 422)
        if len(request.negative_prompt) > 4000:
            raise ServiceError("INVALID_REQUEST", "魔塔反向提示词不能超过 4000 字", 422)
        if request.generation_mode != self.record.generation_mode:
            expected = "图生视频" if self.record.generation_mode == "image_to_video" else "文生视频"
            raise ServiceError("INVALID_REQUEST", f"所选魔塔视频模型登记为{expected}，不能接收 {request.generation_mode} 请求", 422)
        if request.width < 64 or request.height < 64 or request.width > 4096 or request.height > 4096:
            raise ServiceError("INVALID_REQUEST", "魔塔视频画幅超出适配器支持范围", 422)
        _integer(request.duration, 4, "duration", 1, 30)
        parameters = request.parameters if isinstance(request.parameters, dict) else {}
        _integer(parameters.get("seed"), -1, "seed", -1, 2**31 - 1)
        if parameters.get("steps") is not None:
            _integer(parameters["steps"], 20, "steps", 1, 100)
        _guidance(parameters)
        if request.generation_mode == "image_to_video":
            _resolve_source_image(request)

    def _base_payload(self, request: GenerateImageRequest | GenerateVideoRequest, width: int, height: int, seed: int) -> dict[str, Any]:
        parameters = request.parameters if isinstance(request.parameters, dict) else {}
        payload: dict[str, Any] = {
            "model": self.record.model_name,
            "prompt": request.prompt,
            "size": f"{width}x{height}",
            "seed": seed,
        }
        if request.negative_prompt:
            payload["negative_prompt"] = request.negative_prompt
        if parameters.get("steps") is not None:
            payload["steps"] = _integer(parameters["steps"], 30, "steps", 1, 100)
        guidance = _guidance(parameters)
        if guidance is not None:
            payload["guidance"] = guidance
        return payload

    async def submit(self, request: Any) -> dict[str, Any]:
        await self.validate_input(request)
        parameters = request.parameters if isinstance(request.parameters, dict) else {}
        raw_seed = _integer(parameters.get("seed"), -1, "seed", -1, 2**31 - 1)
        seed = raw_seed if raw_seed >= 0 else secrets.randbelow(2**31)
        if self.model_type == "image":
            width = _integer(parameters.get("width"), 1024, "width", 64, 2048)
            height = _integer(parameters.get("height"), 1024, "height", 64, 2048)
            payload = self._base_payload(request, width, height, seed)
            path = "/v1/images/generations"
            headers = {"X-ModelScope-Async-Mode": "true"}
        else:
            width, height = request.width, request.height
            payload = self._base_payload(request, width, height, seed)
            payload["duration"] = _integer(request.duration, 4, "duration", 1, 30)
            if request.generation_mode == "image_to_video":
                payload["media"] = [{"type": "image", "url": await asyncio.to_thread(_source_image_data_url, request)}]
            path = "/v1/videos/generations"
            headers = {}
        response = await asyncio.to_thread(_request_json, self.endpoint, self.record.credential_env, "POST", path, payload, headers, 90)
        if not isinstance(response, dict):
            raise ServiceError("MODEL_UNAVAILABLE", "魔塔 AIGC 提交响应格式无效", 502)
        if str(response.get("status") or "").upper() == "FAILED":
            raise _provider_failure(response, "魔塔 AIGC 任务提交失败")
        provider_task_id = response.get("task_id")
        if not isinstance(provider_task_id, str) or not provider_task_id.strip():
            raise ServiceError("MODEL_UNAVAILABLE", "魔塔 AIGC 提交响应缺少 task_id", 502)
        provider_task_id = provider_task_id.strip()
        self._pending[provider_task_id] = _Pending(request=request, seed=seed, provider_task_id=provider_task_id)
        return {"task_id": provider_task_id, "status": "queued", "provider": "ModelScope 魔塔", "provider_task_id": provider_task_id}

    async def get_status(self, task_id: str) -> dict[str, Any]:
        if task_id not in self._pending:
            raise ServiceError("TASK_NOT_FOUND", "魔塔 AIGC 任务不存在", 404)
        data = await asyncio.to_thread(
            _request_json,
            self.endpoint,
            self.record.credential_env,
            "GET",
            f"/v1/tasks/{urllib.parse.quote(task_id, safe='')}",
            None,
            {"X-ModelScope-Task-Type": self._task_type()},
            30,
        )
        if not isinstance(data, dict):
            raise ServiceError("MODEL_UNAVAILABLE", "魔塔 AIGC 状态响应格式无效", 502)
        status = str(data.get("task_status") or "").upper()
        if status == "SUCCEED":
            return {"task_id": task_id, "status": "completed", "progress": 100}
        if status == "FAILED":
            self._pending.pop(task_id, None)
            error = _provider_failure(data, "魔塔 AIGC 任务失败")
            return {"task_id": task_id, "status": "failed", "error": {"code": error.code, "message": error.message, "details": error.details}}
        if status == "RUNNING":
            return {"task_id": task_id, "status": "running", "progress": 65, "stage": "generating"}
        if status in {"PENDING", "QUEUED", "QUEUEING"}:
            return {"task_id": task_id, "status": "queued", "progress": 35, "stage": "queued"}
        self._pending.pop(task_id, None)
        message = f"魔塔 AIGC 返回了无法识别的任务状态：{status or '空'}"
        return {"task_id": task_id, "status": "failed", "error": {"code": "MODEL_UNAVAILABLE", "message": message}}

    async def cancel(self, task_id: str) -> bool:
        # ModelScope's public API-Inference documentation exposes no task-cancel confirmation.
        return False

    async def _probe_video(self, path: Path) -> tuple[int, int, float, float, str]:
        process = await asyncio.create_subprocess_exec(
            self.ffprobe, "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,codec_name,avg_frame_rate:format=duration", "-of", "json", str(path),
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        )
        try:
            stdout, _ = await asyncio.wait_for(process.communicate(), timeout=20)
        except TimeoutError as exc:
            await terminate_process(process)
            raise ServiceError("MODEL_TIMEOUT", "FFprobe 校验魔塔视频超时", 504) from exc
        except asyncio.CancelledError:
            await terminate_process(process)
            raise
        if process.returncode != 0:
            raise ServiceError("MODEL_UNAVAILABLE", "魔塔返回的视频无法通过 FFprobe 解码", 502)
        try:
            payload = json.loads(stdout.decode("utf-8"))
            stream = payload["streams"][0]
            width, height = int(stream["width"]), int(stream["height"])
            duration = float(payload["format"]["duration"])
            codec = str(stream["codec_name"])
            numerator, denominator = str(stream["avg_frame_rate"]).split("/", 1)
            fps = float(numerator) / float(denominator)
        except (KeyError, IndexError, TypeError, ValueError, ZeroDivisionError, json.JSONDecodeError) as exc:
            raise ServiceError("MODEL_UNAVAILABLE", "魔塔视频缺少有效画面或时长元数据", 502) from exc
        if width <= 0 or height <= 0 or duration <= 0 or fps <= 0 or not math.isfinite(fps) or not codec:
            raise ServiceError("MODEL_UNAVAILABLE", "魔塔视频尺寸或时长无效", 502)
        return width, height, duration, fps, codec

    @staticmethod
    def _validate_image(path: Path) -> tuple[str, str, int, int]:
        try:
            with Image.open(path) as image:
                image_format = image.format
                width, height = image.size
                if width <= 0 or height <= 0 or width > 4096 or height > 4096 or width * height > 16_777_216:
                    raise ServiceError("MODEL_UNAVAILABLE", "魔塔返回图像尺寸超过安全上限", 502)
                image.verify()
        except ServiceError:
            raise
        except Exception as exc:
            raise ServiceError("MODEL_UNAVAILABLE", "魔塔返回图像无法解码", 502) from exc
        if image_format not in _IMAGE_FORMATS:
            raise ServiceError("MODEL_UNAVAILABLE", "魔塔返回图像格式不在 PNG、JPEG、WebP 白名单内", 502)
        extension, mime = _IMAGE_FORMATS[image_format]
        return extension, mime, width, height

    async def get_result(self, task_id: str) -> dict[str, Any]:
        pending = self._pending.get(task_id)
        if not pending:
            raise ServiceError("TASK_NOT_FOUND", "魔塔 AIGC 任务不存在", 404)
        data = await asyncio.to_thread(
            _request_json, self.endpoint, self.record.credential_env, "GET", f"/v1/tasks/{urllib.parse.quote(task_id, safe='')}",
            None, {"X-ModelScope-Task-Type": self._task_type()}, 30,
        )
        if not isinstance(data, dict) or str(data.get("task_status") or "").upper() != "SUCCEED":
            raise ServiceError("TASK_CONFLICT", "魔塔 AIGC 任务尚未成功完成", 409)
        if self.model_type == "image":
            images = data.get("output_images")
            output_url = images[0] if isinstance(images, list) and images else None
        else:
            outputs = data.get("outputs")
            output_url = outputs.get("url") if isinstance(outputs, dict) else None
        output_url = _validated_output_url(output_url, self.endpoint)
        request = pending.request
        root = Path(request.project_dir).expanduser().resolve()
        safe_code = "".join(char for char in request.shot_code if char.isalnum() or char in "-_") or "shot"
        folder = "assets/generated/images" if self.model_type == "image" else "assets/generated/videos"
        part = _safe_child(root, f"{folder}/{safe_code}_{new_id().split('-')[0]}.part")
        target = part
        try:
            await asyncio.to_thread(
                _download_output, output_url, self.endpoint, part,
                _MAX_IMAGE_BYTES if self.model_type == "image" else _MAX_VIDEO_BYTES,
            )
            if self.model_type == "image":
                extension, mime, width, height = await asyncio.to_thread(self._validate_image, part)
                target = part.with_suffix(f".{extension}")
                part.replace(target)
                extra: dict[str, Any] = {}
                asset_type = "image"
            else:
                def read_header() -> bytes:
                    with part.open("rb") as input_file:
                        return input_file.read(16)

                header = await asyncio.to_thread(read_header)
                if len(header) >= 12 and header[4:8] == b"ftyp":
                    extension = "mp4"
                elif header.startswith(b"\x1aE\xdf\xa3"):
                    extension = "webm"
                else:
                    raise ServiceError("MODEL_UNAVAILABLE", "魔塔返回视频文件头不在 MP4/WebM 白名单内", 502)
                target = part.with_suffix(f".{extension}")
                part.replace(target)
                width, height, duration, actual_fps, codec = await self._probe_video(target)
                if codec not in _PLAYABLE_CODECS[extension]:
                    raise ServiceError("MODEL_UNAVAILABLE", f"魔塔视频编码 {codec} 与 {extension} 容器不在可播放白名单内", 502)
                mime = _VIDEO_FORMATS[extension]
                extra = {"duration": duration, "fps": actual_fps, "video_codec": codec}
                asset_type = "video"
        except Exception:
            try:
                part.unlink(missing_ok=True)
                target.unlink(missing_ok=True)
            except OSError:
                pass
            raise
        finally:
            self._pending.pop(task_id, None)
        parameters = dict(request.parameters)
        parameters.update({"width": width, "height": height, "seed": pending.seed})
        if isinstance(request, GenerateVideoRequest):
            parameters.update({"duration": request.duration, "fps": request.fps, "generation_mode": request.generation_mode})
        return {
            "id": new_id(),
            "shot_id": request.shot_id,
            "asset_type": asset_type,
            "relative_path": target.relative_to(root).as_posix(),
            "mime_type": mime,
            "file_size": target.stat().st_size,
            "width": width,
            "height": height,
            **extra,
            "provider": "ModelScope 魔塔",
            "model_id": self.record.id,
            "model_version": self.record.model_version or "registered",
            "prompt": request.prompt,
            "negative_prompt": getattr(request, "negative_prompt", ""),
            "seed": pending.seed,
            "parameters": parameters,
            "generation_mode": "text_to_image" if self.model_type == "image" else request.generation_mode,
            "provider_task_id": pending.provider_task_id,
            "transport": "modelscope_aigc_async",
        }
