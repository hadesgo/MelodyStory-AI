from __future__ import annotations

import base64
import json
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO

from fastapi.testclient import TestClient
from PIL import Image

from app.config import Settings
from app.main import create_app


HEADERS = {"X-Session-Token": "nunchux-session"}
ENV_NAME = "MELODYSTORY_TEST_NUNCHUX_KEY"


def _png() -> bytes:
    output = BytesIO()
    Image.new("RGB", (32, 18), (24, 96, 160)).save(output, "PNG")
    return output.getvalue()


def _video(path) -> bytes:
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=0x245078:s=64x48:d=1",
            "-r", "24", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(path),
        ],
        check=True,
    )
    return path.read_bytes()


class NunchuxHandler(BaseHTTPRequestHandler):
    mode = "success"
    expected_key = "nunchux-test-secret"
    image_bytes = b""
    video_bytes = b""
    submissions: list[tuple[str, dict, dict]] = []
    download_headers: list[dict[str, str]] = []
    credits_calls = 0

    def log_message(self, format, *args):  # noqa: A002
        return None

    @classmethod
    def reset(cls, mode: str = "success") -> None:
        cls.mode = mode
        cls.submissions = []
        cls.download_headers = []
        cls.credits_calls = 0

    def _json(self, status: int, payload: dict) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("X-Correlation-Id", "nunchux-request-test")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _authorized(self) -> bool:
        if self.headers.get("X-API-Key") != self.expected_key:
            self._json(401, {"error": {"code": "invalid_api_key", "message": "Invalid API key", "request_id": "auth-test"}})
            return False
        return True

    def do_GET(self):
        if self.path.startswith("/files/"):
            self.__class__.download_headers.append({key.lower(): value for key, value in self.headers.items()})
            raw = self.video_bytes if self.path.endswith(".mp4") else self.image_bytes
            self.send_response(200)
            self.send_header("Content-Type", "video/mp4" if self.path.endswith(".mp4") else "image/png")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        if self.path == "/v1/credits":
            if not self._authorized():
                return
            self.__class__.credits_calls += 1
            self._json(
                200,
                {
                    "credits_remaining": 96.5,
                    "plan_level": "pro",
                    "rpm_limit": 200,
                    "concurrent_limit": 10,
                },
            )
            return
        self._json(404, {"detail": "not found"})

    def do_POST(self):
        if not self._authorized():
            return
        payload = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))))
        headers = {key.lower(): value for key, value in self.headers.items()}
        self.__class__.submissions.append((self.path, payload, headers))
        if self.__class__.mode == "failure":
            self._json(400, {"detail": "unsupported test parameter", "request_id": "bad-request-test"})
            return
        if self.__class__.mode == "slow":
            time.sleep(0.65)
        if self.path == "/v1/images/generations":
            self._json(
                200,
                {
                    "created": 1799999999,
                    "model": payload["model"],
                    "tier": payload.get("tier", "radical_speed"),
                    "data": [{"url": f"http://127.0.0.1:{self.server.server_port}/files/image.png"}],
                },
            )
            return
        if self.path in {"/v1/video/generations", "/v1/video/animations"}:
            self._json(
                200,
                {
                    "created": 1799999999,
                    "model": payload["model"],
                    "tier": "radical_speed",
                    "seed": payload.get("seed"),
                    "data": [{
                        "url": f"http://127.0.0.1:{self.server.server_port}/files/video.mp4",
                        "width": 64,
                        "height": 48,
                        "duration": 1,
                        "frames": 24,
                        "frame_rate": 24,
                    }],
                },
            )
            return
        self._json(404, {"detail": "not found"})


def _wait(client: TestClient, task_id: str, *, terminal: set[str] | None = None) -> dict:
    deadline = time.monotonic() + 12
    terminal = terminal or {"completed", "failed", "cancelled"}
    while time.monotonic() < deadline:
        task = client.get(f"/api/v1/tasks/{task_id}", headers=HEADERS).json()["data"]
        if task["status"] in terminal:
            return task
        time.sleep(0.04)
    raise AssertionError(f"task {task_id} did not reach {terminal}")


