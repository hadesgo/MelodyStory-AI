from __future__ import annotations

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

    @classmethod
    def from_env(cls) -> "Settings":
        return cls(
            session_token=os.getenv("MELODYSTORY_SERVICE_TOKEN") or None,
            state_dir=Path(os.getenv("MELODYSTORY_STATE_DIR", ".runtime")).resolve(),
            ffmpeg=os.getenv("MELODYSTORY_FFMPEG", "ffmpeg"),
            ffprobe=os.getenv("MELODYSTORY_FFPROBE", "ffprobe"),
            max_workers=max(1, int(os.getenv("MELODYSTORY_MAX_WORKERS", "2"))),
        )
