from __future__ import annotations

import asyncio
import http.client
import json
import os
import re
import shutil
import socket
import subprocess
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Callable

from .adapters import ModelAdapter, run_adapter
from .comfy import ComfyUIAdapter, default_image_workflow, validate_workflow
from .errors import ServiceError
from .modelscope_aigc import ModelScopeAIGCAdapter
from .nunchux import NunchuxOptimizedAdapter, validate_nunchux_configuration
from .protocol import new_id, utc_now
from .schemas import GenerateImageRequest, GenerateVideoRequest, ModelRegisterRequest, ModelUpdateRequest


_ENV_NAME = re.compile(r"^[A-Z_][A-Z0-9_]*$")
_QUALITY_RANK = {"draft": 0, "standard": 1, "cinematic": 2}
_MAX_MODEL_RESPONSE_BYTES = 8_000_000


def _content_text(value: Any) -> str:
    """Return only user-visible answer text from an OpenAI-compatible content field."""
    if isinstance(value, str):
        return value
    if not isinstance(value, list):
        return ""
    parts: list[str] = []
    for part in value:
        if isinstance(part, str):
            parts.append(part)
        elif isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str):
            parts.append(part["text"])
    return "".join(parts)


def available_vram_gb() -> float:
    """Return the largest detected GPU memory capacity without assuming CUDA is present."""
    executable = shutil.which("nvidia-smi")
    if not executable:
        return 0.0
    try:
        completed = subprocess.run(
            [executable, "--query-gpu=memory.total", "--format=csv,noheader,nounits"],
            capture_output=True,
            text=True,
            timeout=3,
            check=True,
        )
        values = [float(line.strip()) / 1024 for line in completed.stdout.splitlines() if line.strip()]
        return max(values, default=0.0)
    except (OSError, subprocess.SubprocessError, ValueError):
        return 0.0


