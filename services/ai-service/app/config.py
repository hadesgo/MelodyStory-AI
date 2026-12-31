from __future__ import annotations

import math
import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Settings:
    session_token: str | None
    state_dir: Path
    ffmpeg: str
    ffprobe: str
    max_workers: int
    task_timeout_seconds: float = 1800.0

    @classmethod
    def from_env(cls) -> "Settings":
        task_timeout_seconds = float(os.getenv("MELODYSTORY_TASK_TIMEOUT_SECONDS", "1800"))
        if not math.isfinite(task_timeout_seconds) or task_timeout_seconds <= 0:
            raise ValueError("MELODYSTORY_TASK_TIMEOUT_SECONDS must be positive")
        return cls(
            session_token=os.getenv("MELODYSTORY_SERVICE_TOKEN") or None,
            state_dir=Path(os.getenv("MELODYSTORY_STATE_DIR", ".runtime")).resolve(),
            ffmpeg=os.getenv("MELODYSTORY_FFMPEG", "ffmpeg"),
            ffprobe=os.getenv("MELODYSTORY_FFPROBE", "ffprobe"),
            max_workers=max(1, int(os.getenv("MELODYSTORY_MAX_WORKERS", "2"))),
            task_timeout_seconds=task_timeout_seconds,
        )
