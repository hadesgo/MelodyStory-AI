from __future__ import annotations

import asyncio
import copy
import hashlib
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


_PLACEHOLDER = re.compile(r"\{\{([^{}]*)\}\}")
_ALLOWED_PLACEHOLDERS = {
    "prompt",
    "negative_prompt",
    "seed",
    "width",
    "height",
    "checkpoint",
    "source_image",
    "duration",
    "fps",
}
_IMAGE_PLACEHOLDERS = {"prompt", "negative_prompt", "seed", "width", "height", "checkpoint"}
_VIDEO_PLACEHOLDERS = _ALLOWED_PLACEHOLDERS
_IMAGE_OUTPUTS = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "webp": "image/webp"}
_VIDEO_OUTPUTS = {"mp4": "video/mp4", "webm": "video/webm"}
_PLAYABLE_CODECS = {"mp4": {"h264", "av1"}, "webm": {"vp8", "vp9", "av1"}}
_UPLOAD_IMAGES = {"PNG": ("png", "image/png"), "JPEG": ("jpg", "image/jpeg"), "WEBP": ("webp", "image/webp")}


class _RejectRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ANN001
        return None


def default_image_workflow() -> dict[str, Any]:
    """A small SD-family ComfyUI graph. Custom models can register their own graph."""
    return {
        "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "{{checkpoint}}"}},
        "2": {"class_type": "CLIPTextEncode", "inputs": {"text": "{{prompt}}", "clip": ["1", 1]}},
        "3": {"class_type": "CLIPTextEncode", "inputs": {"text": "{{negative_prompt}}", "clip": ["1", 1]}},
        "4": {"class_type": "EmptyLatentImage", "inputs": {"width": "{{width}}", "height": "{{height}}", "batch_size": 1}},
        "5": {
            "class_type": "KSampler",
            "inputs": {
                "seed": "{{seed}}", "steps": 24, "cfg": 7, "sampler_name": "dpmpp_2m", "scheduler": "karras", "denoise": 1,
                "model": ["1", 0], "positive": ["2", 0], "negative": ["3", 0], "latent_image": ["4", 0],
            },
        },
        "6": {"class_type": "VAEDecode", "inputs": {"samples": ["5", 0], "vae": ["1", 2]}},
        "7": {"class_type": "SaveImage", "inputs": {"filename_prefix": "MelodyStory", "images": ["6", 0]}},
    }


def validate_workflow(workflow: dict[str, Any], model_type: str = "image") -> None:
    if not isinstance(workflow, dict) or not workflow or len(workflow) > 500:
        raise ServiceError("INVALID_REQUEST", "ComfyUI 工作流必须包含 1 到 500 个节点", 422)
    encoded = json.dumps(workflow, ensure_ascii=False)
    if len(encoded.encode("utf-8")) > 1_000_000:
        raise ServiceError("INVALID_REQUEST", "ComfyUI 工作流不能超过 1 MB", 422)
    allowed = _VIDEO_PLACEHOLDERS if model_type == "video" else _IMAGE_PLACEHOLDERS
    unknown = sorted({name for name in _PLACEHOLDER.findall(encoded) if name not in allowed})
    if unknown:
        raise ServiceError("INVALID_REQUEST", f"ComfyUI 工作流包含未知占位符：{', '.join(unknown)}", 422)
    residual = _PLACEHOLDER.sub("", encoded)
    if "{{" in residual:
        raise ServiceError("INVALID_REQUEST", "ComfyUI 工作流包含未闭合或格式错误的占位符", 422)
    for node_id, node in workflow.items():
        if not isinstance(node_id, str) or not isinstance(node, dict) or not isinstance(node.get("class_type"), str) or not isinstance(node.get("inputs"), dict):
            raise ServiceError("INVALID_REQUEST", "ComfyUI 工作流节点需要字符串 class_type 与对象 inputs", 422)


def _credential_headers(credential_env: str | None) -> dict[str, str]:
    if not credential_env:
        return {}
    value = os.getenv(credential_env)
    if not value:
        raise ServiceError("MODEL_UNAVAILABLE", f"缺少模型凭证环境变量 {credential_env}", 503)
    return {"Authorization": f"Bearer {value}"}


