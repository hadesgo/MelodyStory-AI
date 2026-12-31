from __future__ import annotations

import json
import shutil
import time
import tomllib
import uuid
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import __version__
from app.config import Settings
from app.main import create_app


HEADERS = {"X-Session-Token": "test-session", "X-Request-Id": "pytest-request"}


def wait_for_task(client: TestClient, task_id: str, timeout: float = 45):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        response = client.get(f"/api/v1/tasks/{task_id}", headers=HEADERS)
        assert response.status_code == 200
        task = response.json()["data"]
        if task["status"] in {"completed", "failed", "cancelled"}:
            return task
        time.sleep(0.05)
    raise AssertionError(f"task {task_id} did not finish")


def test_protocol_auth_and_validation(tmp_path):
    app = create_app(Settings("test-session", tmp_path / "state", "ffmpeg", "ffprobe", 1))
    with TestClient(app) as client:
        health = client.get("/api/v1/health").json()
        assert health["status"] == "healthy"
        assert health["version"] == __version__
        project = tomllib.loads((Path(__file__).resolve().parents[1] / "pyproject.toml").read_text("utf-8"))
        assert project["project"]["version"] == __version__
        denied = client.get("/api/v1/models")
        assert denied.status_code == 401
        assert denied.json()["error"]["code"] == "INVALID_REQUEST"
        invalid = client.post("/api/v1/projects/p/stories/generate", headers=HEADERS, json={})
        assert invalid.status_code == 422
        assert invalid.json()["error"]["code"] == "INVALID_SCHEMA"
        unsupported_candidates = client.post(
            "/api/v1/projects/p/stories/generate",
            headers=HEADERS,
            json={"analysis_id": "missing", "candidate_count": 2},
        )
        assert unsupported_candidates.status_code == 422
        assert unsupported_candidates.json()["error"]["code"] == "INVALID_REQUEST"
        idempotent_headers = {**HEADERS, "Idempotency-Key": "desktop-local-task-1"}
        first = client.post(
            "/api/v1/projects/p/stories/generate",
            headers=idempotent_headers,
            json={"analysis_id": "missing"},
        )
        replay = client.post(
            "/api/v1/projects/p/stories/generate",
            headers=idempotent_headers,
            json={"analysis_id": "missing"},
        )
        assert first.status_code == replay.status_code == 200
        assert first.json()["data"]["task_id"] == replay.json()["data"]["task_id"]
        models = client.get("/api/v1/models", headers=HEADERS).json()["data"]
        assert {model["model_type"] for model in models} == {"image", "video"}
        assert len({model["id"] for model in models}) == 2


def test_audio_probe_reports_metadata_before_analysis(tmp_path, audio_fixture):
    app = create_app(Settings("test-session", tmp_path / "state", "ffmpeg", "ffprobe", 1))
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/media/probe",
            headers=HEADERS,
            json={"audio_path": str(audio_fixture)},
        )
        assert response.status_code == 200
        metadata = response.json()["data"]
        assert metadata["duration"] == pytest.approx(24, abs=0.05)
        assert metadata["sample_rate"] == 22050
        assert metadata["channels"] == 1
        assert metadata["format"].startswith("wav")
        assert metadata["codec"] == "pcm_s16le"


