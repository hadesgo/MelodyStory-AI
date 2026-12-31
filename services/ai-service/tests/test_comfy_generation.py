from __future__ import annotations

import json
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image

from app.config import Settings
from app.main import create_app


HEADERS = {"X-Session-Token": "comfy-session"}


def _png() -> bytes:
    output = BytesIO()
    Image.new("RGB", (8, 6), (24, 96, 160)).save(output, "PNG")
    return output.getvalue()


class ComfyHandler(BaseHTTPRequestHandler):
    mode = "success"
    queue_bucket = "queue_running"
    expected_authorization: str | None = None
    workflows: list[dict] = []
    interrupts = 0
    deleted_prompts: list[str] = []
    uploads: list[bytes] = []
    histories: dict[str, int] = {}
    image_bytes = b""
    video_bytes = b""

    def log_message(self, format, *args):  # noqa: A002
        return None

    @classmethod
    def reset(cls, mode: str = "success") -> None:
        cls.mode = mode
        cls.queue_bucket = "queue_running"
        cls.workflows = []
        cls.interrupts = 0
        cls.deleted_prompts = []
        cls.uploads = []
        cls.histories = {}

    def _authorized(self) -> bool:
        if self.expected_authorization and self.headers.get("Authorization") != self.expected_authorization:
            self._json(401, {"error": "unauthorized"})
            return False
        return True

    def _json(self, status: int, payload: dict) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _body(self) -> bytes:
        return self.rfile.read(int(self.headers.get("Content-Length", "0")))

    def do_GET(self):
        if not self._authorized():
            return
        if self.path == "/system_stats":
            self._json(200, {"system": {"comfyui_version": "test"}})
            return
        if self.path == "/queue":
            running: list[list[object]] = []
            pending: list[list[object]] = []
            if self.mode == "never_complete" and self.workflows:
                entry = [0, f"comfy-{len(self.workflows)}", {}, {}]
                (running if self.queue_bucket == "queue_running" else pending).append(entry)
            self._json(200, {"queue_running": running, "queue_pending": pending})
            return
        if self.path.startswith("/history/"):
            prompt_id = self.path.rsplit("/", 1)[1]
            if self.mode == "failure":
                self._json(200, {prompt_id: {"status": {"status_str": "error", "completed": False, "messages": [["execution_error", {"exception_message": "显存不足"}]]}, "outputs": {}}})
                return
            count = self.histories.get(prompt_id, 0) + 1
            self.histories[prompt_id] = count
            if self.mode == "never_complete" or count < 2:
                self._json(200, {})
                return
            filename = "workflow-output.mp4" if any("Video" in node.get("class_type", "") for node in self.workflows[-1].values()) else "workflow-output.png"
            self._json(200, {prompt_id: {"status": {"status_str": "success", "completed": True, "messages": []}, "outputs": {"9": {"images": [{"filename": filename, "subfolder": "", "type": "output"}]}}}})
            return
        if self.path.startswith("/view?"):
            raw = self.video_bytes if "workflow-output.mp4" in self.path else self.image_bytes
            self.send_response(200)
            self.send_header("Content-Type", "video/mp4" if raw is self.video_bytes else "image/png")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        self._json(404, {"error": "not found"})

    def do_POST(self):
        if not self._authorized():
            return
        body = self._body()
        if self.path == "/upload/image":
            self.uploads.append(body)
            self._json(200, {"name": "uploaded-source.png", "subfolder": "", "type": "input"})
            return
        if self.path == "/prompt":
            payload = json.loads(body)
            self.workflows.append(payload["prompt"])
            self._json(200, {"prompt_id": f"comfy-{len(self.workflows)}", "number": len(self.workflows), "node_errors": {}})
            return
        if self.path == "/interrupt":
            type(self).interrupts += 1
            self._json(200, {})
            return
        if self.path == "/queue":
            self.deleted_prompts.extend(json.loads(body).get("delete", []))
            self._json(200, {})
            return
        self._json(404, {"error": "not found"})


