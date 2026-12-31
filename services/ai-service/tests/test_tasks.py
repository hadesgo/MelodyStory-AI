from __future__ import annotations

import asyncio
import json

import pytest

from app.config import Settings
from app.errors import ServiceError
from app.tasks import TaskManager, TaskRecord


async def wait_terminal(manager: TaskManager, task_id: str, timeout: float = 2.0) -> TaskRecord:
    deadline = asyncio.get_running_loop().time() + timeout
    while asyncio.get_running_loop().time() < deadline:
        task = manager.get(task_id)
        if task.status in {"completed", "failed", "cancelled"}:
            return task
        await asyncio.sleep(0.005)
    raise AssertionError("task did not reach a terminal state")


def test_timeout_is_a_structured_terminal_failure_with_persisted_logs(tmp_path):
    async def scenario():
        manager = TaskManager(tmp_path, 1, 0.025)

        async def stalled(progress):
            await progress(20, "waiting", "等待外部响应")
            await asyncio.Event().wait()

        queued = await manager.submit("project-1", "image_generation", stalled)
        finished = await wait_terminal(manager, queued.id)
        await manager.shutdown()
        return finished

    finished = asyncio.run(scenario())
    assert finished.status == "failed"
    assert finished.stage == "timeout"
    assert finished.error["code"] == "TASK_TIMEOUT"
    assert finished.error["details"]["timeout_seconds"] == pytest.approx(0.025)
    assert [entry["message"] for entry in finished.logs][0].startswith("任务已创建")
    assert any("等待外部响应" in entry["message"] for entry in finished.logs)
    assert any(entry["level"] == "error" and "超过" in entry["message"] for entry in finished.logs)

    reloaded = TaskManager(tmp_path, 1, 0.025).get(finished.id)
    assert reloaded.error == finished.error
    assert reloaded.logs[-1]["message"] == finished.message


def test_retry_carries_count_timeout_and_new_execution_logs(tmp_path):
    async def scenario():
        manager = TaskManager(tmp_path, 1, 2.0)
        attempts = 0

        async def flaky(progress):
            nonlocal attempts
            attempts += 1
            await progress(25, "working", "尝试生成")
            if attempts == 1:
                raise ServiceError("FILE_NOT_FOUND", "输入暂时不可用", 404)
            return {"attempt": attempts}

        first = await manager.submit("project-1", "image_generation", flaky)
        failed = await wait_terminal(manager, first.id)
        assert failed.error["code"] == "FILE_NOT_FOUND"
        assert any(entry["level"] == "error" and entry["message"].startswith("FILE_NOT_FOUND") for entry in failed.logs)

        retried = await manager.retry(first.id)
        completed = await wait_terminal(manager, retried.id)
        await manager.shutdown()
        return first, completed

    first, completed = asyncio.run(scenario())
    assert completed.id != first.id
    assert completed.retry_count == 1
    assert completed.timeout_seconds == pytest.approx(2.0)
    assert completed.result == {"attempt": 2}
    assert completed.logs[0]["message"] == f"由任务 {first.id} 重试创建"
    assert completed.logs[-1]["message"] == "任务完成，结果已生成"


def test_legacy_task_cache_without_log_fields_still_loads(tmp_path):
    legacy = {
        "id": "legacy-1",
        "project_id": "project-1",
        "task_type": "music_analysis",
        "status": "completed",
        "progress": 100,
        "stage": "completed",
        "message": "任务完成",
        "created_at": "2026-12-31T00:00:00Z",
    }
    (tmp_path / "tasks.json").write_text(json.dumps([legacy]), "utf-8")
    manager = TaskManager(tmp_path, 1)
    record = manager.get("legacy-1")
    assert record.logs == []
    assert record.timeout_seconds == pytest.approx(1800.0)


def test_timeout_setting_comes_from_environment(monkeypatch):
    monkeypatch.setenv("MELODYSTORY_TASK_TIMEOUT_SECONDS", "18.5")
    assert Settings.from_env().task_timeout_seconds == pytest.approx(18.5)
    monkeypatch.setenv("MELODYSTORY_TASK_TIMEOUT_SECONDS", "0")
    with pytest.raises(ValueError, match="must be positive"):
        Settings.from_env()