def test_complete_music_to_render_workflow(tmp_path, audio_fixture, lrc_fixture):
    project_audio = tmp_path / "source" / "audio" / audio_fixture.name
    project_audio.parent.mkdir(parents=True)
    shutil.copyfile(audio_fixture, project_audio)
    app = create_app(Settings("test-session", tmp_path / "state", "ffmpeg", "ffprobe", 1))
    with TestClient(app) as client:
        analysis_start = client.post("/api/v1/projects/project-1/music/analyze", headers=HEADERS, json={"project_id": "project-1", "audio_asset_id": "audio-1", "audio_path": str(project_audio), "lyrics_text": lrc_fixture}).json()
        assert analysis_start["success"] and analysis_start["data"]["status"] == "queued"
        analysis_task = wait_for_task(client, analysis_start["data"]["task_id"])
        assert analysis_task["status"] == "completed", analysis_task
        analysis = analysis_task["result"]
        assert analysis["lyrics"] and 117 <= analysis["bpm"] <= 123

        story_task = wait_for_task(client, client.post("/api/v1/projects/project-1/stories/generate", headers=HEADERS, json={"analysis_id": analysis["id"], "narrative_mode": "narrative_adaptation", "story_style": "poetic", "story_options": {"ending_type": "hopeful"}, "candidate_count": 1}).json()["data"]["task_id"])
        assert story_task["status"] == "completed", story_task
        story = story_task["result"]
        assert story["narrative_mode"] == "narrative_adaptation"
        assert story["narrative_style"] == "poetic"
        assert story["ending"]["type"] == "hopeful"
        assert len(story["characters"]) >= 1 and len(story["events"]) == len(analysis["sections"])
        assert story["music_mapping"] and story["climax"]["event_id"]

        visual_task = wait_for_task(client, client.post("/api/v1/projects/project-1/visual-bibles/generate", headers=HEADERS, json={"story_id": story["id"], "style": {"primary": "cinematic_anime", "secondary": "cinematic"}}).json()["data"]["task_id"])
        assert visual_task["status"] == "completed", visual_task
        bible = visual_task["result"]
        assert len(bible["character_bibles"]) == len(story["characters"])
        assert [entry["role"] for entry in bible["character_bibles"]] == [character["role"] for character in story["characters"]]
        assert len(bible["color_palette"]) == 4 and len(bible["location_bibles"]) >= 2
        assert all(entry["age_appearance"] and entry["hairstyle"] and entry["emotional_expression"] and entry["negative_prompt"] for entry in bible["character_bibles"])
        assert all(entry["negative_prompt"] for entry in bible["location_bibles"])
        assert all(entry["prompt"] and entry["negative_prompt"] for entry in bible["prop_bibles"])

        board_payload = {"story": story, "visual_bible": bible, "analysis": analysis, "target_shot_count": 8, "shot_density": "balanced", "music_driven": True}
        board_task = wait_for_task(client, client.post("/api/v1/projects/project-1/storyboards/generate", headers=HEADERS, json=board_payload).json()["data"]["task_id"])
        assert board_task["status"] == "completed", board_task
        board = board_task["result"]
        shots = board["shots"]
        assert len(shots) == 8
        assert shots[0]["start_time"] == 0 and shots[-1]["end_time"] == pytest.approx(analysis["duration"], abs=0.02)
        assert all(left["end_time"] <= right["start_time"] + 0.001 for left, right in zip(shots, shots[1:]))
        assert all(shot["image_prompt"] and shot["video_prompt"] and shot["story_event_id"] for shot in shots)
        assert all(shot["composition"] and shot["locations"] for shot in shots)

        original_shot = shots[0]
        regeneration_request = {"project_id": "project-1", "story": story, "visual_bible": bible, "analysis": analysis, "shot": original_shot, "instruction": "让雨水反射更多暖光"}
        regeneration = wait_for_task(client, client.post(f"/api/v1/shots/{original_shot['id']}/regenerate", headers=HEADERS, json=regeneration_request).json()["data"]["task_id"])
        assert regeneration["status"] == "completed", regeneration.get("error")
        regenerated_shot = regeneration["result"]
        assert regenerated_shot["id"] == original_shot["id"]
        assert regenerated_shot["storyboard_id"] == original_shot["storyboard_id"]
        assert regenerated_shot["start_time"] == original_shot["start_time"] and regenerated_shot["end_time"] == original_shot["end_time"]
        assert regenerated_shot["composition"] and "让雨水反射更多暖光" in regenerated_shot["action"]
        assert regenerated_shot["image_prompt"] != original_shot["image_prompt"]
        assert regenerated_shot["status"] == "draft" and regenerated_shot["is_locked"] is False

        locked_shot = original_shot | {"is_locked": True}
        locked_response = client.post(f"/api/v1/shots/{original_shot['id']}/regenerate", headers=HEADERS, json=regeneration_request | {"shot": locked_shot})
        assert locked_response.status_code == 409
        assert locked_response.json()["error"]["code"] == "TASK_CONFLICT"

        image_results = []
        for shot in shots[:2]:
            request = {"project_id": "project-1", "project_dir": str(tmp_path), "shot_id": shot["id"], "shot_code": shot["shot_code"], "prompt": shot["image_prompt"], "parameters": {"width": 640, "height": 360, "seed": 42}}
            image_task = wait_for_task(client, client.post(f"/api/v1/shots/{shot['id']}/images/generate", headers=HEADERS, json=request).json()["data"]["task_id"])
            assert image_task["status"] == "completed", image_task
            image_results.append(image_task["result"])
            assert (tmp_path / image_task["result"]["relative_path"]).is_file()

        video_request = {"project_id": "project-1", "project_dir": str(tmp_path), "shot_id": shots[0]["id"], "shot_code": shots[0]["shot_code"], "prompt": shots[0]["video_prompt"], "source_image": image_results[0]["relative_path"], "duration": 0.6, "fps": 12, "width": 320, "height": 180}
        video_task = wait_for_task(client, client.post(f"/api/v1/shots/{shots[0]['id']}/videos/generate", headers=HEADERS, json=video_request).json()["data"]["task_id"], timeout=60)
        assert video_task["status"] == "completed", video_task
        assert (tmp_path / video_task["result"]["relative_path"]).is_file()

        render_request = {"project_id": "project-1", "project_dir": str(tmp_path), "audio_path": str(project_audio), "clips": [{"shot_id": shots[0]["id"], "video_path": video_task["result"]["relative_path"], "text": "画面标签不会进入成片字幕", "start": 0, "end": 0.3, "source_start": 0.2, "source_end": 0.5}, {"shot_id": shots[1]["id"], "image_path": image_results[1]["relative_path"], "text": "另一个画面标签", "start": 0.3, "end": 24}], "subtitles": [{"start": 0, "end": 4.6, "text": "雨落在旧站台"}, {"start": 4.8, "end": 9.2, "text": "我看见黎明"}], "width": 640, "height": 360, "fps": 12, "output_name": "pytest-render.mp4"}
        render_task = wait_for_task(client, client.post("/api/v1/projects/project-1/render", headers=HEADERS, json=render_request).json()["data"]["task_id"], timeout=90)
        assert render_task["status"] == "completed", render_task.get("error")
        output = tmp_path / render_task["result"]["relative_path"]
        assert output.is_file() and output.stat().st_size > 10_000
        assert str(uuid.UUID(render_task["result"]["id"])) == render_task["result"]["id"]
        subtitle_path = render_task["result"]["subtitle_path"]
        assert subtitle_path.startswith("renders/pytest-render-") and subtitle_path.endswith(".srt")
        assert output.stem == Path(subtitle_path).stem
        subtitles = (tmp_path / subtitle_path).read_text("utf-8")
        assert "雨落在旧站台" in subtitles and "我看见黎明" in subtitles
        assert "画面标签" not in subtitles

        tasks = client.get("/api/v1/tasks?project_id=project-1", headers=HEADERS).json()["data"]
        assert {"image_generation", "video_generation", "final_render"}.issubset({task["task_type"] for task in tasks})


