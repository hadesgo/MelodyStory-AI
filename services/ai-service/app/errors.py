from __future__ import annotations


class ServiceError(Exception):
    def __init__(self, code: str, message: str, status_code: int = 400, details=None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.details = details or {}


class TaskConflict(ServiceError):
    def __init__(self, message: str):
        super().__init__("TASK_CONFLICT", message, 409)


class TaskCancelled(ServiceError):
    def __init__(self) -> None:
        super().__init__("TASK_CANCELLED", "任务已取消", 409)
