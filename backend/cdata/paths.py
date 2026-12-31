"""Filesystem paths for the cdata daemon runtime state and logs."""

from __future__ import annotations

from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
RUNTIME_DIR = PROJECT_ROOT / ".cdata"
LOGS_DIR = RUNTIME_DIR / "logs"
PID_FILE = RUNTIME_DIR / "daemon.pid"
SOCKET_PATH = RUNTIME_DIR / "daemon.sock"
DAEMON_LOG = LOGS_DIR / "daemon.log"


def ensure_runtime_dirs() -> None:
    """Create `.cdata/` and `.cdata/logs/` if missing."""
    LOGS_DIR.mkdir(parents=True, exist_ok=True)


def task_log_path(task_id: int, task_key: str) -> Path:
    """Return deterministic log file path for a task execution."""
    ensure_runtime_dirs()
    safe_key = task_key.replace("/", "_")
    return LOGS_DIR / f"task_{task_id}_{safe_key}.log"
