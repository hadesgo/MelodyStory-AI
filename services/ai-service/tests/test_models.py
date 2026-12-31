from __future__ import annotations

import asyncio
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.errors import ServiceError
from app.main import create_app
from app.model_registry import ModelScopeTextAdapter, OpenAICompatibleTextAdapter, RegisteredModel


HEADERS = {"X-Session-Token": "model-session"}


class OpenAICompatibleHandler(BaseHTTPRequestHandler):
    authorization: str | None = None

    def log_message(self, format, *args):  # noqa: A002
        return None

    def _json(self, status: int, payload: dict):
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.headers.get("Authorization") != self.authorization:
            self._json(401, {"error": "unauthorized"})
            return
        if self.path == "/v1/models":
            self._json(200, {"data": [{"id": "test-chat"}]})
            return
        self._json(404, {"error": "not found"})

    def do_POST(self):
        if self.headers.get("Authorization") != self.authorization:
            self._json(401, {"error": "unauthorized"})
            return
        length = int(self.headers.get("Content-Length", "0"))
        payload = json.loads(self.rfile.read(length))
        if self.path == "/v1/chat/completions" and payload.get("model") == "test-chat":
            self._json(200, {"choices": [{"message": {"content": "校准后的模型响应"}}]})
            return
        self._json(404, {"error": "not found"})


class ModelScopeHandler(BaseHTTPRequestHandler):
    authorization: str | None = None
    requests: list[dict] = []

    def log_message(self, format, *args):  # noqa: A002
        return None

    def _json(self, status: int, payload: dict):
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.headers.get("Authorization") != self.authorization:
            self._json(401, {"error": "unauthorized"})
            return
        if self.path == "/v1/models":
            self._json(200, {"data": [{"id": "Tencent-Hunyuan/Hy4.1-flash"}, {"id": "other-model"}]})
            return
        self._json(404, {"error": "not found"})

    def do_POST(self):
        if self.headers.get("Authorization") != self.authorization:
            self._json(401, {"error": "unauthorized"})
            return
        length = int(self.headers.get("Content-Length", "0"))
        payload = json.loads(self.rfile.read(length))
        self.__class__.requests.append(payload)
        if self.path != "/v1/chat/completions" or payload.get("stream") is not True:
            self._json(400, {"error": "stream required"})
            return

        if payload.get("model") == "json-fallback":
            self._json(200, {"choices": [{"message": {"content": "兼容的非流式回答"}}]})
            return

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.end_headers()

        def event(delta: dict, finish_reason: str | None = None):
            chunk = {"choices": [{"delta": delta, "finish_reason": finish_reason}]}
            self.wfile.write(("data: " + json.dumps(chunk, ensure_ascii=False) + "\r\n\r\n").encode("utf-8"))
            self.wfile.flush()

        self.wfile.write(b": keep-alive\r\n\r\n")
        event({"role": "assistant", "reasoning_content": "这段推理不能进入最终故事。", "content": None})
        if payload.get("model") == "only-reasoning":
            event({"reasoning_content": "继续推理"})
            event({}, "stop")
        else:
            event({"reasoning_content": None, "content": "{\"answer\":"})
            event({"content": "\"魔塔最终答案\"}"})
            event({"content": ""}, "stop")
        self.wfile.write(b"data: [DONE]\r\n\r\n")
        self.wfile.flush()