def test_task_failure_is_structured_and_retryable(tmp_path):
    app = create_app(Settings("test-session", tmp_path / "state", "ffmpeg", "ffprobe", 1))
    with TestClient(app) as client:
        response = client.post("/api/v1/projects/p/music/analyze", headers=HEADERS, json={"project_id": "p", "audio_asset_id": "missing", "audio_path": str(tmp_path / "nope.wav")}).json()
        failed = wait_for_task(client, response["data"]["task_id"])
        assert failed["status"] == "failed" and failed["error"]["code"] == "FILE_NOT_FOUND"
        assert failed["timeout_seconds"] == 1800
        assert any(entry["level"] == "error" and "FILE_NOT_FOUND" in entry["message"] for entry in failed["logs"])
        retried = client.post(f"/api/v1/tasks/{failed['id']}/retry", headers=HEADERS).json()["data"]
        assert retried["id"] != failed["id"] and retried["retry_count"] == 1
        assert wait_for_task(client, retried["id"])["status"] == "failed"


def test_procedural_adapter_maps_invalid_parameters_to_stable_request_errors(tmp_path):
    app = create_app(Settings("test-session", tmp_path / "state", "ffmpeg", "ffprobe", 1))
    with TestClient(app) as client:
        queued = client.post(
            "/api/v1/shots/shot-invalid/images/generate",
            headers=HEADERS,
            json={"project_id":"project-1","project_dir":str(tmp_path),"shot_id":"shot-invalid","shot_code":"S001","prompt":"invalid","parameters":{"width":"not-a-number"}},
        )
        assert queued.status_code == 200
        failed = wait_for_task(client, queued.json()["data"]["task_id"])
        assert failed["status"] == "failed"
        assert failed["error"]["code"] == "INVALID_REQUEST"
        assert "width" in failed["error"]["message"]
        oversized_video = client.post(
            "/api/v1/shots/shot-invalid/videos/generate",
            headers=HEADERS,
            json={"project_id":"project-1","project_dir":str(tmp_path),"shot_id":"shot-invalid","shot_code":"S001","prompt":"invalid","source_image":"missing.png","width":3840,"height":2160},
        )
        assert oversized_video.status_code == 200
        video_failed = wait_for_task(client, oversized_video.json()["data"]["task_id"])
        assert video_failed["status"] == "failed"
        assert video_failed["error"]["code"] == "INVALID_REQUEST"
        assert "1920" in video_failed["error"]["message"]


def test_task_timeout_is_reported_through_the_http_api(tmp_path, audio_fixture):
    project_audio = tmp_path / "source" / "audio" / audio_fixture.name
    project_audio.parent.mkdir(parents=True)
    shutil.copyfile(audio_fixture, project_audio)
    app = create_app(Settings("test-session", tmp_path / "state", "ffmpeg", "ffprobe", 1, 0.01))
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/projects/project-timeout/music/analyze",
            headers=HEADERS,
            json={"project_id": "project-timeout", "audio_asset_id": "audio-1", "audio_path": str(project_audio)},
        ).json()
        timed_out = wait_for_task(client, response["data"]["task_id"])
        assert timed_out["status"] == "failed"
        assert timed_out["stage"] == "timeout"
        assert timed_out["error"]["code"] == "TASK_TIMEOUT"
        assert timed_out["error"]["details"]["timeout_seconds"] == pytest.approx(0.01)
        assert timed_out["logs"][-1]["level"] == "error"
        fetched = client.get(f"/api/v1/tasks/{timed_out['id']}", headers=HEADERS).json()["data"]
        assert fetched["logs"][-1]["message"] == timed_out["message"]
