"""Filesystem paths for the ragdata daemon."""

from __future__ import annotations

from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
RAGDATA_DIR = PROJECT_ROOT / ".ragdata"
PID_PATH = RAGDATA_DIR / "daemon.pid"
STATE_PATH = RAGDATA_DIR / "state.json"
LOG_PATH = RAGDATA_DIR / "daemon.log"
STOP_FLAG_PATH = RAGDATA_DIR / "stop.flag"


def ensure_dirs() -> None:
    RAGDATA_DIR.mkdir(parents=True, exist_ok=True)
