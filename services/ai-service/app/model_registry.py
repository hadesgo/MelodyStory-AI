from __future__ import annotations

import asyncio
import json
import os
import re
import socket
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from .adapters import ModelAdapter, run_adapter
from .comfy import ComfyUIAdapter, default_image_workflow, validate_workflow
from .errors import ServiceError
from .protocol import new_id, utc_now
from .schemas import GenerateImageRequest, GenerateVideoRequest, ModelRegisterRequest, ModelUpdateRequest


_ENV_NAME = re.compile(r"^[A-Z_][A-Z0-9_]*$")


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


class OpenAICompatibleTextAdapter(ModelAdapter):
    model_type = "text"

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
            with opener.open(request, timeout=20) as response:
                raw = response.read(8_000_001)
            if len(raw) > 8_000_000:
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
        except (urllib.error.URLError, ValueError) as exc:
            raise ServiceError("MODEL_UNAVAILABLE", "无法连接或解析模型服务响应", 503) from exc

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
        response = await asyncio.to_thread(self._request_sync, "POST", "/chat/completions", payload)
        try:
            content = response["choices"][0]["message"]["content"]
        except (KeyError, IndexError, TypeError) as exc:
            raise ServiceError("MODEL_UNAVAILABLE", "模型响应缺少 choices[0].message.content", 502) from exc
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


class ModelRegistry:
    def __init__(self, state_dir: Path, builtins: list[ModelAdapter], ffprobe: str = "ffprobe"):
        self.path = state_dir / "models.json"
        self.builtins = {f"{adapter.model_id}:{adapter.model_type}": adapter for adapter in builtins}
        self._records: dict[str, RegisteredModel] = {}
        self._loaded: set[str] = set(self.builtins)
        self._adapters: dict[str, ModelAdapter] = {}
        self.ffprobe = ffprobe
        self._load()

    def _load(self) -> None:
        if not self.path.exists():
            return
        try:
            for raw in json.loads(self.path.read_text("utf-8")):
                record = RegisteredModel(**raw)
                self._records[record.id] = record
        except (OSError, ValueError, TypeError):
            self._records = {}

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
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
        if payload.adapter_type == "comfyui":
            workflow = workflow if workflow is not None else default_image_workflow()
            validate_workflow(workflow, payload.model_type)
        stamp = utc_now()
        record = RegisteredModel(
            id=f"{'comfy' if payload.adapter_type == 'comfyui' else 'http-llm'}-{new_id()[:8]}", name=payload.name.strip(), provider=payload.provider.strip(),
            model_type=payload.model_type, model_version=payload.model_version.strip(), deployment_type=payload.deployment_type,
            endpoint=endpoint, model_name=payload.model_name.strip(), credential_env=credential_env,
            enabled=payload.enabled, created_at=stamp, updated_at=stamp,
            adapter_type=payload.adapter_type, workflow_json=workflow,
        )
        self._records[record.id] = record
        self._save()
        return await self._public_registered(record)

    async def update(self, model_id: str, payload: ModelUpdateRequest) -> dict[str, Any]:
        record = self._records.get(model_id)
        if not record:
            raise ServiceError("MODEL_UNAVAILABLE", "只有已注册的外部模型可以修改", 409)
        changes = payload.model_dump(exclude_unset=True)
        endpoint = changes.get("endpoint")
        endpoint = record.endpoint if endpoint is None else endpoint
        credential_env = changes.get("credential_env", record.credential_env) or None
        name = changes.get("name")
        name = record.name if name is None else name
        provider = changes.get("provider")
        provider = record.provider if provider is None else provider
        model_name = changes.get("model_name")
        model_name = record.model_name if model_name is None else model_name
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
            json.dumps(record.workflow_json, ensure_ascii=False, sort_keys=True) if record.workflow_json is not None else None,
        )
        for key, value in changes.items():
            if key not in {"endpoint", "credential_env"} and value is not None:
                setattr(record, key, value.strip() if isinstance(value, str) else value)
        record.endpoint, record.credential_env, record.updated_at = endpoint, credential_env, utc_now()
        if next_workflow is not None and record.workflow_json is None:
            record.workflow_json = next_workflow
        if not record.enabled or previous_connection != (
            record.endpoint,
            record.model_name,
            record.deployment_type,
            record.credential_env,
            record.adapter_type,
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
        adapter = self._generation_adapter(request.model_id, "image")
        return await run_adapter(adapter, request, progress)

    async def generate_video(self, request: GenerateVideoRequest, progress: Any) -> dict[str, Any]:
        adapter = self._generation_adapter(request.model_id, "video")
        return await run_adapter(adapter, request, progress)