def _register(client: TestClient, port: int, *, model_type: str, model_name: str, generation_mode: str | None = None) -> dict:
    payload = {
        "name": f"Nunchux {model_type} 测试模型",
        "provider": "Nunchux AI",
        "model_type": model_type,
        "adapter_type": "nunchux",
        "deployment_type": "cloud",
        "endpoint": f"http://127.0.0.1:{port}/v1",
        "model_name": model_name,
        "credential_env": ENV_NAME,
    }
    if generation_mode is not None:
        payload["generation_mode"] = generation_mode
    response = client.post("/api/v1/models/register", headers=HEADERS, json=payload)
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _server(monkeypatch, tmp_path, *, video_bytes: bytes = b""):
    monkeypatch.setenv(ENV_NAME, NunchuxHandler.expected_key)
    NunchuxHandler.reset()
    NunchuxHandler.image_bytes = _png()
    NunchuxHandler.video_bytes = video_bytes
    server = ThreadingHTTPServer(("127.0.0.1", 0), NunchuxHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread


def test_nunchux_connection_and_synchronous_image_generation(tmp_path, monkeypatch):
    server, thread = _server(monkeypatch, tmp_path)
    project = tmp_path / "project"
    project.mkdir()
    try:
        app = create_app(Settings("nunchux-session", tmp_path / "state", "ffmpeg", "ffprobe", 1))
        with TestClient(app) as client:
            invalid_text = client.post(
                "/api/v1/models/register",
                headers=HEADERS,
                json={
                    "name": "错误类型", "provider": "Nunchux AI", "model_type": "text", "adapter_type": "nunchux",
                    "endpoint": f"http://127.0.0.1:{server.server_port}", "model_name": "nunchux-qwen-image-2.1", "credential_env": ENV_NAME,
                },
            )
            assert invalid_text.status_code == 422 and invalid_text.json()["error"]["code"] == "INVALID_SCHEMA"
            unknown = client.post(
                "/api/v1/models/register",
                headers=HEADERS,
                json={
                    "name": "未知模型", "provider": "Nunchux AI", "model_type": "image", "adapter_type": "nunchux",
                    "endpoint": f"http://127.0.0.1:{server.server_port}", "model_name": "partner-not-supported", "credential_env": ENV_NAME,
                },
            )
            assert unknown.status_code == 422 and unknown.json()["error"]["code"] == "INVALID_REQUEST"

            model = _register(client, server.server_port, model_type="image", model_name="nunchux-qwen-image-2.1")
            assert model["id"].startswith("nunchux-") and model["generation_mode"] is None
            assert model["capabilities"] == {
                **model["capabilities"],
                "supported_tasks": ["text_to_image"],
                "supports_negative_prompt": True,
                "supports_seed": True,
                "transport": "nunchux_optimized_sync",
                "max_resolution": "2752x2752",
            }
            tested = client.post(f"/api/v1/models/{model['id']}/test", headers=HEADERS)
            assert tested.status_code == 200, tested.text
            assert tested.json()["data"] | {"model_id": model["id"]} == {
                "model_id": model["id"],
                "connected": True,
                "visible_models": 0,
                "account": {"plan_level": "pro", "credits_remaining": 96.5, "rpm_limit": 200, "concurrent_limit": 10},
            }
            assert NunchuxHandler.credits_calls == 1
            assert client.post(f"/api/v1/models/{model['id']}/load", headers=HEADERS).json()["data"]["loaded"] is True
            assert NunchuxHandler.credits_calls == 2

            started = client.post(
                "/api/v1/shots/shot-1/images/generate",
                headers=HEADERS,
                json={
                    "project_id": "project-1", "project_dir": str(project), "shot_id": "shot-1", "shot_code": "S001",
                    "prompt": "雨夜站台，琥珀色逆光", "negative_prompt": "水印, 文字",
                    "parameters": {
                        "width": 1024, "height": 1024, "seed": 314, "tier": "radical_value", "steps": 30,
                        "true_cfg_scale": 4.0, "prompt_expansion": "standard",
                    },
                    "model_id": model["id"],
                },
            ).json()
            assert started["success"], started
            task = _wait(client, started["data"]["task_id"])
            assert task["status"] == "completed", task["error"]
            result = task["result"]
            assert result["provider"] == "Nunchux AI" and result["model_id"] == model["id"]
            assert result["provider_model"] == "nunchux-qwen-image-2.1" and result["provider_tier"] == "radical_value"
            assert result["transport"] == "nunchux_optimized_sync" and result["provider_request_id"] == "nunchux-request-test"
            assert result["width"] == 32 and result["height"] == 18 and result["mime_type"] == "image/png"
            assert (project / result["relative_path"]).is_file()
            path, payload, headers = NunchuxHandler.submissions[-1]
            assert path == "/v1/images/generations"
            assert headers["x-api-key"] == NunchuxHandler.expected_key and "authorization" not in headers
            assert payload == {
                "model": "nunchux-qwen-image-2.1",
                "prompt": "雨夜站台，琥珀色逆光",
                "width": 1024,
                "height": 1024,
                "tier": "radical_value",
                "seed": 314,
                "response_format": "url",
                "negative_prompt": "水印, 文字",
                "steps": 30,
                "true_cfg_scale": 4.0,
                "prompt_expansion": "standard",
            }
            downloaded = NunchuxHandler.download_headers[-1]
            assert "authorization" not in downloaded and "x-api-key" not in downloaded
            persisted = (tmp_path / "state" / "models.json").read_text("utf-8")
            assert NunchuxHandler.expected_key not in persisted and '"adapter_type": "nunchux"' in persisted
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_nunchux_rejects_undeclared_negative_prompt_and_cleans_invalid_outputs(tmp_path, monkeypatch):
    server, thread = _server(monkeypatch, tmp_path)
    project = tmp_path / "project"
    project.mkdir()
    try:
        app = create_app(Settings("nunchux-session", tmp_path / "state", "ffmpeg", "ffprobe", 1))
        with TestClient(app) as client:
            model = _register(client, server.server_port, model_type="image", model_name="nunchux-flux.2-klein-4b")
            assert model["capabilities"]["supports_negative_prompt"] is False
            client.post(f"/api/v1/models/{model['id']}/load", headers=HEADERS)
            base = {
                "project_id": "project-1", "project_dir": str(project), "shot_id": "shot-1", "shot_code": "S001",
                "prompt": "测试", "parameters": {"width": 1024, "height": 1024, "seed": 5}, "model_id": model["id"],
            }
            rejected_start = client.post(
                "/api/v1/shots/shot-1/images/generate", headers=HEADERS, json={**base, "negative_prompt": "watermark"}
            ).json()["data"]["task_id"]
            rejected = _wait(client, rejected_start)
            assert rejected["status"] == "failed" and rejected["error"]["code"] == "INVALID_REQUEST"
            assert not NunchuxHandler.submissions

            NunchuxHandler.image_bytes = b"not a decodable image"
            corrupt_id = client.post("/api/v1/shots/shot-1/images/generate", headers=HEADERS, json={**base, "prompt": "损坏文件"}).json()["data"]["task_id"]
            corrupt = _wait(client, corrupt_id)
            assert corrupt["status"] == "failed" and corrupt["error"]["code"] == "MODEL_UNAVAILABLE"
            assert not list(project.rglob("*.png")) and not list(project.rglob("*.part")) and not list(project.rglob("*.jpg"))

            NunchuxHandler.mode = "failure"
            failed_id = client.post("/api/v1/shots/shot-1/images/generate", headers=HEADERS, json={**base, "prompt": "上游失败"}).json()["data"]["task_id"]
            failed = _wait(client, failed_id)
            assert failed["status"] == "failed" and failed["error"]["code"] == "MODEL_UNAVAILABLE"
            assert "unsupported test parameter" in failed["error"]["message"]
            assert failed["error"]["details"]["provider_status"] == 400
            assert failed["error"]["details"]["provider_request_id"] == "nunchux-request-test"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_nunchux_ltx_text_and_local_keyframe_video_generation(tmp_path, monkeypatch):
    fixture = _video(tmp_path / "fixture.mp4")
    server, thread = _server(monkeypatch, tmp_path, video_bytes=fixture)
    project = tmp_path / "project"
    project.mkdir()
    source = project / "keyframe.png"
    source.write_bytes(_png())
    try:
        app = create_app(Settings("nunchux-session", tmp_path / "state", "ffmpeg", "ffprobe", 1))
        with TestClient(app) as client:
            text_model = _register(client, server.server_port, model_type="video", model_name="nunchux-ltx-2.5-video", generation_mode="text_to_video")
            image_model = _register(client, server.server_port, model_type="video", model_name="nunchux-ltx-2.5-video", generation_mode="image_to_video")
            assert text_model["capabilities"]["supported_tasks"] == ["text_to_video"]
            assert image_model["capabilities"]["supported_tasks"] == ["image_to_video"]
            assert image_model["capabilities"]["supports_reference_images"] is True
            assert image_model["capabilities"]["max_duration"] == 15
            for model in (text_model, image_model):
                assert client.post(f"/api/v1/models/{model['id']}/load", headers=HEADERS).json()["data"]["loaded"] is True

            unsupported = client.post(
                "/api/v1/models/register", headers=HEADERS,
                json={
                    "name": "不支持的公网素材模型", "provider": "Nunchux AI", "model_type": "video", "adapter_type": "nunchux",
                    "generation_mode": "image_to_video", "endpoint": f"http://127.0.0.1:{server.server_port}",
                    "model_name": "nunchux-cosmos-3-super-i2v", "credential_env": ENV_NAME,
                },
            )
            assert unsupported.status_code == 422 and unsupported.json()["error"]["code"] == "INVALID_REQUEST"

            base = {
                "project_id": "project-1", "project_dir": str(project), "shot_id": "shot-1", "shot_code": "S001",
                "prompt": "镜头缓慢推进", "duration": 6.0, "fps": 24, "width": 1280, "height": 720,
                "parameters": {"seed": 9, "audio": True}, "model_id": text_model["id"], "generation_mode": "text_to_video",
            }
            text_start = client.post("/api/v1/shots/shot-1/videos/generate", headers=HEADERS, json=base).json()
            assert text_start["success"], text_start
            text_task = _wait(client, text_start["data"]["task_id"])
            assert text_task["status"] == "completed", text_task
            text_result = text_task["result"]
            assert text_result["provider"] == "Nunchux AI" and text_result["generation_mode"] == "text_to_video"
            assert text_result["width"] == 64 and text_result["height"] == 48 and text_result["fps"] == 24
            assert text_result["video_codec"] == "h264" and text_result["mime_type"] == "video/mp4"
            assert 0.8 < text_result["duration"] < 1.2 and (project / text_result["relative_path"]).is_file()
            path, payload, headers = NunchuxHandler.submissions[-1]
            assert path == "/v1/video/generations" and headers["x-api-key"] == NunchuxHandler.expected_key
            assert payload == {
                "model": "nunchux-ltx-2.5-video", "prompt": "镜头缓慢推进", "width": 1280, "height": 720,
                "duration": 6.0, "seed": 9, "response_format": "url", "extra": {"audio": True},
            }
            assert NunchuxHandler.download_headers[-1].get("x-api-key") is None

            image_payload = {
                **base, "model_id": image_model["id"], "generation_mode": "image_to_video", "source_image": "keyframe.png",
                "parameters": {"seed": 11, "audio": False},
            }
            image_start = client.post("/api/v1/shots/shot-1/videos/generate", headers=HEADERS, json=image_payload).json()
            image_task = _wait(client, image_start["data"]["task_id"])
            assert image_task["status"] == "completed", image_task
            assert image_task["result"]["generation_mode"] == "image_to_video"
            path, payload, _ = NunchuxHandler.submissions[-1]
            assert path == "/v1/video/animations"
            data_url = payload["messages"][0]["content"][0]["image_url"]["url"]
            assert data_url.startswith("data:image/png;base64,") and base64.b64decode(data_url.split(",", 1)[1]) == _png()
            assert str(project) not in json.dumps(payload)

            mismatch_id = client.post(
                "/api/v1/shots/shot-1/videos/generate", headers=HEADERS, json={**base, "generation_mode": "image_to_video"}
            ).json()["data"]["task_id"]
            mismatch = _wait(client, mismatch_id)
            assert mismatch["status"] == "failed" and mismatch["error"]["code"] == "INVALID_REQUEST"
            wrong_fps_id = client.post("/api/v1/shots/shot-1/videos/generate", headers=HEADERS, json={**base, "fps": 25}).json()["data"]["task_id"]
            wrong_fps = _wait(client, wrong_fps_id)
            assert wrong_fps["status"] == "failed" and "24 FPS" in wrong_fps["error"]["message"]
            wrong_size_id = client.post("/api/v1/shots/shot-1/videos/generate", headers=HEADERS, json={**base, "width": 960, "height": 540}).json()["data"]["task_id"]
            wrong_size = _wait(client, wrong_size_id)
            assert wrong_size["status"] == "failed" and "1280×720" in wrong_size["error"]["message"]
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_nunchux_synchronous_cancel_is_not_reported_as_confirmed(tmp_path, monkeypatch):
    server, thread = _server(monkeypatch, tmp_path)
    NunchuxHandler.mode = "slow"
    project = tmp_path / "project"
    project.mkdir()
    try:
        app = create_app(Settings("nunchux-session", tmp_path / "state", "ffmpeg", "ffprobe", 1))
        with TestClient(app) as client:
            model = _register(client, server.server_port, model_type="image", model_name="nunchux-flux.2-klein-4b")
            client.post(f"/api/v1/models/{model['id']}/load", headers=HEADERS)
            started = client.post(
                "/api/v1/shots/shot-1/images/generate", headers=HEADERS,
                json={
                    "project_id": "project-1", "project_dir": str(project), "shot_id": "shot-1", "shot_code": "S001",
                    "prompt": "无法中止的同步请求", "parameters": {"width": 1024, "height": 1024, "seed": 8}, "model_id": model["id"],
                },
            ).json()["data"]["task_id"]
            deadline = time.monotonic() + 4
            while len(NunchuxHandler.submissions) == 0 and time.monotonic() < deadline:
                time.sleep(0.02)
            assert len(NunchuxHandler.submissions) == 1
            cancelled = client.post(f"/api/v1/tasks/{started}/cancel", headers=HEADERS)
            assert cancelled.status_code == 502
            assert cancelled.json()["error"]["code"] == "TASK_CANCEL_FAILED"
            terminal = client.get(f"/api/v1/tasks/{started}", headers=HEADERS).json()["data"]
            assert terminal["status"] == "failed" and terminal["error"]["code"] == "TASK_CANCEL_FAILED"
            time.sleep(0.75)
            assert not list(project.rglob("*.png")) and not list(project.rglob("*.part"))
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)
