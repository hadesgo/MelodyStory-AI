from __future__ import annotations

import asyncio
import inspect
import json
import math
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable

from .errors import ServiceError, TaskCancelled, TaskConflict
from .protocol import new_id, utc_now


@dataclass
class TaskRecord:
    id: str
    project_id: str | None
    task_type: str
    status: str = "created"
    progress: float = 0.0
    stage: str = "created"
    message: str = ""
    result: Any | None = None
    error: dict[str, Any] | None = None
    retry_count: int = 0
    timeout_seconds: float = 1800.0
    logs: list[dict[str, Any]] = field(default_factory=list)
    created_at: str = field(default_factory=utc_now)
    started_at: str | None = None
    finished_at: str | None = None

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


ProgressCallback = Callable[[float, str, str], Awaitable[None] | None]
TaskWork = Callable[[ProgressCallback], Awaitable[Any]]


class TaskManager:
    """Small persistent asyncio executor. The desktop database remains the source of truth."""

    def __init__(
        self,
        state_dir: Path,
        max_workers: int = 2,
        default_timeout_seconds: float = 1800.0,
    ):
        if not math.isfinite(default_timeout_seconds) or default_timeout_seconds <= 0:
            raise ValueError("default_timeout_seconds must be positive")
        self.state_dir = state_dir
        self.state_dir.mkdir(parents=True, exist_ok=True)
        self._path = self.state_dir / "tasks.json"
        self._tasks: dict[str, TaskRecord] = {}
        self._futures: dict[str, asyncio.Task[Any]] = {}
        self._work: dict[str, TaskWork] = {}
        self._semaphore = asyncio.Semaphore(max_workers)
        self._lock = asyncio.Lock()
        self._default_timeout_seconds = float(default_timeout_seconds)
        self._shutting_down = False
        self.on_change: Callable[[TaskRecord], None] | None = None
        self._load()

    def _load(self) -> None:
        if not self._path.exists():
            return
        try:
            records = json.loads(self._path.read_text("utf-8"))
            for raw in records:
                record = TaskRecord(**raw)
                if record.status in {"queued", "running"}:
                    record.status, record.stage, record.message = "failed", "interrupted", "服务重启，任务等待重试"
                    record.error = {"code": "TASK_INTERRUPTED", "message": record.message}
                self._tasks[record.id] = record
        except (OSError, ValueError, TypeError):
            # A damaged state cache must never prevent the service from starting.
            self._tasks = {}

    def _save(self) -> None:
        temporary = self._path.with_suffix(".tmp")
        temporary.write_text(json.dumps([task.as_dict() for task in self._tasks.values()], ensure_ascii=False, indent=2), "utf-8")
        temporary.replace(self._path)

    def _log(self, task: TaskRecord, level: str, message: str) -> None:
        task.logs.append(
            {
                "id": new_id(),
                "level": level,
                "message": message,
                "stage": task.stage,
                "progress": task.progress,
                "created_at": utc_now(),
            }
        )
        if len(task.logs) > 200:
            task.logs = task.logs[-200:]

    async def submit(
        self,
        project_id: str | None,
        task_type: str,
        work: TaskWork,
        *,
        retry_count: int = 0,
        timeout_seconds: float | None = None,
        retry_of: str | None = None,
    ) -> TaskRecord:
        timeout = self._default_timeout_seconds if timeout_seconds is None else float(timeout_seconds)
        if not math.isfinite(timeout) or timeout <= 0:
            raise ValueError("timeout_seconds must be positive")
        task = TaskRecord(
            id=new_id(),
            project_id=project_id,
            task_type=task_type,
            status="queued",
            stage="queued",
            message="任务已进入队列",
            retry_count=retry_count,
            timeout_seconds=timeout,
        )
        self._log(task, "info", f"由任务 {retry_of} 重试创建" if retry_of else "任务已创建并加入队列")
        async with self._lock:
            self._tasks[task.id] = task
            self._work[task.id] = work
            self._save()
            self._notify(task)
        self._futures[task.id] = asyncio.create_task(self._execute(task.id, work))
        return task

    async def _execute(self, task_id: str, work: TaskWork) -> None:
        task = self._tasks[task_id]
        async with self._semaphore:
            if task.status == "cancelled":
                return
            task.status, task.stage, task.started_at = "running", "starting", utc_now()
            task.message = "正在执行"
            self._log(task, "info", "任务开始执行")
            self._save()
            self._notify(task)

            async def progress(value: float, stage: str, message: str) -> None:
                if task.status != "running":
                    return
                previous_stage, previous_bucket = task.stage, int(task.progress // 10)
                task.progress, task.stage, task.message = round(max(0, min(100, value)), 2), stage, message
                if stage != previous_stage or int(task.progress // 10) > previous_bucket:
                    self._log(task, "info", f"{message}（{task.progress:.0f}%）")
                self._save()
                self._notify(task)

            try:
                maybe = work(progress)
                if inspect.isawaitable(maybe):
                    result = await asyncio.wait_for(maybe, timeout=task.timeout_seconds)
                else:
                    result = maybe
                if task.status == "cancelled":
                    return
                task.result, task.progress, task.status, task.stage = result, 100.0, "completed", "completed"
                task.message, task.finished_at = "任务完成", utc_now()
                self._log(task, "info", "任务完成，结果已生成")
            except TimeoutError:
                task.status, task.stage = "failed", "timeout"
                message = f"任务执行超过 {task.timeout_seconds:g} 秒，已终止"
                task.error = {"code": "TASK_TIMEOUT", "message": message, "details": {"timeout_seconds": task.timeout_seconds}}
                task.message, task.finished_at = message, utc_now()
                self._log(task, "error", message)
            except asyncio.CancelledError:
                if self._shutting_down and task.status == "running":
                    task.status, task.stage = "failed", "interrupted"
                    message = "服务关闭，任务等待重试"
                    task.error = {"code": "TASK_INTERRUPTED", "message": message}
                    task.message, task.finished_at = message, utc_now()
                    self._log(task, "error", message)
                elif task.status != "cancelled":
                    task.status, task.stage, task.message = "cancelled", "cancelled", "任务已取消"
                    task.finished_at = utc_now()
                    self._log(task, "info", "任务已取消")
            except ServiceError as exc:
                task.status, task.stage = "failed", "failed"
                task.error = {"code": exc.code, "message": exc.message, "details": exc.details}
                task.message, task.finished_at = exc.message, utc_now()
                self._log(task, "error", f"{exc.code}: {exc.message}")
            except Exception as exc:  # defensive boundary around adapter output
                task.status, task.stage = "failed", "failed"
                task.error = {"code": "INTERNAL_ERROR", "message": str(exc)}
                task.message, task.finished_at = str(exc), utc_now()
                self._log(task, "error", str(exc))
            finally:
                self._save()
                self._notify(task)

    def _notify(self, task: TaskRecord) -> None:
        if self.on_change is not None:
            try:
                self.on_change(task)
            except Exception:
                pass

    def get(self, task_id: str) -> TaskRecord:
        task = self._tasks.get(task_id)
        if not task:
            raise ServiceError("TASK_NOT_FOUND", "任务不存在", 404)
        return task

    def list(self, project_id: str | None = None, status: str | None = None, task_type: str | None = None) -> list[TaskRecord]:
        values = list(reversed(self._tasks.values()))
        if project_id:
            values = [task for task in values if task.project_id == project_id]
        if status:
            values = [task for task in values if task.status == status]
        if task_type:
            values = [task for task in values if task.task_type == task_type]
        return values

    async def cancel(self, task_id: str) -> TaskRecord:
        task = self.get(task_id)
        if task.status not in {"created", "queued", "running"}:
            raise TaskConflict(f"任务处于 {task.status}，无法取消")
        task.status, task.stage, task.message, task.finished_at = "cancelled", "cancelled", "任务已取消", utc_now()
        self._log(task, "info", "收到取消请求")
        future = self._futures.get(task_id)
        if future and not future.done():
            future.cancel()
        self._save()
        self._notify(task)
        return task

    async def retry(self, task_id: str) -> TaskRecord:
        previous = self.get(task_id)
        if previous.status not in {"failed", "cancelled"}:
            raise TaskConflict(f"任务处于 {previous.status}，无需重试")
        work = self._work.get(task_id)
        if work is None:
            raise TaskConflict("原任务执行上下文已失效，请由桌面端重新创建")
        task = await self.submit(
            previous.project_id,
            previous.task_type,
            work,
            retry_count=previous.retry_count + 1,
            timeout_seconds=previous.timeout_seconds,
            retry_of=previous.id,
        )
        return task

    async def shutdown(self) -> None:
        self._shutting_down = True
        interrupted: list[TaskRecord] = []
        futures: list[asyncio.Task[Any]] = []
        for task_id, future in self._futures.items():
            if future.done():
                continue
            task = self._tasks.get(task_id)
            if task and task.status == "queued":
                task.status, task.stage = "failed", "interrupted"
                message = "服务关闭，任务等待重试"
                task.error = {"code": "TASK_INTERRUPTED", "message": message}
                task.message, task.finished_at = message, utc_now()
                self._log(task, "error", message)
                interrupted.append(task)
            future.cancel()
            futures.append(future)
        if futures:
            await asyncio.gather(*futures, return_exceptions=True)
        if interrupted:
            self._save()
            for task in interrupted:
                self._notify(task)
        self._shutting_down = False
