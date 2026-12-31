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


HEADERS = {"X-Session-Token": "modelscope-aigc-session"}


def _png() -> bytes:
    output = BytesIO()
    Image.new("RGB", (8, 6), (24, 96, 160)).save(output, "PNG")
    return output.getvalue()


class ModelScopeAigcHandler(BaseHTTPRequestHandler):
    mode = "success"
    expected_authorization: str | None = None
    image_bytes = b""
    video_bytes = b""
    submissions: list[tuple[str, dict, dict]] = []
    polls: dict[str, int] = {}
    tasks: dict[str, str] = {}
    files_authorization: list[str | None] = []
    counter = 0

    def log_message(self, format, *args):  # noqa: A002
        return None

    @classmethod
    def reset(cls, mode: str = "success") -> None:
        cls.mode = mode
        cls.submissions = []
        cls.polls = {}
        cls.tasks = {}
        cls.files_authorization = []
        cls.counter = 0

    def _json(self, status: int, payload: dict) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _authorized(self) -> bool:
        if self.headers.get("Authorization") != self.expected_authorization:
            self._json(401, {"error": "unauthorized"})
            return False
        return True

    def do_GET(self):
        if self.path.startswith("/files/"):
            self.__class__.files_authorization.append(self.headers.get("Authorization"))
            raw = self.video_bytes if self.path.endswith(".mp4") else self.image_bytes
            self.send_response(200)
            self.send_header("Content-Type", "video/mp4" if self.path.endswith(".mp4") else "image/png")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        if not self._authorized():
            return
        if self.path == "/v1/models":
            self._json(200, {"data": [{"id": "Qwen/Qwen-Image"}, {"id": "MiniMax/MiniMax-H3"}]})
            return
        if self.path.startswith("/v1/tasks/"):
            task_id = self.path.rsplit("/", 1)[1]
            kind = self.tasks.get(task_id)
            if kind is None:
                self._json(404, {"error": "task not found"})
                return
            expected = "image_generation" if kind == "image" else "video_generation"
            if self.headers.get("X-ModelScope-Task-Type") != expected:
                self._json(400, {"error": "wrong task type"})
                return
            count = self.polls.get(task_id, 0) + 1
            self.polls[task_id] = count
            if self.mode == "failure":
                self._json(200, {"task_status": "FAILED", "errors": [{"message": "上游生成失败"}]})
                return
            if self.mode == "pending" or count < 2:
                self._json(200, {"task_status": "RUNNING"})
                return
            port = self.server.server_port
            if kind == "image":
                self._json(200, {"task_status": "SUCCEED", "output_images": [f"http://127.0.0.1:{port}/files/image.png"]})
            else:
                self._json(200, {"task_status": "SUCCEED", "outputs": {"url": f"http://127.0.0.1:{port}/files/video.mp4"}})
            return
        self._json(404, {"error": "not found"})

    def do_POST(self):
        if not self._authorized():
            return
        payload = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))))
        headers = {key.lower(): value for key, value in self.headers.items()}
        self.__class__.submissions.append((self.path, payload, headers))
        if self.path == "/v1/images/generations":
            kind = "image"
        elif self.path == "/v1/videos/generations":
            kind = "video"
        else:
            self._json(404, {"error": "not found"})
            return
        self.__class__.counter += 1
        task_id = f"{'img' if kind == 'image' else 'vid'}-{self.counter}"
        self.__class__.tasks[task_id] = kind
        self._json(200, {"task_id": task_id, "status": "PENDING"})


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
        "name": f"魔塔 {model_type} 测试模型", "provider": "ModelScope 魔塔", "model_type": model_type,
        "adapter_type": "modelscope", "deployment_type": "local", "endpoint": f"http://127.0.0.1:{port}",
        "model_name": model_name, "credential_env": "MELODYSTORY_TEST_MODELSCOPE_AIGC_KEY",
    }
    if generation_mode is not None:
        payload["generation_mode"] = generation_mode
    response = client.post("/api/v1/models/register", headers=HEADERS, json=payload)
    assert response.status_code == 200, response.text
    return response.json()["data"]