def test_register_test_load_invoke_and_remove_openai_compatible_model(tmp_path, monkeypatch):
    secret = "test-only-secret-value"
    monkeypatch.setenv("MELODYSTORY_TEST_MODEL_KEY", secret)
    OpenAICompatibleHandler.authorization = f"Bearer {secret}"
    server = ThreadingHTTPServer(("127.0.0.1", 0), OpenAICompatibleHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        app = create_app(Settings("model-session", tmp_path / "state", "ffmpeg", "ffprobe", 1))
        with TestClient(app) as client:
            registered = client.post(
                "/api/v1/models/register",
                headers=HEADERS,
                json={
                    "name": "本地测试文本模型",
                    "provider": "测试供应商",
                    "model_type": "text",
                    "deployment_type": "local",
                    "endpoint": f"http://127.0.0.1:{server.server_port}/v1",
                    "model_name": "test-chat",
                    "credential_env": "MELODYSTORY_TEST_MODEL_KEY",
                },
            )
            assert registered.status_code == 200
            model = registered.json()["data"]
            assert secret not in registered.text
            assert model["credential_configured"] is True
            model_id = model["id"]

            tested = client.post(f"/api/v1/models/{model_id}/test", headers=HEADERS)
            assert tested.status_code == 200
            assert tested.json()["data"]["connected"] is True
            assert client.get(f"/api/v1/models/{model_id}/capabilities", headers=HEADERS).json()["data"]["supported_tasks"] == ["chat_completions"]
            loaded = client.post(f"/api/v1/models/{model_id}/load", headers=HEADERS)
            assert loaded.json()["data"]["loaded"] is True

            record = app.state.model_registry._records[model_id]
            result = asyncio.run(app.state.model_registry._adapter(record).submit({"prompt": "你好"}))
            assert result["text"] == "校准后的模型响应"
            persisted = (tmp_path / "state" / "models.json").read_text("utf-8")
            assert secret not in persisted

            updated = client.patch(f"/api/v1/models/{model_id}", headers=HEADERS, json={"name": "已更新模型", "enabled": False})
            assert updated.json()["data"]["name"] == "已更新模型"
            assert updated.json()["data"]["enabled"] is False
            assert updated.json()["data"]["loaded"] is False
            unchanged = client.patch(f"/api/v1/models/{model_id}", headers=HEADERS, json={"name": None, "endpoint": None})
            assert unchanged.status_code == 200
            assert unchanged.json()["data"]["name"] == "已更新模型"
            assert unchanged.json()["data"]["endpoint"] == f"http://127.0.0.1:{server.server_port}/v1"
            assert client.delete(f"/api/v1/models/{model_id}", headers=HEADERS).json()["success"] is True
            assert client.get(f"/api/v1/models/{model_id}", headers=HEADERS).status_code == 404

            rejected = client.post(
                "/api/v1/models/register",
                headers=HEADERS,
                json={"name": "bad", "provider": "x", "endpoint": "http://user:password@127.0.0.1:1/v1", "model_name": "x"},
            )
            assert rejected.status_code == 422
            assert rejected.json()["error"]["code"] == "INVALID_REQUEST"
            queried = client.post(
                "/api/v1/models/register",
                headers=HEADERS,
                json={"name": "bad-query", "provider": "x", "endpoint": "http://127.0.0.1:1/v1?target=other", "model_name": "x"},
            )
            assert queried.status_code == 422
            assert queried.json()["error"]["code"] == "INVALID_REQUEST"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_modelscope_adapter_streams_reasoning_and_returns_only_final_answer(tmp_path, monkeypatch):
    secret = "test-only-modelscope-token"
    monkeypatch.setenv("MELODYSTORY_TEST_MODELSCOPE_KEY", secret)
    ModelScopeHandler.authorization = f"Bearer {secret}"
    ModelScopeHandler.requests = []
    server = ThreadingHTTPServer(("127.0.0.1", 0), ModelScopeHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        app = create_app(Settings("model-session", tmp_path / "state", "ffmpeg", "ffprobe", 1))
        with TestClient(app) as client:
            registered = client.post(
                "/api/v1/models/register",
                headers=HEADERS,
                json={
                    "name": "魔塔推理模型",
                    "provider": "ModelScope 魔塔",
                    "model_type": "text",
                    "adapter_type": "modelscope",
                    "deployment_type": "local",
                    "endpoint": f"http://127.0.0.1:{server.server_port}/v1",
                    "model_name": "Tencent-Hunyuan/Hy4.1-flash",
                    "credential_env": "MELODYSTORY_TEST_MODELSCOPE_KEY",
                },
            )
            assert registered.status_code == 200, registered.text
            model = registered.json()["data"]
            model_id = model["id"]
            assert model_id.startswith("modelscope-")
            assert model["adapter_type"] == "modelscope"
            assert secret not in registered.text
            capability = client.get(f"/api/v1/models/{model_id}/capabilities", headers=HEADERS).json()["data"]
            assert capability["supported_inputs"] == ["text"]
            assert capability["transport"] == "openai_compatible_sse"
            assert "魔塔 API-Inference" in capability["description"]

            loaded = client.post(f"/api/v1/models/{model_id}/load", headers=HEADERS)
            assert loaded.status_code == 200, loaded.text
            assert loaded.json()["data"]["loaded"] is True

            text = asyncio.run(app.state.model_registry.complete_text(model_id, [{"role": "user", "content": "生成故事"}]))
            assert text == '{"answer":"魔塔最终答案"}'
            sent = ModelScopeHandler.requests[-1]
            assert sent["model"] == "Tencent-Hunyuan/Hy4.1-flash"
            assert sent["stream"] is True
            assert sent["messages"] == [{"role": "user", "content": "生成故事"}]

            persisted = (tmp_path / "state" / "models.json").read_text("utf-8")
            assert secret not in persisted
            assert '"adapter_type": "modelscope"' in persisted

            invalid = client.post(
                "/api/v1/models/register", headers=HEADERS,
                json={
                    "name": "缺少视频模式", "provider": "ModelScope 魔塔", "model_type": "video",
                    "adapter_type": "modelscope", "endpoint": "https://api-inference.modelscope.cn", "model_name": "x",
                },
            )
            assert invalid.status_code == 422
            assert invalid.json()["error"]["code"] == "INVALID_SCHEMA"

        def record(model_name: str) -> RegisteredModel:
            return RegisteredModel(
                id=f"modelscope-{model_name}", name=model_name, provider="ModelScope 魔塔", model_type="text",
                model_version="", deployment_type="local", endpoint=f"http://127.0.0.1:{server.server_port}/v1",
                model_name=model_name, credential_env="MELODYSTORY_TEST_MODELSCOPE_KEY", enabled=True,
                created_at="2026-01-01T00:00:00Z", updated_at="2026-01-01T00:00:00Z", adapter_type="modelscope",
            )

        fallback = asyncio.run(ModelScopeTextAdapter(record("json-fallback")).submit({"prompt": "兼容测试"}))
        assert fallback["text"] == "兼容的非流式回答"

        with pytest.raises(ServiceError) as error:
            asyncio.run(ModelScopeTextAdapter(record("only-reasoning")).submit({"prompt": "只返回推理"}))
        assert error.value.code == "MODEL_UNAVAILABLE"
        assert "最终回答" in error.value.message
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_model_adapter_rejects_redirects_without_forwarding_credentials():
    seen: list[str | None] = []

    class Target(BaseHTTPRequestHandler):
        def log_message(self, format, *args):  # noqa: A002
            return None

        def do_GET(self):
            seen.append(self.headers.get("Authorization"))
            self.send_response(200)
            self.send_header("Content-Length", "2")
            self.end_headers()
            self.wfile.write(b"{}")

    target = ThreadingHTTPServer(("127.0.0.1", 0), Target)
    target_url = f"http://127.0.0.1:{target.server_port}/capture"

    class Redirect(BaseHTTPRequestHandler):
        def log_message(self, format, *args):  # noqa: A002
            return None

        def do_GET(self):
            self.send_response(302)
            self.send_header("Location", target_url)
            self.end_headers()

    redirect = ThreadingHTTPServer(("127.0.0.1", 0), Redirect)
    for server in (target, redirect):
        threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        record = RegisteredModel(
            id="redirect-model", name="redirect", provider="test", model_type="text", model_version="1",
            deployment_type="local", endpoint=f"http://127.0.0.1:{redirect.server_port}/v1", model_name="test-chat",
            credential_env="AUDIT_MODEL_KEY", enabled=True, created_at="2026-01-01T00:00:00Z", updated_at="2026-01-01T00:00:00Z",
        )
        with pytest.raises(ServiceError) as error:
            asyncio.run(OpenAICompatibleTextAdapter(record).test_connection())
        assert error.value.code == "MODEL_UNAVAILABLE"
        assert seen == []
    finally:
        for server in (target, redirect):
            server.shutdown()
            server.server_close()


def _story_plan(title: str) -> dict:
    return {
        "title": title,
        "theme": "告别让人物重新理解记忆与当下的关系。",
        "logline": "林夏在旧站台听见回声，并主动完成迟到多年的告别。",
        "synopsis": "一场雨把林夏带回旧站台。她循着光与列车的声音，发现真正需要告别的不是某个人，而是自己对过去的误解。",
        "characters": [{"name": "林夏", "role": "主角", "description": "习惯保存旧物的记录者。", "appearance": ["微卷黑发"], "personality": ["克制"], "costume": ["深蓝风衣"], "arc": "从回避告别到主动解释记忆。"}],
        "events": [{"title": "雨夜回声", "description": "林夏在站台重新听见告别，并选择把未寄出的信读出来。", "emotion": "克制而明亮"}],
        "conflicts": ["保存记忆与继续前行之间的拉扯"],
        "turning_points": ["雨声让她发现告别一直被自己误读"],
        "climax_index": 0,
        "climax_title": "把信读给当下",
        "climax_description": "林夏不再等待过去回应，而是在灯光下说出自己的选择。",
        "ending_title": "带着回声出发",
        "ending_description": "她没有抹去遗憾，而是带着新的理解走出站台。",
    }


class StoryModelHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):  # noqa: A002
        return None

    def _json(self, status: int, payload: dict):
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path == "/v1/models":
            self._json(200, {"data": [{"id": "test-chat"}]})
            return
        self._json(404, {"error": "not found"})

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        payload = json.loads(self.rfile.read(length))
        prompt = "\n".join(message.get("content", "") for message in payload.get("messages", []))
        title = "模型局部重写后的标题" if "局部重写" in prompt else "模型创作的雨夜回声"
        content = json.dumps(_story_plan(title), ensure_ascii=False)
        self._json(200, {"choices": [{"message": {"content": content}}]})


def _wait(client: TestClient, task_id: str) -> dict:
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        task = client.get(f"/api/v1/tasks/{task_id}", headers=HEADERS).json()["data"]
        if task["status"] in {"completed", "failed", "cancelled"}:
            return task
        time.sleep(0.03)
    raise AssertionError("creative task did not finish")


def test_registered_text_model_generates_and_rewrites_only_the_selected_story_section(tmp_path):
    server = ThreadingHTTPServer(("127.0.0.1", 0), StoryModelHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        app = create_app(Settings("model-session", tmp_path / "state", "ffmpeg", "ffprobe", 1))
        analysis = {
            "id": "analysis-model", "audio_asset_id": "audio-model", "duration": 12, "bpm": 120, "confidence": 0.8,
            "beats": [],
            "sections": [{"id": "section-1", "section_type": "full", "label": "全曲", "start_time": 0, "end_time": 12, "confidence": 0.8, "order_index": 0, "energy": 0.7}],
            "lyrics": [{"id": "line-1", "line_index": 0, "text": "雨落在旧站台，光在黎明出现", "start_time": 0, "end_time": 5, "section_id": "section-1", "emotion": "眷恋"}],
            "emotion_curve": [],
            "lyric_understanding": {"core_theme": "告别与释怀", "narrative_perspective": "第一人称", "main_characters": ["叙述者"], "relationships": ["叙述者回望过去"], "time_and_space": ["雨夜站台"], "emotional_shift": "忧伤转向释然", "key_imagery": ["雨"], "metaphors": ["雨代表被释放的情绪"], "story_conflict": "保存记忆还是继续前行", "ending_tendency": "带着理解出发", "confidence": 0.8, "source": "local-lexical-v1"},
            "metadata": {},
        }
        with TestClient(app) as client:
            registered = client.post(
                "/api/v1/models/register", headers=HEADERS,
                json={"name": "故事测试模型", "provider": "本地测试", "model_type": "text", "deployment_type": "local", "endpoint": f"http://127.0.0.1:{server.server_port}/v1", "model_name": "test-chat", "estimated_cost_usd": 0},
            ).json()["data"]
            model_id = registered["id"]
            loaded = client.post(f"/api/v1/models/{model_id}/load", headers=HEADERS).json()["data"]
            assert loaded["loaded"] is True
            started = client.post(
                "/api/v1/projects/project-model/stories/generate", headers=HEADERS,
                json={"analysis": analysis, "narrative_mode": "narrative_adaptation", "model_id": model_id},
            ).json()
            assert started["success"], started
            generated_task = _wait(client, started["data"]["task_id"])
            assert generated_task["status"] == "completed", generated_task
            story = generated_task["result"]
            assert story["title"] == "模型创作的雨夜回声"
            assert story["generation_meta"] == {"engine": "registered-text", "model_id": model_id, "prompt_version": "story-v0.2", "output_contract": "StoryPlan/v1"}
            assert story["events"][0]["start_time"] == 0 and story["events"][0]["end_time"] == 12
            assert story["music_mapping"][0]["story_event_id"] == story["events"][0]["id"]

            original_event = story["events"][0]
            rewrite = client.post(
                "/api/v1/projects/project-model/stories/rewrite", headers=HEADERS,
                json={"story": story, "analysis": analysis, "section": "title", "instruction": "更克制", "model_id": model_id},
            ).json()
            rewrite_task = _wait(client, rewrite["data"]["task_id"])
            assert rewrite_task["status"] == "completed", rewrite_task
            rewritten = rewrite_task["result"]
            assert rewritten["id"] == story["id"] and rewritten["title"] == "模型局部重写后的标题"
            assert rewritten["events"] == story["events"] and rewritten["synopsis"] == story["synopsis"]
            assert rewritten["generation_meta"]["section"] == "title"

            missing = client.post(
                "/api/v1/projects/project-model/stories/generate", headers=HEADERS,
                json={"analysis": analysis, "model_id": "missing-model"},
            ).json()
            failed = _wait(client, missing["data"]["task_id"])
            assert failed["status"] == "failed" and failed["error"]["code"] == "MODEL_UNAVAILABLE"

            auto_started = client.post(
                "/api/v1/projects/project-model/stories/generate", headers=HEADERS,
                json={"analysis": analysis, "quality_tier": "standard", "max_cost_usd": 0.25},
            ).json()
            assert auto_started["success"], auto_started
            auto_task = _wait(client, auto_started["data"]["task_id"])
            assert auto_task["status"] == "completed", auto_task
            auto_routing = auto_task["result"]["generation_meta"]["routing"]
            assert auto_routing["policy"] == "auto"
            assert auto_routing["selected_model_record_id"] == model_id
            assert auto_routing["requested_tier"] == "standard"
            assert auto_routing["max_cost_usd"] == 0.25

            client.post(f"/api/v1/models/{model_id}/unload", headers=HEADERS)
            unloaded = client.post(
                "/api/v1/projects/project-model/stories/generate", headers=HEADERS,
                json={"analysis": analysis, "model_id": model_id},
            ).json()
            unloaded_task = _wait(client, unloaded["data"]["task_id"])
            assert unloaded_task["status"] == "failed"
            assert unloaded_task["error"]["code"] == "MODEL_UNAVAILABLE"

            unsupported_instruction = client.post(
                "/api/v1/projects/project-model/stories/rewrite", headers=HEADERS,
                json={"story": rewritten, "analysis": analysis, "section": "synopsis", "instruction": "减少解释", "model_id": None},
            ).json()
            local_failure = _wait(client, unsupported_instruction["data"]["task_id"])
            assert local_failure["status"] == "failed"
            assert local_failure["error"]["code"] == "INVALID_REQUEST"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)
