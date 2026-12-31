from __future__ import annotations

import asyncio
import json

import pytest

from app.config import Settings
from app.errors import ServiceError
from app.adapters import ModelAdapter, run_adapter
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


def test_corrupt_task_cache_recovers_idempotency_from_backup(tmp_path):
    manager = TaskManager(tmp_path, 1)
    task = asyncio.run(
        manager.submit(
            "project-1",
            "music_analysis",
            lambda _progress: {"ok": True},
            idempotency_key="local-task-recover",
        )
    )
    asyncio.run(wait_terminal(manager, task.id))
    asyncio.run(manager.shutdown())
    assert (tmp_path / "tasks.json.bak").is_file()

    (tmp_path / "tasks.json").write_text("{broken", "utf-8")
    recovered = TaskManager(tmp_path, 1)
    restored = recovered.get(task.id)
    assert restored.idempotency_key == "local-task-recover"
    assert restored.status in {"failed", "completed"}
    replayed = asyncio.run(
        recovered.submit(
            "project-1",
            "music_analysis",
            lambda _progress: {"ok": False},
            idempotency_key="local-task-recover",
        )
    )
    assert replayed.id == task.id


def test_unrecoverable_task_cache_fails_closed_instead_of_dropping_idempotency(tmp_path):
    (tmp_path / "tasks.json").write_text("{broken", "utf-8")
    with pytest.raises(RuntimeError, match="任务缓存损坏"):
        TaskManager(tmp_path, 1)


def test_timeout_setting_comes_from_environment(monkeypatch):
    monkeypatch.setenv("MELODYSTORY_TASK_TIMEOUT_SECONDS", "18.5")
    assert Settings.from_env().task_timeout_seconds == pytest.approx(18.5)
    monkeypatch.setenv("MELODYSTORY_TASK_TIMEOUT_SECONDS", "0")
    with pytest.raises(ValueError, match="must be positive"):
        Settings.from_env()


def test_idempotency_key_returns_the_same_task_and_survives_reload(tmp_path):
    async def scenario():
        attempts = 0
        manager = TaskManager(tmp_path, 1, 2.0)

        async def work(progress):
            nonlocal attempts
            attempts += 1
            await progress(40, "working", "执行一次")
            return {"attempt": attempts}

        first = await manager.submit(
            "project-1",
            "image_generation",
            work,
            idempotency_key="local-task-1",
        )
        completed = await wait_terminal(manager, first.id)
        replay = await manager.submit(
            "project-1",
            "image_generation",
            work,
            idempotency_key="local-task-1",
        )
        with pytest.raises(ServiceError) as conflict:
            await manager.submit(
                "project-2",
                "image_generation",
                work,
                idempotency_key="local-task-1",
            )
        await manager.shutdown()
        return first, completed, replay, attempts, conflict.value

    first, completed, replay, attempts, conflict = asyncio.run(scenario())
    assert completed.status == "completed"
    assert replay.id == first.id
    assert attempts == 1
    assert conflict.code == "TASK_CONFLICT"
    reloaded = TaskManager(tmp_path, 1, 2.0)
    assert reloaded.get(first.id).idempotency_key == "local-task-1"


def test_cancel_fails_loudly_when_adapter_cannot_confirm_provider_stop(tmp_path):
    class StuckAdapter(ModelAdapter):
        model_id = "fake"
        model_type = "image"

        def __init__(self):
            self.submitted = asyncio.Event()
            self.cancel_attempts = 0

        async def get_capabilities(self):
            return {}

        async def submit(self, request):
            self.submitted.set()
            return {"task_id": "provider-1", "status": "queued"}

        async def get_status(self, task_id):
            return {"task_id": task_id, "status": "running", "progress": 30}

        async def cancel(self, task_id):
            self.cancel_attempts += 1
            return False

    async def scenario():
        adapter = StuckAdapter()
        manager = TaskManager(tmp_path, 1, 2.0)

        async def work(progress):
            return await run_adapter(adapter, {"prompt": "test"}, progress)

        task = await manager.submit("project-1", "image_generation", work)
        await asyncio.wait_for(adapter.submitted.wait(), timeout=1)
        while task.status != "running":
            await asyncio.sleep(0.005)
        try:
            await manager.cancel(task.id)
            raise AssertionError("cancel should have reported the provider failure")
        except ServiceError as error:
            result = manager.get(task.id)
            return error, result, adapter.cancel_attempts
        finally:
            await manager.shutdown()

    error, result, attempts = asyncio.run(scenario())
    assert error.code == "TASK_CANCEL_FAILED"
    assert result.status == "failed"
    assert result.error["code"] == "TASK_CANCEL_FAILED"
    assert attempts == 1


def test_timeout_keeps_stable_timeout_code_when_provider_stop_cannot_be_confirmed(tmp_path):
    class StuckTimeoutAdapter(ModelAdapter):
        model_id = "timeout-fake"
        model_type = "image"

        def __init__(self):
            self.submitted = asyncio.Event()
            self.cancel_attempts = 0

        async def get_capabilities(self):
            return {}

        async def submit(self, request):
            self.submitted.set()
            return {"task_id": "provider-timeout", "status": "queued"}

        async def get_status(self, task_id):
            return {"task_id": task_id, "status": "running", "progress": 30}

        async def cancel(self, task_id):
            self.cancel_attempts += 1
            return False

    async def scenario():
        adapter = StuckTimeoutAdapter()
        manager = TaskManager(tmp_path, 1, 0.03)

        async def work(progress):
            return await run_adapter(adapter, {"prompt": "test"}, progress)

        task = await manager.submit("project-1", "image_generation", work)
        await asyncio.wait_for(adapter.submitted.wait(), timeout=1)
        finished = await wait_terminal(manager, task.id)
        await manager.shutdown()
        return finished, adapter.cancel_attempts

    finished, attempts = asyncio.run(scenario())
    assert finished.status == "failed"
    assert finished.stage == "timeout"
    assert finished.error["code"] == "TASK_TIMEOUT"
    assert finished.error["details"]["cancellation_confirmed"] is False
    assert finished.error["details"]["timeout_seconds"] == pytest.approx(0.03)
    assert attempts >= 1
