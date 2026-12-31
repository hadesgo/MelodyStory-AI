from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from fastapi import Request
from fastapi.responses import JSONResponse


def utc_now() -> str:
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


def new_id() -> str:
    return str(uuid4())


async def terminate_process(process: asyncio.subprocess.Process) -> None:
    """Stop a child process when a task is cancelled or times out."""
    if process.returncode is not None:
        return
    try:
        process.kill()
    except ProcessLookupError:
        pass
    try:
        await process.wait()
    except ProcessLookupError:
        pass


def request_id(request: Request | None = None) -> str:
    if request is not None:
        return request.headers.get("X-Request-Id") or new_id()
    return new_id()


def ok(data: Any, request: Request | None = None) -> dict[str, Any]:
    return {
        "success": True,
        "request_id": request_id(request),
        "data": data,
        "error": None,
    }


def fail(request: Request, code: str, message: str, details: dict | None = None, status_code: int = 400) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content={
            "success": False,
            "request_id": request_id(request),
            "data": None,
            "error": {"code": code, "message": message, "details": details or {}},
        },
    )