def _provider_error(status: int, detail: str = "") -> ServiceError:
    return ServiceError("MODEL_UNAVAILABLE", f"ComfyUI 返回 HTTP {status}", 502, {"provider_status": status, "provider_message": detail[:500]})


def _request_json(endpoint: str, credential_env: str | None, method: str, path: str, payload: dict[str, Any] | None = None, timeout: float = 30) -> Any:
    headers = {"Accept": "application/json", **_credential_headers(credential_env)}
    data = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(f"{endpoint}{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.build_opener(_RejectRedirects()).open(request, timeout=timeout) as response:
            raw = response.read(8_000_001)
        if len(raw) > 8_000_000:
            raise ServiceError("MODEL_UNAVAILABLE", "ComfyUI 响应超过 8 MB 安全上限", 502)
        return json.loads(raw.decode("utf-8")) if raw.strip() else {}
    except urllib.error.HTTPError as exc:
        detail = exc.read(500).decode("utf-8", errors="replace")
        raise _provider_error(exc.code, detail) from exc
    except (TimeoutError, socket.timeout) as exc:
        raise ServiceError("MODEL_TIMEOUT", "ComfyUI 请求超时", 504) from exc
    except (urllib.error.URLError, ValueError, UnicodeDecodeError) as exc:
        raise ServiceError("MODEL_UNAVAILABLE", "无法连接或解析 ComfyUI 响应", 503) from exc


def _upload_image(endpoint: str, credential_env: str | None, source: Path, filename_stem: str) -> str:
    if source.stat().st_size > 64_000_000:
        raise ServiceError("INVALID_REQUEST", "参考图不能超过 64 MB", 413)
    with source.open("rb") as input_file:
        raw = input_file.read(64_000_001)
    if len(raw) > 64_000_000:
        raise ServiceError("INVALID_REQUEST", "参考图不能超过 64 MB", 413)
    try:
        with Image.open(BytesIO(raw)) as image:
            image_format = image.format
            width, height = image.size
            if width <= 0 or height <= 0 or width > 4096 or height > 4096 or width * height > 16_777_216:
                raise ServiceError("INVALID_REQUEST", "参考图尺寸超过安全上限", 413)
            image.verify()
    except ServiceError:
        raise
    except Exception as exc:
        raise ServiceError("INVALID_REQUEST", "图生视频参考图不是可解码的 PNG、JPEG 或 WebP", 422) from exc
    if image_format not in _UPLOAD_IMAGES:
        raise ServiceError("INVALID_REQUEST", "图生视频参考图只支持 PNG、JPEG 或 WebP", 422)
    suffix, mime = _UPLOAD_IMAGES[image_format]
    filename = f"{filename_stem}.{suffix}"
    boundary = f"----MelodyStory{secrets.token_hex(12)}"
    body = bytearray()
    body.extend(f"--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{filename}\"\r\nContent-Type: {mime}\r\n\r\n".encode())
    body.extend(raw)
    body.extend(f"\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\ntrue\r\n--{boundary}--\r\n".encode())
    request = urllib.request.Request(
        f"{endpoint}/upload/image",
        data=bytes(body),
        headers={"Accept": "application/json", "Content-Type": f"multipart/form-data; boundary={boundary}", **_credential_headers(credential_env)},
        method="POST",
    )
    try:
        with urllib.request.build_opener(_RejectRedirects()).open(request, timeout=60) as response:
            payload = json.loads(response.read(1_000_001).decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raise _provider_error(exc.code, exc.read(500).decode("utf-8", errors="replace")) from exc
    except (TimeoutError, socket.timeout) as exc:
        raise ServiceError("MODEL_TIMEOUT", "上传 ComfyUI 参考图超时", 504) from exc
    except (urllib.error.URLError, ValueError, UnicodeDecodeError) as exc:
        raise ServiceError("MODEL_UNAVAILABLE", "无法上传 ComfyUI 参考图", 503) from exc
    name = payload.get("name") if isinstance(payload, dict) else None
    if not isinstance(name, str) or not name.strip():
        raise ServiceError("MODEL_UNAVAILABLE", "ComfyUI 上传响应缺少文件名", 502)
    subfolder = payload.get("subfolder")
    return f"{subfolder}/{name}" if isinstance(subfolder, str) and subfolder else name


def _download_file(endpoint: str, credential_env: str | None, item: dict[str, Any], target: Path, limit: int) -> None:
    query = urllib.parse.urlencode({"filename": item["filename"], "subfolder": item.get("subfolder", ""), "type": item.get("type", "output")})
    request = urllib.request.Request(f"{endpoint}/view?{query}", headers=_credential_headers(credential_env), method="GET")
    target.parent.mkdir(parents=True, exist_ok=True)
    try:
        with urllib.request.build_opener(_RejectRedirects()).open(request, timeout=120) as response:
            declared = response.headers.get("Content-Length")
            if declared and declared.isdigit() and int(declared) > limit:
                raise ServiceError("MODEL_UNAVAILABLE", "ComfyUI 输出文件超过安全上限", 502)
            written = 0
            with target.open("xb") as output:
                while True:
                    chunk = response.read(min(1024 * 1024, limit - written + 1))
                    if not chunk:
                        break
                    written += len(chunk)
                    if written > limit:
                        raise ServiceError("MODEL_UNAVAILABLE", "ComfyUI 输出文件超过安全上限", 502)
                    output.write(chunk)
            if written == 0:
                raise ServiceError("MODEL_UNAVAILABLE", "ComfyUI 返回了空文件", 502)
    except urllib.error.HTTPError as exc:
        error: Exception = _provider_error(exc.code, exc.read(500).decode("utf-8", errors="replace"))
    except (TimeoutError, socket.timeout) as exc:
        error = ServiceError("MODEL_TIMEOUT", "下载 ComfyUI 输出文件超时", 504)
    except urllib.error.URLError as exc:
        error = ServiceError("MODEL_UNAVAILABLE", "无法下载 ComfyUI 输出文件", 503)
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
    raise ServiceError("MODEL_UNAVAILABLE", "保存 ComfyUI 输出文件失败", 503) from error


def _replace_markers(value: Any, replacements: dict[str, Any]) -> Any:
    if isinstance(value, dict):
        return {key: _replace_markers(item, replacements) for key, item in value.items()}
    if isinstance(value, list):
        return [_replace_markers(item, replacements) for item in value]
    if isinstance(value, str):
        exact = _PLACEHOLDER.fullmatch(value)
        if exact:
            return replacements[exact.group(1)]
        return _PLACEHOLDER.sub(lambda match: str(replacements[match.group(1)]), value)
    return value


def _queue_entry_matches(entry: Any, task_id: str) -> bool:
    if isinstance(entry, list):
        return len(entry) > 1 and entry[1] == task_id
    if isinstance(entry, dict):
        return entry.get("prompt_id") == task_id or entry.get("id") == task_id
    return False


def _queue_contains(queue: Any, key: str, task_id: str) -> bool:
    entries = queue.get(key, []) if isinstance(queue, dict) else []
    return isinstance(entries, list) and any(_queue_entry_matches(entry, task_id) for entry in entries)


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


@dataclass
class _Pending:
    request: GenerateImageRequest | GenerateVideoRequest
    seed: int
    workflow_sha256: str
    provider_prompt_id: str


class ComfyUIAdapter(ModelAdapter):
    """ComfyUI HTTP adapter with explicit graph substitution and zero implicit fallback."""

    def __init__(self, record: "RegisteredModel", ffprobe: str = "ffprobe"):
        self.record = record
        self.model_id = record.id
        self.model_type = record.model_type
        self.ffprobe = ffprobe
        self._pending: dict[str, _Pending] = {}

    def _workflow(self) -> dict[str, Any]:
        if self.record.workflow_json is None and self.model_type == "video":
            raise ServiceError("MODEL_UNAVAILABLE", "视频模型缺少已注册的 ComfyUI 工作流", 409)
        workflow = self.record.workflow_json if self.record.workflow_json is not None else default_image_workflow()
        validate_workflow(workflow, self.model_type)
        return workflow

    async def get_capabilities(self) -> dict[str, Any]:
        workflow = self._workflow()
        encoded = json.dumps(workflow)
        markers = set(_PLACEHOLDER.findall(encoded))
        tasks = ["text_to_image"] if self.model_type == "image" else []
        if self.model_type == "video":
            tasks.append("image_to_video" if "source_image" in markers else "text_to_video")
        return {
            "model_id": self.model_id,
            "model_type": self.model_type,
            "supported_tasks": tasks,
            "supported_inputs": ["text", *(["image/png", "image/jpeg"] if "source_image" in markers else [])],
            "supported_outputs": ["image/png"] if self.model_type == "image" else ["video/mp4", "video/webm"],
            "max_resolution": "4096x4096" if self.model_type == "image" else "3840x2160",
            "max_duration": None if self.model_type == "image" else 30,
            "supports_reference_images": "source_image" in markers,
            "supports_character_reference": False,
            "supports_negative_prompt": "negative_prompt" in markers,
            "supports_seed": "seed" in markers,
            "deployment": self.record.deployment_type,
            "cost": "provider-dependent",
            "quality_tier": self.record.quality_tier,
            "estimated_cost_usd": self.record.estimated_cost_usd,
            "expected_latency_seconds": self.record.expected_latency_seconds,
            "min_vram_gb": self.record.min_vram_gb,
            "license_name": self.record.license_name,
            "description": f"ComfyUI 工作流适配器 · {self.record.model_name}",
        }

    async def test_connection(self) -> dict[str, Any]:
        system = await asyncio.to_thread(_request_json, self.record.endpoint, self.record.credential_env, "GET", "/system_stats")
        return {"connected": True, "visible_models": 0, "system": system if isinstance(system, dict) else {}}

    async def validate_input(self, request: Any) -> None:
        markers = set(_PLACEHOLDER.findall(json.dumps(self._workflow(), ensure_ascii=False)))
        if self.model_type == "image":
            if not isinstance(request, GenerateImageRequest):
                raise ServiceError("INVALID_REQUEST", "图像模型需要图像生成请求", 422)
            if len(request.prompt) > 8000 or len(request.negative_prompt) > 4000:
                raise ServiceError("INVALID_REQUEST", "提示词超过 ComfyUI 适配器安全上限", 422)
        else:
            if not isinstance(request, GenerateVideoRequest):
                raise ServiceError("INVALID_REQUEST", "视频模型需要视频生成请求", 422)
            if len(request.prompt) > 8000 or len(request.negative_prompt) > 4000:
                raise ServiceError("INVALID_REQUEST", "提示词超过 ComfyUI 适配器安全上限", 422)
            requires_source = "source_image" in markers
            if request.generation_mode == "image_to_video" and not requires_source:
                raise ServiceError("INVALID_REQUEST", "所选工作流未声明 source_image，不能执行图生视频", 422)
            if request.generation_mode == "text_to_video" and requires_source:
                raise ServiceError("INVALID_REQUEST", "所选工作流要求 source_image，只能执行图生视频", 422)
            if request.generation_mode == "image_to_video":
                if not request.source_image:
                    raise ServiceError("INVALID_REQUEST", "图生视频请求缺少源关键帧", 422)
                root = Path(request.project_dir).expanduser().resolve()
                source = Path(request.source_image)
                if not source.is_absolute():
                    source = root / source
                source = source.resolve()
                if not source.is_file() or not source.is_relative_to(root):
                    raise ServiceError("FILE_NOT_FOUND", "源关键帧不存在或不在项目目录内", 404)
        if request.negative_prompt.strip() and "negative_prompt" not in markers:
            raise ServiceError("INVALID_REQUEST", "所选 ComfyUI 工作流未声明 negative_prompt，不能接收反向提示词", 422)
        seed = _integer(request.parameters.get("seed"), -1, "seed", -(2**31), 2**32 - 1)
        if seed >= 0 and "seed" not in markers:
            raise ServiceError("INVALID_REQUEST", "所选 ComfyUI 工作流未声明 seed，不能固定随机种子", 422)

    async def submit(self, request: Any) -> dict[str, Any]:
        await self.validate_input(request)
        workflow = copy.deepcopy(self._workflow())
        task_id = new_id()
        parameters = request.parameters if isinstance(request.parameters, dict) else {}
        if self.model_type == "image":
            width = _integer(parameters.get("width"), 1024, "width", 64, 4096)
            height = _integer(parameters.get("height"), 1024, "height", 64, 4096)
            duration = 0.0
            fps = 0
        else:
            width = request.width
            height = request.height
            duration = request.duration
            fps = request.fps
        raw_seed = _integer(parameters.get("seed"), -1, "seed", -(2**31), 2**32 - 1)
        seed = raw_seed if raw_seed >= 0 else secrets.randbelow(2**31)
        replacements: dict[str, Any] = {
            "prompt": request.prompt,
            "negative_prompt": getattr(request, "negative_prompt", ""),
            "seed": seed,
            "width": width,
            "height": height,
            "checkpoint": self.record.model_name,
            "duration": duration,
            "fps": fps,
        }
        if self.model_type == "video" and isinstance(request, GenerateVideoRequest):
            if request.generation_mode == "image_to_video":
                root = Path(request.project_dir).expanduser().resolve()
                source = Path(request.source_image or "")
                if not source.is_absolute():
                    source = root / source
                source = source.resolve()
                uploaded = await asyncio.to_thread(
                    _upload_image, self.record.endpoint, self.record.credential_env, source, f"melodystory_{task_id}"
                )
                replacements["source_image"] = uploaded
            else:
                replacements["source_image"] = ""
        rendered = _replace_markers(workflow, replacements)
        encoded = json.dumps(rendered, ensure_ascii=False, sort_keys=True)
        if len(encoded.encode("utf-8")) > 2_000_000:
            raise ServiceError("INVALID_REQUEST", "渲染后的 ComfyUI 工作流超过 2 MB 上限", 413)
        response = await asyncio.to_thread(
            _request_json, self.record.endpoint, self.record.credential_env, "POST", "/prompt", {"prompt": rendered, "client_id": f"melodystory-{new_id()}"}
        )
        prompt_id = response.get("prompt_id") if isinstance(response, dict) else None
        if not isinstance(prompt_id, str) or not prompt_id:
            raise ServiceError("MODEL_UNAVAILABLE", "ComfyUI 未返回 prompt_id，工作流可能校验失败", 502)
        workflow_hash = hashlib.sha256(encoded.encode("utf-8")).hexdigest()
        self._pending[prompt_id] = _Pending(request=request, seed=seed, workflow_sha256=workflow_hash, provider_prompt_id=prompt_id)
        return {"task_id": prompt_id, "status": "queued", "provider": "ComfyUI", "provider_prompt_id": prompt_id}

    async def get_status(self, task_id: str) -> dict[str, Any]:
        if task_id not in self._pending:
            raise ServiceError("TASK_NOT_FOUND", "ComfyUI 任务不存在", 404)
        history = await asyncio.to_thread(_request_json, self.record.endpoint, self.record.credential_env, "GET", f"/history/{urllib.parse.quote(task_id, safe='')}")
        entry = history.get(task_id) if isinstance(history, dict) else None
        if isinstance(entry, dict):
            status = entry.get("status") if isinstance(entry.get("status"), dict) else {}
            if status.get("status_str") == "error":
                self._pending.pop(task_id, None)
                messages = status.get("messages") if isinstance(status.get("messages"), list) else []
                detail = json.dumps(messages[-1], ensure_ascii=False)[:500] if messages else "ComfyUI 工作流执行失败"
                return {"task_id": task_id, "status": "failed", "error": {"code": "MODEL_UNAVAILABLE", "message": detail}}
            if status.get("completed") is True or status.get("status_str") == "success":
                return {"task_id": task_id, "status": "completed", "progress": 100}
            return {"task_id": task_id, "status": "running", "progress": 70}
        queue = await asyncio.to_thread(_request_json, self.record.endpoint, self.record.credential_env, "GET", "/queue")
        for key in ("queue_running", "queue_pending"):
            if _queue_contains(queue, key, task_id):
                return {"task_id": task_id, "status": "running" if key == "queue_running" else "queued", "progress": 55 if key == "queue_running" else 35}
        return {"task_id": task_id, "status": "queued", "progress": 30}

    async def cancel(self, task_id: str) -> bool:
        if task_id not in self._pending:
            return False
        try:
            queue = await asyncio.to_thread(_request_json, self.record.endpoint, self.record.credential_env, "GET", "/queue")
            # ComfyUI's /interrupt endpoint targets the single globally running prompt.
            # Never call it for a prompt that is still pending behind another job.
            if _queue_contains(queue, "queue_running", task_id):
                await asyncio.to_thread(_request_json, self.record.endpoint, self.record.credential_env, "POST", "/interrupt", {})
            await asyncio.to_thread(_request_json, self.record.endpoint, self.record.credential_env, "POST", "/queue", {"delete": [task_id]})
            self._pending.pop(task_id, None)
            return True
        except ServiceError:
            return False

    def _output_item(self, entry: dict[str, Any]) -> tuple[dict[str, Any], str, str]:
        allowed = _IMAGE_OUTPUTS if self.model_type == "image" else _VIDEO_OUTPUTS
        outputs = entry.get("outputs") if isinstance(entry.get("outputs"), dict) else {}
        for node in outputs.values():
            if not isinstance(node, dict):
                continue
            for field in ("images", "videos", "gifs"):
                for item in node.get(field, []) if isinstance(node.get(field), list) else []:
                    if not isinstance(item, dict) or not isinstance(item.get("filename"), str):
                        continue
                    extension = Path(item["filename"]).suffix.lower().lstrip(".")
                    if extension in allowed:
                        return item, extension, allowed[extension]
        expected = "图像" if self.model_type == "image" else "MP4/WebM 视频"
        raise ServiceError("MODEL_UNAVAILABLE", f"ComfyUI 工作流没有返回可登记的{expected}", 502)

    async def _probe_video(self, path: Path) -> tuple[int, int, float, float, str]:
        if not path.is_file():
            raise ServiceError("MODEL_UNAVAILABLE", "ComfyUI 视频文件不存在", 502)
        process = await asyncio.create_subprocess_exec(
            self.ffprobe, "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,codec_name,avg_frame_rate:format=duration", "-of", "json", str(path),
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        )
        try:
            stdout, _ = await asyncio.wait_for(process.communicate(), timeout=20)
        except TimeoutError as exc:
            await terminate_process(process)
            raise ServiceError("MODEL_TIMEOUT", "FFprobe 校验 ComfyUI 视频超时", 504) from exc
        except asyncio.CancelledError:
            await terminate_process(process)
            raise
        if process.returncode != 0:
            raise ServiceError("MODEL_UNAVAILABLE", "ComfyUI 返回的视频无法通过 FFprobe 解码", 502)
        try:
            payload = json.loads(stdout.decode("utf-8"))
            stream = payload["streams"][0]
            width, height = int(stream["width"]), int(stream["height"])
            duration = float(payload["format"]["duration"])
            codec = str(stream["codec_name"])
            numerator, denominator = str(stream["avg_frame_rate"]).split("/", 1)
            fps = float(numerator) / float(denominator)
        except (KeyError, IndexError, TypeError, ValueError, ZeroDivisionError, json.JSONDecodeError) as exc:
            raise ServiceError("MODEL_UNAVAILABLE", "ComfyUI 视频缺少有效画面或时长元数据", 502) from exc
        if width <= 0 or height <= 0 or duration <= 0 or fps <= 0 or not math.isfinite(fps) or not codec:
            raise ServiceError("MODEL_UNAVAILABLE", "ComfyUI 视频尺寸或时长无效", 502)
        return width, height, duration, fps, codec

    async def get_result(self, task_id: str) -> dict[str, Any]:
        try:
            return await self._get_result(task_id)
        finally:
            self._pending.pop(task_id, None)

    async def _get_result(self, task_id: str) -> dict[str, Any]:
        pending = self._pending.get(task_id)
        if not pending:
            raise ServiceError("TASK_NOT_FOUND", "ComfyUI 任务不存在", 404)
        history = await asyncio.to_thread(_request_json, self.record.endpoint, self.record.credential_env, "GET", f"/history/{urllib.parse.quote(task_id, safe='')}")
        entry = history.get(task_id) if isinstance(history, dict) else None
        if not isinstance(entry, dict):
            raise ServiceError("TASK_CONFLICT", "ComfyUI 任务尚未完成", 409)
        item, extension, mime = self._output_item(entry)
        request = pending.request
        root = Path(request.project_dir).expanduser().resolve()
        safe_code = "".join(char for char in request.shot_code if char.isalnum() or char in "-_") or "shot"
        folder = "assets/generated/images" if self.model_type == "image" else "assets/generated/videos"
        relative = f"{folder}/{safe_code}_{new_id().split('-')[0]}.{extension}"
        target = _safe_child(root, relative)
        await asyncio.to_thread(
            _download_file, self.record.endpoint, self.record.credential_env, item, target,
            32_000_000 if self.model_type == "image" else 512_000_000,
        )
        try:
            with target.open("rb") as output:
                header = output.read(16)
            if self.model_type == "image":
                if extension == "png" and not header.startswith(b"\x89PNG\r\n\x1a\n"):
                    raise ServiceError("MODEL_UNAVAILABLE", "ComfyUI 返回文件不是有效 PNG", 502)
                if extension in {"jpg", "jpeg"} and not header.startswith(b"\xff\xd8"):
                    raise ServiceError("MODEL_UNAVAILABLE", "ComfyUI 返回文件不是有效 JPEG", 502)
                if extension == "webp" and not (header.startswith(b"RIFF") and header[8:12] == b"WEBP"):
                    raise ServiceError("MODEL_UNAVAILABLE", "ComfyUI 返回文件不是有效 WebP", 502)
                try:
                    with Image.open(target) as image:
                        width, height = image.size
                        duration = 0.0
                        if width <= 0 or height <= 0 or width > 4096 or height > 4096 or width * height > 16_777_216:
                            raise ServiceError("MODEL_UNAVAILABLE", "ComfyUI 返回图像尺寸超过安全上限", 502)
                        image.verify()
                except Exception as exc:
                    if isinstance(exc, ServiceError):
                        raise
                    raise ServiceError("MODEL_UNAVAILABLE", "ComfyUI 返回图像无法解码", 502) from exc
                asset_type = "image"
                extra: dict[str, Any] = {}
            else:
                valid_signature = (extension == "webm" and header.startswith(b"\x1aE\xdf\xa3")) or (extension == "mp4" and len(header) >= 12 and header[4:8] == b"ftyp")
                if not valid_signature:
                    raise ServiceError("MODEL_UNAVAILABLE", "ComfyUI 返回视频文件头与扩展名不符", 502)
                width, height, duration, actual_fps, codec = await self._probe_video(target)
                if codec not in _PLAYABLE_CODECS[extension]:
                    raise ServiceError("MODEL_UNAVAILABLE", f"ComfyUI 视频编码 {codec} 与 {extension} 容器不在可播放白名单内", 502)
                asset_type = "video"
                extra = {"fps": actual_fps, "video_codec": codec}
        except Exception:
            try:
                target.unlink(missing_ok=True)
            except OSError:
                pass
            raise
        parameters = dict(request.parameters)
        parameters.update({"width": width, "height": height, "seed": pending.seed})
        if isinstance(request, GenerateVideoRequest):
            parameters.update({"duration": request.duration, "fps": request.fps, "generation_mode": request.generation_mode})
        return {
            "id": new_id(),
            "shot_id": request.shot_id,
            "asset_type": asset_type,
            "relative_path": relative,
            "mime_type": mime,
            "file_size": target.stat().st_size,
            "width": width,
            "height": height,
            **extra,
            **({"duration": duration} if asset_type == "video" else {}),
            "provider": "ComfyUI",
            "model_id": self.record.id,
            "model_version": self.record.model_version or "registered",
            "prompt": request.prompt,
            "negative_prompt": getattr(request, "negative_prompt", ""),
            "seed": pending.seed,
            "parameters": parameters,
            "generation_mode": "text_to_image" if self.model_type == "image" else request.generation_mode,
            "workflow_sha256": pending.workflow_sha256,
            "provider_prompt_id": pending.provider_prompt_id,
        }