def test_modelscope_image_aigc_submits_polls_downloads_and_validates(tmp_path, monkeypatch):
    secret = "modelscope-aigc-test-secret"
    monkeypatch.setenv("MELODYSTORY_TEST_MODELSCOPE_AIGC_KEY", secret)
    ModelScopeAigcHandler.reset()
    ModelScopeAigcHandler.expected_authorization = f"Bearer {secret}"
    ModelScopeAigcHandler.image_bytes = _png()
    server = ThreadingHTTPServer(("127.0.0.1", 0), ModelScopeAigcHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    project = tmp_path / "project"
    project.mkdir()
    try:
        app = create_app(Settings("modelscope-aigc-session", tmp_path / "state", "ffmpeg", "ffprobe", 1))
        with TestClient(app) as client:
            model = _register(client, server.server_port, model_type="image", model_name="Qwen/Qwen-Image")
            assert model["id"].startswith("modelscope-") and model["generation_mode"] is None
            assert model["capabilities"]["supported_tasks"] == ["text_to_image"]
            assert model["capabilities"]["async_task_type"] == "image_generation"
            assert client.post(f"/api/v1/models/{model['id']}/load", headers=HEADERS).json()["data"]["loaded"] is True
            assert app.state.model_registry._adapters[model["id"]].poll_interval_seconds == 5.0
            app.state.model_registry._adapters[model["id"]].poll_interval_seconds = 0.05

            started = client.post(
                "/api/v1/shots/shot-1/images/generate", headers=HEADERS,
                json={
                    "project_id": "project-1", "project_dir": str(project), "shot_id": "shot-1", "shot_code": "S001",
                    "prompt": "雨夜站台，琥珀色逆光", "negative_prompt": "水印, 文字",
                    "parameters": {"width": 64, "height": 64, "seed": 314, "steps": 20, "guidance": 3.5}, "model_id": model["id"],
                },
            ).json()
            assert started["success"], started
            task = _wait(client, started["data"]["task_id"])
            assert task["status"] == "completed", task["error"]
            result = task["result"]
            assert result["provider"] == "ModelScope 魔塔" and result["model_id"] == model["id"]
            assert result["width"] == 8 and result["height"] == 6 and result["mime_type"] == "image/png"
            assert result["provider_task_id"].startswith("img-") and result["transport"] == "modelscope_aigc_async"
            assert (project / result["relative_path"]).is_file()
            path, payload, headers = ModelScopeAigcHandler.submissions[-1]
            assert path == "/v1/images/generations"
            assert headers["x-modelscope-async-mode"] == "true"
            assert payload == {
                "model": "Qwen/Qwen-Image", "prompt": "雨夜站台，琥珀色逆光", "negative_prompt": "水印, 文字",
                "size": "64x64", "seed": 314, "steps": 20, "guidance": 3.5,
            }
            assert ModelScopeAigcHandler.files_authorization == [None]
            persisted = (tmp_path / "state" / "models.json").read_text("utf-8")
            assert secret not in persisted and '"generation_mode": null' in persisted

            invalid = client.post(
                "/api/v1/models/register", headers=HEADERS,
                json={
                    "name": "错误模式", "provider": "ModelScope 魔塔", "model_type": "image", "adapter_type": "modelscope",
                    "endpoint": f"http://127.0.0.1:{server.server_port}", "model_name": "Qwen/Qwen-Image", "generation_mode": "text_to_video",
                },
            )
            assert invalid.status_code == 422 and invalid.json()["error"]["code"] == "INVALID_SCHEMA"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_modelscope_video_aigc_supports_explicit_text_and_image_modes(tmp_path, monkeypatch):
    monkeypatch.setenv("MELODYSTORY_TEST_MODELSCOPE_AIGC_KEY", "secret")
    video = tmp_path / "fixture.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=0x245078:s=64x48:d=1", "-r", "24", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(video)], check=True)
    ModelScopeAigcHandler.reset()
    ModelScopeAigcHandler.expected_authorization = "Bearer secret"
    ModelScopeAigcHandler.video_bytes = video.read_bytes()
    server = ThreadingHTTPServer(("127.0.0.1", 0), ModelScopeAigcHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    project = tmp_path / "project"
    project.mkdir()
    source = project / "keyframe.png"
    source.write_bytes(_png())
    try:
        app = create_app(Settings("modelscope-aigc-session", tmp_path / "state", "ffmpeg", "ffprobe", 1))
        with TestClient(app) as client:
            image_model = _register(client, server.server_port, model_type="video", model_name="source-video", generation_mode="image_to_video")
            text_model = _register(client, server.server_port, model_type="video", model_name="text-video", generation_mode="text_to_video")
            assert image_model["capabilities"]["supported_tasks"] == ["image_to_video"]
            assert image_model["capabilities"]["supports_reference_images"] is True
            assert text_model["capabilities"]["supported_tasks"] == ["text_to_video"]
            for model in (image_model, text_model):
                assert client.post(f"/api/v1/models/{model['id']}/load", headers=HEADERS).json()["data"]["loaded"] is True
                app.state.model_registry._adapters[model["id"]].poll_interval_seconds = 0.05

            base = {
                "project_id": "project-1", "project_dir": str(project), "shot_id": "shot-1", "shot_code": "S001",
                "prompt": "镜头缓慢推进", "negative_prompt": "闪烁", "duration": 1.0, "fps": 24, "width": 320, "height": 180,
                "parameters": {"seed": 9, "steps": 20, "guidance": 4}, "model_id": image_model["id"], "generation_mode": "image_to_video", "source_image": "keyframe.png",
            }
            started = client.post("/api/v1/shots/shot-1/videos/generate", headers=HEADERS, json=base).json()
            assert started["success"], started
            finished = _wait(client, started["data"]["task_id"])
            assert finished["status"] == "completed", finished
            result = finished["result"]
            assert result["provider"] == "ModelScope 魔塔" and result["generation_mode"] == "image_to_video"
            assert result["width"] == 64 and result["height"] == 48 and 0.8 < result["duration"] < 1.2
            assert result["fps"] == 24 and result["video_codec"] == "h264" and result["mime_type"] == "video/mp4"
            assert (project / result["relative_path"]).is_file()
            path, payload, headers = ModelScopeAigcHandler.submissions[-1]
            assert path == "/v1/videos/generations" and "x-modelscope-async-mode" not in headers
            assert payload["duration"] == 1 and payload["size"] == "320x180" and payload["seed"] == 9
            assert "fps" not in payload and payload["media"][0]["type"] == "image"
            data_url = payload["media"][0]["url"]
            assert data_url.startswith("data:image/png;base64,")
            assert base64.b64decode(data_url.split(",", 1)[1]) == _png()
            assert str(project) not in json.dumps(payload)
            assert ModelScopeAigcHandler.files_authorization == [None]

            mismatch = client.post("/api/v1/shots/shot-1/videos/generate", headers=HEADERS, json={**base, "generation_mode": "text_to_video"}).json()
            failed_mismatch = _wait(client, mismatch["data"]["task_id"])
            assert failed_mismatch["status"] == "failed" and failed_mismatch["error"]["code"] == "INVALID_REQUEST"

            text_started = client.post(
                "/api/v1/shots/shot-1/videos/generate", headers=HEADERS,
                json={**base, "model_id": text_model["id"], "generation_mode": "text_to_video", "source_image": None},
            ).json()
            text_finished = _wait(client, text_started["data"]["task_id"])
            assert text_finished["status"] == "completed", text_finished
            _, text_payload, _ = ModelScopeAigcHandler.submissions[-1]
            assert "media" not in text_payload and text_finished["result"]["generation_mode"] == "text_to_video"

            missing_mode = client.post(
                "/api/v1/models/register", headers=HEADERS,
                json={"name": "缺少模式", "provider": "ModelScope 魔塔", "model_type": "video", "adapter_type": "modelscope", "endpoint": f"http://127.0.0.1:{server.server_port}", "model_name": "x"},
            )
            assert missing_mode.status_code == 422 and missing_mode.json()["error"]["code"] == "INVALID_SCHEMA"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_modelscope_aigc_failure_corrupt_output_and_unconfirmed_cancel(tmp_path, monkeypatch):
    monkeypatch.setenv("MELODYSTORY_TEST_MODELSCOPE_AIGC_KEY", "secret")
    ModelScopeAigcHandler.reset("failure")
    ModelScopeAigcHandler.expected_authorization = "Bearer secret"
    server = ThreadingHTTPServer(("127.0.0.1", 0), ModelScopeAigcHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    project = tmp_path / "project"
    project.mkdir()
    try:
        app = create_app(Settings("modelscope-aigc-session", tmp_path / "state", "ffmpeg", "ffprobe", 1))
        with TestClient(app) as client:
            model = _register(client, server.server_port, model_type="image", model_name="Qwen/Qwen-Image")
            client.post(f"/api/v1/models/{model['id']}/load", headers=HEADERS)
            app.state.model_registry._adapters[model["id"]].poll_interval_seconds = 0.05
            payload = {"project_id": "project-1", "project_dir": str(project), "shot_id": "shot-1", "shot_code": "S001", "prompt": "失败测试", "model_id": model["id"]}

            failed_start = client.post("/api/v1/shots/shot-1/images/generate", headers=HEADERS, json=payload).json()["data"]["task_id"]
            failed = _wait(client, failed_start)
            assert failed["status"] == "failed" and failed["error"]["code"] == "MODEL_UNAVAILABLE"
            assert "上游生成失败" in failed["error"]["message"]

            ModelScopeAigcHandler.mode = "success"
            ModelScopeAigcHandler.image_bytes = b"not an image"
            corrupt_start = client.post("/api/v1/shots/shot-1/images/generate", headers=HEADERS, json={**payload, "prompt": "损坏文件"}).json()["data"]["task_id"]
            corrupt = _wait(client, corrupt_start)
            assert corrupt["status"] == "failed" and corrupt["error"]["code"] == "MODEL_UNAVAILABLE"
            assert not list(project.rglob("*.png")) and not list(project.rglob("*.part"))

            ModelScopeAigcHandler.mode = "pending"
            pending_id = client.post("/api/v1/shots/shot-1/images/generate", headers=HEADERS, json={**payload, "prompt": "无法确认取消"}).json()["data"]["task_id"]
            _wait(client, pending_id, terminal={"running"})
            previous_submissions = len(ModelScopeAigcHandler.submissions)
            deadline = time.monotonic() + 4
            while len(ModelScopeAigcHandler.submissions) <= previous_submissions and time.monotonic() < deadline:
                time.sleep(0.02)
            cancelled = client.post(f"/api/v1/tasks/{pending_id}/cancel", headers=HEADERS)
            assert cancelled.status_code == 502
            assert cancelled.json()["error"]["code"] == "TASK_CANCEL_FAILED"
            terminal = client.get(f"/api/v1/tasks/{pending_id}", headers=HEADERS).json()["data"]
            assert terminal["status"] == "failed" and terminal["error"]["code"] == "TASK_CANCEL_FAILED"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)