class _RejectRedirects(urllib.request.HTTPRedirectHandler):
    """Never forward provider credentials to a redirected origin."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ANN001
        return None


def _validated_endpoint(value: str) -> str:
    endpoint = value.strip().rstrip("/")
    parsed = urllib.parse.urlparse(endpoint)
    try:
        parsed.port
    except ValueError as exc:
        raise ServiceError("INVALID_REQUEST", "模型地址端口无效", 422) from exc
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
    ):
        raise ServiceError("INVALID_REQUEST", "模型地址必须是无内嵌凭证的 HTTP(S) 基础地址", 422)
    if parsed.scheme == "http" and parsed.hostname not in {"127.0.0.1", "localhost", "::1"}:
        raise ServiceError("INVALID_REQUEST", "非本机模型地址必须使用 HTTPS", 422)
    return endpoint


@dataclass
class RegisteredModel:
    id: str
    name: str
    provider: str
    model_type: str
    model_version: str
    deployment_type: str
    endpoint: str
    model_name: str
    credential_env: str | None
    enabled: bool
    created_at: str
    updated_at: str
    adapter_type: str = "openai_compatible"
    workflow_json: dict[str, Any] | None = None
    quality_tier: str = "standard"
    estimated_cost_usd: float | None = None
    expected_latency_seconds: float = 0.0
    min_vram_gb: float = 0.0
    license_name: str = ""
    generation_mode: str | None = None


class OpenAICompatibleTextAdapter(ModelAdapter):
    model_type = "text"
    request_timeout_seconds = 20.0

    def __init__(self, record: RegisteredModel):
        self.record = record
        self.model_id = record.id
        self._results: dict[str, Any] = {}

    async def get_capabilities(self) -> dict[str, Any]:
        return {
            "model_id": self.model_id,
            "model_type": "text",
            "supported_tasks": ["chat_completions"],
            "supported_inputs": ["text"],
            "supported_outputs": ["text"],
            "max_resolution": None,
            "max_duration": None,
            "supports_reference_images": False,
            "supports_character_reference": False,
            "supports_negative_prompt": False,
            "supports_seed": False,
            "deployment": self.record.deployment_type,
            "cost": "provider-dependent",
            "quality_tier": self.record.quality_tier,
            "estimated_cost_usd": self.record.estimated_cost_usd,
            "expected_latency_seconds": self.record.expected_latency_seconds,
            "min_vram_gb": self.record.min_vram_gb,
            "license_name": self.record.license_name,
            "description": f"OpenAI 兼容文本模型 · {self.record.model_name}",
        }

    def _authorization(self) -> dict[str, str]:
        if not self.record.credential_env:
            return {}
        value = os.getenv(self.record.credential_env)
        if not value:
            raise ServiceError(
                "MODEL_UNAVAILABLE",
                f"缺少模型凭证环境变量 {self.record.credential_env}",
                503,
            )
        return {"Authorization": f"Bearer {value}"}

    def _request_sync(self, method: str, path: str, payload: dict[str, Any] | None = None) -> Any:
        headers = {"Accept": "application/json", **self._authorization()}
        data = None
        if payload is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(payload).encode("utf-8")
        request = urllib.request.Request(
            f"{self.record.endpoint}{path}", data=data, headers=headers, method=method
        )
        try:
            opener = urllib.request.build_opener(_RejectRedirects())
            with opener.open(request, timeout=self.request_timeout_seconds) as response:
                raw = response.read(_MAX_MODEL_RESPONSE_BYTES + 1)
            if len(raw) > _MAX_MODEL_RESPONSE_BYTES:
                raise ServiceError("MODEL_UNAVAILABLE", "模型响应超过 8 MB 安全上限", 502)
            return json.loads(raw.decode("utf-8"))
        except urllib.error.HTTPError as exc:
            detail = exc.read(500).decode("utf-8", errors="replace")
            raise ServiceError(
                "MODEL_UNAVAILABLE",
                f"模型服务返回 HTTP {exc.code}",
                502,
                {"provider_status": exc.code, "provider_message": detail},
            ) from exc
        except (TimeoutError, socket.timeout) as exc:
            raise ServiceError("MODEL_TIMEOUT", "模型服务请求超时", 504) from exc
        except (urllib.error.URLError, OSError, ValueError) as exc:
            raise ServiceError("MODEL_UNAVAILABLE", "无法连接或解析模型服务响应", 503) from exc

    def _request_stream_sync(self, payload: dict[str, Any]) -> str:
        """Consume an OpenAI-compatible SSE response and return final answer text only."""
        headers = {
            "Accept": "text/event-stream",
            "Content-Type": "application/json",
            **self._authorization(),
        }
        request = urllib.request.Request(
            f"{self.record.endpoint}/chat/completions",
            data=json.dumps(payload).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            opener = urllib.request.build_opener(_RejectRedirects())
            with opener.open(request, timeout=self.request_timeout_seconds) as response:
                content_type = response.headers.get_content_type()
                if content_type == "application/json":
                    raw = response.read(_MAX_MODEL_RESPONSE_BYTES + 1)
                    if len(raw) > _MAX_MODEL_RESPONSE_BYTES:
                        raise ServiceError("MODEL_UNAVAILABLE", "模型响应超过 8 MB 安全上限", 502)
                    return self._completion_text(json.loads(raw.decode("utf-8")))

                parts: list[str] = []
                data_lines: list[str] = []
                total_bytes = 0
                done = False

                def consume_event() -> bool:
                    nonlocal data_lines, done
                    if not data_lines:
                        return False
                    data = "\n".join(data_lines)
                    data_lines = []
                    if data.strip() == "[DONE]":
                        done = True
                        return True
                    try:
                        event = json.loads(data)
                    except json.JSONDecodeError as exc:
                        raise ServiceError("MODEL_UNAVAILABLE", "模型流式响应包含无效 JSON", 502) from exc
                    if not isinstance(event, dict):
                        raise ServiceError("MODEL_UNAVAILABLE", "模型流式响应格式无效", 502)
                    if event.get("error") is not None:
                        raise ServiceError("MODEL_UNAVAILABLE", "模型服务在流式响应中返回错误", 502)
                    choices = event.get("choices")
                    if not isinstance(choices, list):
                        return False
                    if not choices:
                        return False
                    choice = choices[0]
                    if not isinstance(choice, dict):
                        raise ServiceError("MODEL_UNAVAILABLE", "模型流式响应缺少有效 choice", 502)
                    delta = choice.get("delta")
                    if not isinstance(delta, dict):
                        delta = choice.get("message")
                    if isinstance(delta, dict):
                        # reasoning_content is intentionally ignored: it is not the final answer
                        # and must not be persisted as story output or task logs.
                        text = _content_text(delta.get("content"))
                        if text:
                            parts.append(text)
                    return False

                while not done:
                    raw_line = response.readline()
                    if not raw_line:
                        break
                    total_bytes += len(raw_line)
                    if total_bytes > _MAX_MODEL_RESPONSE_BYTES:
                        raise ServiceError("MODEL_UNAVAILABLE", "模型响应超过 8 MB 安全上限", 502)
                    line = raw_line.decode("utf-8").rstrip("\r\n")
                    if not line:
                        consume_event()
                    elif line.startswith(":"):
                        continue
                    elif line.startswith("data:"):
                        data_lines.append(line[5:].lstrip())
                if not done:
                    consume_event()
                return "".join(parts)
        except urllib.error.HTTPError as exc:
            detail = exc.read(500).decode("utf-8", errors="replace")
            raise ServiceError(
                "MODEL_UNAVAILABLE",
                f"模型服务返回 HTTP {exc.code}",
                502,
                {"provider_status": exc.code, "provider_message": detail},
            ) from exc
        except (TimeoutError, socket.timeout) as exc:
            raise ServiceError("MODEL_TIMEOUT", "模型服务请求超时", 504) from exc
        except (urllib.error.URLError, OSError, http.client.HTTPException, UnicodeDecodeError, ValueError) as exc:
            raise ServiceError("MODEL_UNAVAILABLE", "无法连接或解析模型服务响应", 503) from exc

    @staticmethod
    def _completion_text(response: Any) -> str:
        try:
            content = response["choices"][0]["message"]["content"]
        except (KeyError, IndexError, TypeError) as exc:
            raise ServiceError("MODEL_UNAVAILABLE", "模型响应缺少 choices[0].message.content", 502) from exc
        text = _content_text(content)
        if not text.strip():
            raise ServiceError("MODEL_UNAVAILABLE", "模型响应没有最终回答内容", 502)
        return text

    def _chat_completion_sync(self, payload: dict[str, Any]) -> Any:
        return self._request_sync("POST", "/chat/completions", payload)

    async def test_connection(self) -> dict[str, Any]:
        response = await asyncio.to_thread(self._request_sync, "GET", "/models")
        models = response.get("data", response.get("models", [])) if isinstance(response, dict) else []
        return {"connected": True, "visible_models": len(models) if isinstance(models, list) else 0}

    async def validate_input(self, request: Any) -> None:
        if not isinstance(request, dict):
            raise ServiceError("INVALID_REQUEST", "文本模型请求必须是对象", 422)
        messages = request.get("messages")
        prompt = request.get("prompt")
        if not isinstance(messages, list) and not isinstance(prompt, str):
            raise ServiceError("INVALID_REQUEST", "文本模型请求需要 messages 或 prompt", 422)

    async def submit(self, request: Any) -> dict[str, Any]:
        await self.validate_input(request)
        messages = request.get("messages")
        if not isinstance(messages, list):
            messages = [{"role": "user", "content": str(request.get("prompt", ""))}]
        payload: dict[str, Any] = {"model": self.record.model_name, "messages": messages}
        if isinstance(request.get("temperature"), (int, float)):
            payload["temperature"] = request["temperature"]
        response = await asyncio.to_thread(self._chat_completion_sync, payload)
        content = response if isinstance(response, str) else self._completion_text(response)
        if not content.strip():
            raise ServiceError("MODEL_UNAVAILABLE", "模型响应没有最终回答内容", 502)
        task_id = new_id()
        result = {"task_id": task_id, "status": "completed", "text": content, "model_id": self.model_id}
        self._results[task_id] = result
        return result

    async def get_status(self, task_id: str) -> dict[str, Any]:
        if task_id not in self._results:
            raise ServiceError("TASK_NOT_FOUND", "模型任务不存在", 404)
        return {"task_id": task_id, "status": "completed"}

    async def get_result(self, task_id: str) -> dict[str, Any]:
        result = self._results.get(task_id)
        if not result:
            raise ServiceError("TASK_NOT_FOUND", "模型任务不存在", 404)
        return result


class ModelScopeTextAdapter(OpenAICompatibleTextAdapter):
    """ModelScope API-Inference chat adapter with reasoning-stream aggregation."""

    request_timeout_seconds = 180.0

    async def get_capabilities(self) -> dict[str, Any]:
        capability = await super().get_capabilities()
        capability.update(
            {
                "description": f"魔塔 API-Inference 文本模型 · {self.record.model_name}",
                "transport": "openai_compatible_sse",
                "reasoning_content_handling": "ignored",
            }
        )
        return capability

    def _chat_completion_sync(self, payload: dict[str, Any]) -> str:
        return self._request_stream_sync({**payload, "stream": True})


class ModelRegistry:
    def __init__(self, state_dir: Path, builtins: list[ModelAdapter], ffprobe: str = "ffprobe", vram_probe: Callable[[], float] | None = None):
        self.path = state_dir / "models.json"
        self.builtins = {f"{adapter.model_id}:{adapter.model_type}": adapter for adapter in builtins}
        self._records: dict[str, RegisteredModel] = {}
        self._loaded: set[str] = set(self.builtins)
        self._adapters: dict[str, ModelAdapter] = {}
        self.ffprobe = ffprobe
        self._vram_probe = vram_probe or available_vram_gb
        self._available_vram: float | None = None
        self._load()

    def _load(self) -> None:
        backup = Path(f"{self.path}.bak")
        if not self.path.exists() and not backup.exists():
            return

        def read_records(path: Path) -> list[RegisteredModel]:
            raw_records = json.loads(path.read_text("utf-8"))
            if not isinstance(raw_records, list):
                raise ValueError("models.json must contain a list")
            records: list[RegisteredModel] = []
            for raw in raw_records:
                if not isinstance(raw, dict):
                    raise ValueError("models.json contains a non-object record")
                records.append(RegisteredModel(**raw))
            return records

        try:
            records = read_records(self.path)
        except (OSError, ValueError, TypeError) as primary_error:
            if not backup.exists():
                raise RuntimeError(
                    "模型注册表损坏且没有可用备份；为避免静默丢失模型配置，服务拒绝启动"
                ) from primary_error
            try:
                records = read_records(backup)
            except (OSError, ValueError, TypeError) as backup_error:
                raise RuntimeError("模型注册表及其备份均已损坏；服务拒绝启动") from backup_error
            temporary = self.path.with_suffix(".recover.tmp")
            shutil.copy2(backup, temporary)
            temporary.replace(self.path)
        for record in records:
            self._records[record.id] = record

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        backup = Path(f"{self.path}.bak")
        if self.path.exists():
            backup_temporary = Path(f"{backup}.tmp")
            shutil.copy2(self.path, backup_temporary)
            backup_temporary.replace(backup)
        temporary = self.path.with_suffix(".tmp")
        temporary.write_text(json.dumps([asdict(item) for item in self._records.values()], ensure_ascii=False, indent=2), "utf-8")
        temporary.replace(self.path)

    def _validate_record_fields(self, name: str, provider: str, model_name: str, endpoint: str, credential_env: str | None) -> tuple[str, str]:
        if not name.strip() or not provider.strip() or not model_name.strip():
            raise ServiceError("INVALID_REQUEST", "模型名称、供应商与远端模型名不能为空", 422)
        if credential_env and not _ENV_NAME.fullmatch(credential_env):
            raise ServiceError("INVALID_REQUEST", "credential_env 必须是环境变量名，不能填写真实密钥", 422)
        return _validated_endpoint(endpoint), credential_env

    def _adapter(self, record: RegisteredModel) -> ModelAdapter:
        if record.adapter_type == "nunchux":
            adapter = self._adapters.get(record.id)
            if adapter is None:
                adapter = NunchuxOptimizedAdapter(record, self.ffprobe)
                self._adapters[record.id] = adapter
            return adapter
        if record.adapter_type == "modelscope":
            if record.model_type == "text":
                return ModelScopeTextAdapter(record)
            adapter = self._adapters.get(record.id)
            if adapter is None:
                adapter = ModelScopeAIGCAdapter(record, self.ffprobe)
                self._adapters[record.id] = adapter
            return adapter
        if record.adapter_type != "comfyui":
            return OpenAICompatibleTextAdapter(record)
        adapter = self._adapters.get(record.id)
        if adapter is None:
            adapter = ComfyUIAdapter(record, self.ffprobe)
            self._adapters[record.id] = adapter
        return adapter

    async def _public_registered(self, record: RegisteredModel) -> dict[str, Any]:
        capability = await self._adapter(record).get_capabilities()
        return {
            **asdict(record),
            "id": record.id,
            "status": "disabled" if not record.enabled else "available",
            "loaded": record.id in self._loaded,
            "registered": True,
            "credential_configured": bool(record.credential_env and os.getenv(record.credential_env)),
            "capabilities": capability,
        }

    async def list_models(self) -> list[dict[str, Any]]:
        models: list[dict[str, Any]] = []
        for adapter in self.builtins.values():
            capability = await adapter.get_capabilities()
            models.append({
                "id": f"{capability['model_id']}:{capability['model_type']}",
                "model_id": capability["model_id"],
                "model_type": capability["model_type"],
                "name": "离线概念帧引擎" if capability["model_type"] == "image" else "离线关键帧运镜引擎",
                "provider": "MelodyStory",
                "model_version": "1.0.0",
                "deployment_type": "local",
                "enabled": True,
                "status": "available",
                "loaded": True,
                "registered": False,
                "quality_tier": "draft",
                "estimated_cost_usd": 0.0,
                "expected_latency_seconds": 2.0 if capability["model_type"] == "image" else 4.0,
                "min_vram_gb": 0.0,
                "license_name": "内置组件",
                "capabilities": capability,
            })
        for record in self._records.values():
            models.append(await self._public_registered(record))
        return models

    async def get_model(self, model_id: str) -> dict[str, Any]:
        record = self._records.get(model_id)
        if record:
            return await self._public_registered(record)
        for model in await self.list_models():
            if model["id"] == model_id or model.get("model_id") == model_id:
                return model
        raise ServiceError("MODEL_UNAVAILABLE", "模型不存在", 404)

    async def register(self, payload: ModelRegisterRequest) -> dict[str, Any]:
        endpoint, credential_env = self._validate_record_fields(payload.name, payload.provider, payload.model_name, payload.endpoint, payload.credential_env)
        workflow = payload.workflow_json
        if payload.adapter_type == "nunchux":
            validate_nunchux_configuration(payload.model_type, payload.model_name.strip(), payload.generation_mode)
        if payload.adapter_type == "comfyui":
            workflow = workflow if workflow is not None else default_image_workflow()
            validate_workflow(workflow, payload.model_type)
        stamp = utc_now()
        id_prefix = {"comfyui": "comfy", "modelscope": "modelscope", "nunchux": "nunchux"}.get(payload.adapter_type, "http-llm")
        record = RegisteredModel(
            id=f"{id_prefix}-{new_id()[:8]}", name=payload.name.strip(), provider=payload.provider.strip(),
            model_type=payload.model_type, model_version=payload.model_version.strip(), deployment_type=payload.deployment_type,
            endpoint=endpoint, model_name=payload.model_name.strip(), credential_env=credential_env,
            enabled=payload.enabled, created_at=stamp, updated_at=stamp,
            adapter_type=payload.adapter_type, workflow_json=workflow,
            quality_tier=payload.quality_tier, estimated_cost_usd=payload.estimated_cost_usd,
            expected_latency_seconds=payload.expected_latency_seconds,
            min_vram_gb=payload.min_vram_gb, license_name=payload.license_name,
            generation_mode=payload.generation_mode,
        )
        self._records[record.id] = record
        self._save()
        return await self._public_registered(record)

    async def update(self, model_id: str, payload: ModelUpdateRequest) -> dict[str, Any]:
        record = self._records.get(model_id)
        if not record:
            raise ServiceError("MODEL_UNAVAILABLE", "只有已注册的外部模型可以修改", 409)
        changes = payload.model_dump(exclude_unset=True)
        missing = object()
        generation_mode = changes.pop("generation_mode", missing)
        next_generation_mode = record.generation_mode if generation_mode is missing else generation_mode
        if record.adapter_type in {"modelscope", "nunchux"} and record.model_type == "video":
            if next_generation_mode not in {"image_to_video", "text_to_video"}:
                raise ServiceError("INVALID_REQUEST", "视频模型必须保留 text_to_video 或 image_to_video 模式", 422)
        elif next_generation_mode is not None:
            raise ServiceError("INVALID_REQUEST", "generation_mode 只适用于魔塔或 Nunchux 视频模型", 422)
        endpoint = changes.get("endpoint")
        endpoint = record.endpoint if endpoint is None else endpoint
        credential_env = changes.get("credential_env", record.credential_env) or None
        name = changes.get("name")
        name = record.name if name is None else name
        provider = changes.get("provider")
        provider = record.provider if provider is None else provider
        model_name = changes.get("model_name")
        model_name = record.model_name if model_name is None else model_name
        if record.adapter_type == "nunchux" and not credential_env:
            raise ServiceError("INVALID_REQUEST", "Nunchux 适配器必须保留读取 API Key 的环境变量名", 422)
        if record.adapter_type == "nunchux":
            validate_nunchux_configuration(record.model_type, model_name.strip(), next_generation_mode)
        endpoint, credential_env = self._validate_record_fields(name, provider, model_name, endpoint, credential_env)
        next_workflow = changes["workflow_json"] if changes.get("workflow_json") is not None else record.workflow_json
        if record.adapter_type == "comfyui" and next_workflow is None:
            if record.model_type == "video":
                raise ServiceError("INVALID_REQUEST", "视频模型必须保留 workflow_json", 422)
            next_workflow = default_image_workflow()
        if next_workflow is not None:
            validate_workflow(next_workflow, record.model_type)
        previous_connection = (
            record.endpoint,
            record.model_name,
            record.deployment_type,
            record.credential_env,
            record.adapter_type,
            record.generation_mode,
            json.dumps(record.workflow_json, ensure_ascii=False, sort_keys=True) if record.workflow_json is not None else None,
        )
        for key, value in changes.items():
            if key not in {"endpoint", "credential_env"} and value is not None:
                setattr(record, key, value.strip() if isinstance(value, str) else value)
        record.endpoint, record.credential_env, record.updated_at = endpoint, credential_env, utc_now()
        record.generation_mode = next_generation_mode
        if next_workflow is not None and record.workflow_json is None:
            record.workflow_json = next_workflow
        if not record.enabled or previous_connection != (
            record.endpoint,
            record.model_name,
            record.deployment_type,
            record.credential_env,
            record.adapter_type,
            record.generation_mode,
            json.dumps(record.workflow_json, ensure_ascii=False, sort_keys=True) if record.workflow_json is not None else None,
        ):
            self._loaded.discard(model_id)
        self._adapters.pop(model_id, None)
        self._save()
        return await self._public_registered(record)

    def remove(self, model_id: str) -> dict[str, Any]:
        if model_id not in self._records:
            raise ServiceError("MODEL_UNAVAILABLE", "内置模型不可移除或模型不存在", 409)
        del self._records[model_id]
        self._loaded.discard(model_id)
        self._adapters.pop(model_id, None)
        self._save()
        return {"removed": model_id}

    async def test(self, model_id: str) -> dict[str, Any]:
        record = self._records.get(model_id)
        if not record:
            raise ServiceError("INVALID_REQUEST", "内置离线模型无需连接测试", 409)
        checked = await self._adapter(record).test_connection()
        return {"model_id": model_id, **checked}

    async def capabilities(self, model_id: str) -> dict[str, Any]:
        record = self._records.get(model_id)
        if record:
            return await self._adapter(record).get_capabilities()
        for adapter in self.builtins.values():
            capability = await adapter.get_capabilities()
            if f"{capability['model_id']}:{capability['model_type']}" == model_id or capability["model_id"] == model_id:
                return capability
        raise ServiceError("MODEL_UNAVAILABLE", "模型不存在", 404)

    async def load(self, model_id: str) -> dict[str, Any]:
        record = self._records.get(model_id)
        if not record:
            if model_id in self.builtins or any(item.startswith(model_id) for item in self.builtins):
                return await self.get_model(model_id)
            raise ServiceError("MODEL_UNAVAILABLE", "模型不存在", 404)
        await self._adapter(record).test_connection()
        self._loaded.add(model_id)
        return await self._public_registered(record)

    async def unload(self, model_id: str) -> dict[str, Any]:
        if model_id not in self._records:
            raise ServiceError("INVALID_REQUEST", "内置模型不参与加载/卸载", 409)
        self._loaded.discard(model_id)
        return await self._public_registered(self._records[model_id])

    async def status(self, model_id: str) -> dict[str, Any]:
        model = await self.get_model(model_id)
        return {"model_id": model_id, "status": model["status"], "loaded": model.get("loaded", False)}

    async def _vram_capacity(self) -> float:
        if self._available_vram is None:
            self._available_vram = max(0.0, await asyncio.to_thread(self._vram_probe))
        return self._available_vram

    @staticmethod
    def _resolution(value: Any) -> tuple[int, int] | None:
        if not isinstance(value, str):
            return None
        match = re.fullmatch(r"\s*(\d+)\s*[x×]\s*(\d+)\s*", value.lower())
        return (int(match.group(1)), int(match.group(2))) if match else None

    @staticmethod
    def _positive_number(value: Any) -> float | None:
        if isinstance(value, bool):
            return None
        try:
            converted = float(value)
        except (TypeError, ValueError, OverflowError):
            return None
        return converted if converted > 0 else None

    @staticmethod
    def _routing_reason(model: dict[str, Any], requested_tier: str, max_cost_usd: float | None) -> str:
        deployment = "本地" if model.get("deployment_type") == "local" else "云端"
        cost = ModelRegistry._estimated_cost(model)
        budget = f"、单任务费用不超过 ${max_cost_usd:.2f}" if max_cost_usd is not None and cost is not None else ""
        return f"自动路由选择{deployment}模型「{model.get('name')}」：满足{requested_tier}档能力要求{budget}"

    @staticmethod
    def _estimated_cost(model: dict[str, Any]) -> float | None:
        value = model.get("estimated_cost_usd")
        if value is None or isinstance(value, bool):
            return None
        try:
            cost = float(value)
        except (TypeError, ValueError, OverflowError):
            return None
        return cost if cost >= 0 and cost <= 1000 else None

    async def route_model(
        self,
        task_type: str,
        quality_tier: str,
        max_cost_usd: float | None = None,
        requirements: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Resolve one ready model without silently falling back to a lower tier or local engine."""
        if task_type not in {"text", "image", "video"} or quality_tier not in _QUALITY_RANK:
            raise ServiceError("INVALID_REQUEST", "模型路由需要有效的任务类型与质量档位", 422)
        requirements = requirements or {}
        models = await self.list_models()
        expected_task = {"text": "chat_completions", "image": "text_to_image"}.get(task_type)
        needed_width = requirements.get("width")
        needed_height = requirements.get("height")
        needed_duration = requirements.get("duration")
        selected_task = requirements.get("generation_mode") if task_type == "video" else expected_task
        if task_type == "video" and not selected_task:
            selected_task = "image_to_video"

        capable: list[dict[str, Any]] = []
        for model in models:
            if model.get("model_type") != task_type or not model.get("enabled") or not model.get("loaded"):
                continue
            capabilities = model.get("capabilities") if isinstance(model.get("capabilities"), dict) else {}
            supported_tasks = capabilities.get("supported_tasks") if isinstance(capabilities.get("supported_tasks"), list) else []
            if selected_task not in supported_tasks:
                continue
            if requirements.get("negative_prompt_required") and capabilities.get("supports_negative_prompt") is not True:
                continue
            if requirements.get("seed_required") and capabilities.get("supports_seed") is not True:
                continue
            maximum = self._resolution(capabilities.get("max_resolution"))
            if task_type in {"image", "video"} and isinstance(needed_width, (int, float)) and isinstance(needed_height, (int, float)):
                if maximum is None or float(needed_width) > maximum[0] or float(needed_height) > maximum[1]:
                    continue
            supported_resolutions = capabilities.get("supported_resolutions")
            if (
                isinstance(supported_resolutions, list)
                and supported_resolutions
                and isinstance(needed_width, (int, float))
                and isinstance(needed_height, (int, float))
            ):
                allowed_resolutions = {
                    self._resolution(item)
                    for item in supported_resolutions
                    if isinstance(item, str)
                }
                allowed_resolutions.discard(None)
                if (float(needed_width), float(needed_height)) not in {
                    (float(size[0]), float(size[1]))
                    for size in allowed_resolutions
                    if size is not None
                }:
                    continue
            if task_type == "video":
                needed_fps = requirements.get("fps")
                supported_frame_rates = capabilities.get("supported_frame_rates")
                if (
                    isinstance(supported_frame_rates, list)
                    and supported_frame_rates
                    and isinstance(needed_fps, (int, float))
                    and not isinstance(needed_fps, bool)
                ):
                    allowed_fps = {
                        number
                        for item in supported_frame_rates
                        if (number := self._positive_number(item)) is not None
                    }
                    if float(needed_fps) not in allowed_fps:
                        continue
            max_duration = capabilities.get("max_duration")
            if task_type == "video" and isinstance(needed_duration, (int, float)):
                if not isinstance(max_duration, (int, float)) or float(needed_duration) > float(max_duration):
                    continue
            local_vram_requirement = float(model.get("min_vram_gb") or 0) if model.get("deployment_type") == "local" else 0.0
            if local_vram_requirement > 0 and local_vram_requirement > await self._vram_capacity():
                continue
            if _QUALITY_RANK.get(str(model.get("quality_tier") or "standard"), -1) < _QUALITY_RANK[quality_tier]:
                continue
            capable.append(model)
        if not capable:
            raise ServiceError(
                "MODEL_UNAVAILABLE",
                f"没有已启用并加载的模型满足 {task_type}/{quality_tier} 档要求，请检查模型能力、显存和加载状态",
                409,
            )
        affordable = [
            model
            for model in capable
            if max_cost_usd is None
            or ((cost := self._estimated_cost(model)) is not None and cost <= max_cost_usd)
        ]
        if not affordable:
            known_costs = [
                (cost, model)
                for model in capable
                if (cost := self._estimated_cost(model)) is not None
            ]
            required = min((cost for cost, _ in known_costs), default=None)
            unknown_models = [
                str(model.get("id"))
                for model in capable
                if self._estimated_cost(model) is None
            ]
            detail = "缺少费用估价或因估价超过上限而无法证明合规"
            if required is not None:
                detail = f"最低单任务估价为 ${required:.2f}"
            error_details: dict[str, Any] = {
                "required_cost_usd": required,
                "max_cost_usd": max_cost_usd,
            }
            if unknown_models:
                error_details["unregistered_cost_models"] = unknown_models
            raise ServiceError(
                "MODEL_BUDGET_EXCEEDED",
                f"满足{quality_tier}档的候选{detail}，不符合费用上限 ${max_cost_usd:.2f}",
                409,
                error_details,
            )
        selected = min(
            affordable,
            key=lambda item: (
                _QUALITY_RANK[str(item.get("quality_tier") or "standard")] - _QUALITY_RANK[quality_tier],
                0 if item.get("deployment_type") == "local" else 1,
                self._estimated_cost(item) if self._estimated_cost(item) is not None else float("inf"),
                float(item.get("expected_latency_seconds") or 0),
                str(item.get("id")),
            ),
        )
        routing = {
            "policy": "auto",
            "task_type": task_type,
            "requested_tier": quality_tier,
            "selected_model_id": selected.get("model_id") or selected.get("id"),
            "selected_model_record_id": selected.get("id"),
            "selected_quality_tier": selected.get("quality_tier"),
            "deployment_type": selected.get("deployment_type"),
            "estimated_cost_usd": self._estimated_cost(selected),
            "max_cost_usd": max_cost_usd,
            "reason": self._routing_reason(selected, quality_tier, max_cost_usd),
        }
        return {"model": selected, "routing": routing}

    async def routing_for_model(self, model_id: str, task_type: str, max_cost_usd: float | None = None) -> dict[str, Any]:
        record = self._records.get(model_id)
        model: dict[str, Any] | None = None
        if record is not None:
            if record.model_type != task_type:
                raise ServiceError("INVALID_REQUEST", f"所选模型不是 {task_type} 模型", 422)
            model = await self._public_registered(record)
        else:
            for candidate in await self.list_models():
                if candidate.get("model_type") == task_type and model_id in {candidate.get("id"), candidate.get("model_id")}:
                    model = candidate
                    break
        if model is None:
            raise ServiceError("MODEL_UNAVAILABLE", "所选模型不存在或未注册", 404)
        cost = self._estimated_cost(model)
        if max_cost_usd is not None and (cost is None or cost > max_cost_usd):
            message = (
                "所选模型未登记费用估价，无法确认其符合单任务费用上限"
                if cost is None
                else f"所选模型单任务估价 ${cost:.2f} 超过费用上限 ${max_cost_usd:.2f}"
            )
            raise ServiceError(
                "MODEL_BUDGET_EXCEEDED",
                message,
                409,
                {"required_cost_usd": cost, "max_cost_usd": max_cost_usd},
            )
        return {
            "policy": "explicit",
            "task_type": task_type,
            "requested_tier": None,
            "selected_model_id": model.get("model_id") or model.get("id"),
            "selected_model_record_id": model.get("id"),
            "selected_quality_tier": model.get("quality_tier", "draft"),
            "deployment_type": model.get("deployment_type", "local"),
            "estimated_cost_usd": cost,
            "max_cost_usd": max_cost_usd,
            "reason": "用户显式指定模型；费用上限通过后执行",
        }

    async def complete_text(self, model_id: str, messages: list[dict[str, str]]) -> str:
        """Invoke an explicitly selected registered text model without fallback."""
        record = self._records.get(model_id)
        if record is None or record.model_type != "text":
            raise ServiceError("MODEL_UNAVAILABLE", "所选文本模型不存在或尚未注册", 404)
        if not record.enabled:
            raise ServiceError("MODEL_UNAVAILABLE", "所选文本模型已停用", 409)
        if model_id not in self._loaded:
            raise ServiceError("MODEL_UNAVAILABLE", "所选文本模型尚未加载，请先在模型管理中加载", 409)
        result = await self._adapter(record).submit({"messages": messages, "temperature": 0.45})
        text = result.get("text")
        if not isinstance(text, str) or not text.strip():
            raise ServiceError("MODEL_UNAVAILABLE", "文本模型返回了空内容", 502)
        return text

    def _generation_adapter(self, model_id: str, expected_type: str) -> ModelAdapter:
        record = self._records.get(model_id)
        if record is not None:
            if record.model_type != expected_type:
                raise ServiceError("INVALID_REQUEST", f"所选模型不是{('图像' if expected_type == 'image' else '视频')}模型", 422)
            if not record.enabled:
                raise ServiceError("MODEL_UNAVAILABLE", "所选模型已停用", 409)
            if record.id not in self._loaded:
                raise ServiceError("MODEL_UNAVAILABLE", "所选模型尚未加载，请先在模型管理中加载", 409)
            return self._adapter(record)
        plain_id = model_id.split(":", 1)[0] if ":" in model_id else model_id
        for adapter in self.builtins.values():
            if adapter.model_type == expected_type and adapter.model_id == plain_id:
                return adapter
        raise ServiceError("MODEL_UNAVAILABLE", "所选生成模型不存在或未注册", 404)

    async def generate_image(self, request: GenerateImageRequest, progress: Any) -> dict[str, Any]:
        adapter, routing = await self._resolve_generation(request, "image")
        result = await run_adapter(adapter, request, progress)
        result["routing"] = routing
        return result

    async def generate_video(self, request: GenerateVideoRequest, progress: Any) -> dict[str, Any]:
        adapter, routing = await self._resolve_generation(request, "video")
        result = await run_adapter(adapter, request, progress)
        result["routing"] = routing
        return result

    async def _resolve_generation(self, request: GenerateImageRequest | GenerateVideoRequest, expected_type: str) -> tuple[ModelAdapter, dict[str, Any]]:
        if request.model_id:
            adapter = self._generation_adapter(request.model_id, expected_type)
            return adapter, await self.routing_for_model(request.model_id, expected_type, request.max_cost_usd)
        if request.quality_tier:
            raw_seed = request.parameters.get("seed") if isinstance(request.parameters, dict) else None
            seed_required = False
            if raw_seed is not None and not isinstance(raw_seed, bool):
                try:
                    seed_required = int(raw_seed) >= 0 and float(raw_seed).is_integer()
                except (TypeError, ValueError, OverflowError):
                    seed_required = False
            requirements: dict[str, Any] = {
                "width": request.width if expected_type == "video" else request.parameters.get("width"),
                "height": request.height if expected_type == "video" else request.parameters.get("height"),
                "negative_prompt_required": bool(request.negative_prompt.strip()),
                "seed_required": seed_required,
            }
            if expected_type == "video":
                requirements.update({
                    "duration": request.duration,
                    "generation_mode": request.generation_mode,
                    "fps": request.fps,
                })
            routed = await self.route_model(expected_type, request.quality_tier, request.max_cost_usd, requirements)
            record_id = str(routed["model"]["id"])
            return self._generation_adapter(record_id, expected_type), routed["routing"]
        adapter = self._generation_adapter("local-procedural-v1", expected_type)
        return adapter, {
            "policy": "default-local",
            "task_type": expected_type,
            "requested_tier": None,
            "selected_model_id": "local-procedural-v1",
            "selected_model_record_id": f"local-procedural-v1:{expected_type}",
            "selected_quality_tier": "draft",
            "deployment_type": "local",
            "estimated_cost_usd": 0.0,
            "max_cost_usd": request.max_cost_usd,
            "reason": "未指定模型或质量档位，沿用离线程序化适配器",
        }
