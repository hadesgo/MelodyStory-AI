from __future__ import annotations

import asyncio
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app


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
            assert client.delete(f"/api/v1/models/{model_id}", headers=HEADERS).json()["success"] is True
            assert client.get(f"/api/v1/models/{model_id}", headers=HEADERS).status_code == 404

            rejected = client.post(
                "/api/v1/models/register",
                headers=HEADERS,
                json={"name": "bad", "provider": "x", "endpoint": "http://user:password@127.0.0.1:1/v1", "model_name": "x"},
            )
            assert rejected.status_code == 422
            assert rejected.json()["error"]["code"] == "INVALID_REQUEST"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)