def _wait(client: TestClient, task_id: str, *, terminal: set[str] | None = None) -> dict:
    deadline = time.monotonic() + 12
    terminal = terminal or {"completed", "failed", "cancelled"}
    while time.monotonic() < deadline:
        task = client.get(f"/api/v1/tasks/{task_id}", headers=HEADERS).json()["data"]
        if task["status"] in terminal:
            return task
        time.sleep(0.04)
    raise AssertionError(f"task {task_id} did not reach {terminal}")


def _register(client: TestClient, port: int, *, model_type: str, model_name: str, workflow: dict | None = None) -> dict:
    payload = {
        "name": "本地 ComfyUI 测试服务", "provider": "ComfyUI", "model_type": model_type,
        "adapter_type": "comfyui", "deployment_type": "local", "endpoint": f"http://127.0.0.1:{port}",
        "model_name": model_name, "credential_env": "MELODYSTORY_COMFY_TEST_KEY",
    }
    if workflow is not None:
        payload["workflow_json"] = workflow
    response = client.post("/api/v1/models/register", headers=HEADERS, json=payload)
    assert response.status_code == 200, response.text
    return response.json()["data"]


def test_comfy_image_generation_is_traceable_loaded_and_never_falls_back(tmp_path, monkeypatch):
    secret = "comfy-test-secret"
    monkeypatch.setenv("MELODYSTORY_COMFY_TEST_KEY", secret)
    ComfyHandler.reset()
    ComfyHandler.expected_authorization = f"Bearer {secret}"
    ComfyHandler.image_bytes = _png()
    server = ThreadingHTTPServer(("127.0.0.1", 0), ComfyHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    project = tmp_path / "project"
    project.mkdir()
    try:
        app = create_app(Settings("comfy-session", tmp_path / "state", "ffmpeg", "ffprobe", 1))
        with TestClient(app) as client:
            model = _register(client, server.server_port, model_type="image", model_name="sdxl-base.safetensors")
            assert model["adapter_type"] == "comfyui" and model["model_type"] == "image"
            assert model["capabilities"]["supported_tasks"] == ["text_to_image"]
            assert client.post(f"/api/v1/models/{model['id']}/load", headers=HEADERS).json()["data"]["loaded"] is True
            started = client.post(
                "/api/v1/shots/shot-1/images/generate", headers=HEADERS,
                json={"project_id": "project-1", "project_dir": str(project), "shot_id": "shot-1", "shot_code": "S001", "prompt": "雨夜站台，暖色逆光", "negative_prompt": "水印, 文字", "parameters": {"width": 768, "height": 512, "seed": 314}, "model_id": model["id"]},
            ).json()
            assert started["success"], started
            task = _wait(client, started["data"]["task_id"])
            assert task["status"] == "completed", task
            result = task["result"]
            assert result["provider"] == "ComfyUI" and result["model_id"] == model["id"]
            assert result["prompt"] == "雨夜站台，暖色逆光" and result["negative_prompt"] == "水印, 文字"
            assert result["width"] == 8 and result["height"] == 6 and result["parameters"]["seed"] == 314
            assert len(result["workflow_sha256"]) == 64 and (project / result["relative_path"]).is_file()
            workflow = ComfyHandler.workflows[-1]
            assert workflow["1"]["inputs"]["ckpt_name"] == "sdxl-base.safetensors"
            assert workflow["2"]["inputs"]["text"] == "雨夜站台，暖色逆光"
            assert workflow["4"]["inputs"]["width"] == 768 and workflow["5"]["inputs"]["seed"] == 314
            assert secret not in (tmp_path / "state" / "models.json").read_text("utf-8")
            adapter = app.state.model_registry._adapter(app.state.model_registry._records[model["id"]])
            assert adapter._pending == {}

            client.post(f"/api/v1/models/{model['id']}/unload", headers=HEADERS)
            unavailable = client.post(
                "/api/v1/shots/shot-1/images/generate", headers=HEADERS,
                json={"project_id": "project-1", "project_dir": str(project), "shot_id": "shot-1", "shot_code": "S001", "prompt": "不得回退", "model_id": model["id"]},
            ).json()
            failed = _wait(client, unavailable["data"]["task_id"])
            assert failed["status"] == "failed" and failed["error"]["code"] == "MODEL_UNAVAILABLE"
            assert len(ComfyHandler.workflows) == 1
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_comfy_text_and_image_to_video_validate_real_mp4(tmp_path, monkeypatch):
    monkeypatch.setenv("MELODYSTORY_COMFY_TEST_KEY", "secret")
    video = tmp_path / "fixture.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=0x245078:s=64x48:d=1", "-r", "24", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(video)], check=True)
    source = tmp_path / "source.png"
    source.write_bytes(_png())
    project = tmp_path / "project"
    project.mkdir()
    project_source = project / "keyframe.png"
    project_source.write_bytes(_png())
    ComfyHandler.reset()
    ComfyHandler.video_bytes = video.read_bytes()
    ComfyHandler.expected_authorization = "Bearer secret"
    server = ThreadingHTTPServer(("127.0.0.1", 0), ComfyHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    source_workflow = {
        "1": {"class_type": "FakeVideo", "inputs": {"prompt": "{{prompt}}", "negative": "{{negative_prompt}}", "seed": "{{seed}}", "duration": "{{duration}}", "fps": "{{fps}}", "source": "{{source_image}}"}}
    }
    text_workflow = {
        "1": {"class_type": "FakeVideo", "inputs": {"prompt": "{{prompt}}", "negative": "{{negative_prompt}}", "seed": "{{seed}}", "duration": "{{duration}}", "fps": "{{fps}}"}}
    }
    try:
        app = create_app(Settings("comfy-session", tmp_path / "state", "ffmpeg", "ffprobe", 1))
        with TestClient(app) as client:
            text_model = _register(client, server.server_port, model_type="video", model_name="local-text-video-workflow", workflow=text_workflow)
            source_model = _register(client, server.server_port, model_type="video", model_name="local-source-video-workflow", workflow=source_workflow)
            assert text_model["capabilities"]["supported_tasks"] == ["text_to_video"]
            assert source_model["capabilities"]["supported_tasks"] == ["image_to_video"]
            assert client.post(f"/api/v1/models/{text_model['id']}/load", headers=HEADERS).json()["data"]["loaded"] is True
            assert client.post(f"/api/v1/models/{source_model['id']}/load", headers=HEADERS).json()["data"]["loaded"] is True
            payload = {"project_id": "project-1", "project_dir": str(project), "shot_id": "shot-1", "shot_code": "S001", "prompt": "镜头缓慢推进", "negative_prompt": "闪烁", "duration": 1.0, "fps": 24, "width": 320, "height": 180, "parameters": {"seed": 9}, "model_id": text_model["id"], "generation_mode": "text_to_video"}
            started = client.post("/api/v1/shots/shot-1/videos/generate", headers=HEADERS, json=payload).json()
            assert started["success"], started
            task = _wait(client, started["data"]["task_id"])
            assert task["status"] == "completed", task
            assert task["result"]["width"] == 64 and task["result"]["height"] == 48 and 0.8 < task["result"]["duration"] < 1.2
            assert task["result"]["generation_mode"] == "text_to_video" and task["result"]["mime_type"] == "video/mp4"
            assert task["result"]["fps"] == 24 and task["result"]["video_codec"] == "h264"
            assert "source" not in ComfyHandler.workflows[-1]["1"]["inputs"]

            payload.update({"model_id": source_model["id"], "generation_mode": "image_to_video", "source_image": "keyframe.png", "prompt": "仅做轻微推近"})
            second = client.post("/api/v1/shots/shot-1/videos/generate", headers=HEADERS, json=payload).json()
            assert second["success"], second
            finished = _wait(client, second["data"]["task_id"])
            assert finished["status"] == "completed", finished
            assert ComfyHandler.workflows[-1]["1"]["inputs"]["source"] == "uploaded-source.png"
            assert ComfyHandler.uploads and _png() in ComfyHandler.uploads[-1]

            mismatch = client.post("/api/v1/shots/shot-1/videos/generate", headers=HEADERS, json={**payload, "generation_mode": "text_to_video"}).json()
            failed_mismatch = _wait(client, mismatch["data"]["task_id"])
            assert failed_mismatch["status"] == "failed"
            assert failed_mismatch["error"]["code"] == "INVALID_REQUEST"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_comfy_failure_and_cancellation_reach_stable_task_states(tmp_path, monkeypatch):
    monkeypatch.setenv("MELODYSTORY_COMFY_TEST_KEY", "secret")
    ComfyHandler.reset("never_complete")
    ComfyHandler.image_bytes = _png()
    ComfyHandler.expected_authorization = "Bearer secret"
    server = ThreadingHTTPServer(("127.0.0.1", 0), ComfyHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    project = tmp_path / "project"
    project.mkdir()
    try:
        app = create_app(Settings("comfy-session", tmp_path / "state", "ffmpeg", "ffprobe", 1))
        with TestClient(app) as client:
            model = _register(client, server.server_port, model_type="image", model_name="sdxl.safetensors")
            client.post(f"/api/v1/models/{model['id']}/load", headers=HEADERS)
            payload = {"project_id": "project-1", "project_dir": str(project), "shot_id": "shot-1", "shot_code": "S001", "prompt": "取消测试", "model_id": model["id"]}
            ComfyHandler.queue_bucket = "queue_pending"
            queued = client.post("/api/v1/shots/shot-1/images/generate", headers=HEADERS, json=payload).json()["data"]["task_id"]
            _wait(client, queued, terminal={"running"})
            deadline = time.monotonic() + 4
            while not ComfyHandler.workflows and time.monotonic() < deadline:
                time.sleep(0.02)
            assert ComfyHandler.workflows
            cancelled = client.post(f"/api/v1/tasks/{queued}/cancel", headers=HEADERS).json()["data"]
            assert cancelled["status"] == "cancelled"
            deadline = time.monotonic() + 4
            while not ComfyHandler.deleted_prompts and time.monotonic() < deadline:
                time.sleep(0.02)
            assert ComfyHandler.interrupts == 0 and ComfyHandler.deleted_prompts == ["comfy-1"]

            ComfyHandler.queue_bucket = "queue_running"
            running_task = client.post("/api/v1/shots/shot-1/images/generate", headers=HEADERS, json={**payload, "prompt": "运行中取消"}).json()["data"]["task_id"]
            deadline = time.monotonic() + 4
            while len(ComfyHandler.workflows) < 2 and time.monotonic() < deadline:
                time.sleep(0.02)
            assert len(ComfyHandler.workflows) == 2
            client.post(f"/api/v1/tasks/{running_task}/cancel", headers=HEADERS)
            deadline = time.monotonic() + 4
            while (ComfyHandler.interrupts == 0 or len(ComfyHandler.deleted_prompts) < 2) and time.monotonic() < deadline:
                time.sleep(0.02)
            assert ComfyHandler.interrupts == 1 and "comfy-2" in ComfyHandler.deleted_prompts

            ComfyHandler.mode = "failure"
            failed_start = client.post("/api/v1/shots/shot-1/images/generate", headers=HEADERS, json={**payload, "prompt": "失败测试"}).json()["data"]["task_id"]
            failed = _wait(client, failed_start)
            assert failed["status"] == "failed" and failed["error"]["code"] == "MODEL_UNAVAILABLE"

            invalid = client.post(
                "/api/v1/models/register", headers=HEADERS,
                json={"name": "坏工作流", "provider": "ComfyUI", "model_type": "image", "adapter_type": "comfyui", "endpoint": f"http://127.0.0.1:{server.server_port}", "model_name": "x", "workflow_json": {"1": {"class_type": "Bad", "inputs": {"x": "{{provider_specific_secret}}"}}}},
            )
            assert invalid.status_code == 422 and invalid.json()["error"]["code"] == "INVALID_REQUEST"
            for bad_workflow in (
                {"1": {"class_type": "Bad", "inputs": {"x": "{{PROMPT}}"}}},
                {"1": {"class_type": "Bad", "inputs": {"x": "{{source_image}}"}}},
                {"1": {"class_type": "Bad", "inputs": {"x": "{{prompt}"}}},
            ):
                rejected = client.post(
                    "/api/v1/models/register", headers=HEADERS,
                    json={"name": "坏工作流", "provider": "ComfyUI", "model_type": "image", "adapter_type": "comfyui", "endpoint": f"http://127.0.0.1:{server.server_port}", "model_name": "x", "workflow_json": bad_workflow},
                )
                assert rejected.status_code == 422 and rejected.json()["error"]["code"] == "INVALID_REQUEST"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)
