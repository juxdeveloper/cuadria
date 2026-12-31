"""Strict sliding-window rate limiter for Gemini Embedding 2 (100 RPM / 30K TPM / 1K RPD)."""

from __future__ import annotations

from collections import deque
from datetime import datetime, timezone
import json
import time
from typing import Callable

from ragdata.paths import STATE_PATH, ensure_dirs

# Cloudflare Workers AI @cf/qwen/qwen3-embedding-0.6b (real list batching)
DEFAULT_RPM = 1000
DEFAULT_TPM = 1_000_000
DEFAULT_RPD = 50_000


def estimate_tokens(text: str) -> int:
    # Spanish text averages ~3.8 chars/token; conservative 3.5 for rate-limit safety
    return max(1, int(len(text) / 3.5) + 1)


def _today_utc() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


class EmbeddingRateLimiter:
    """Thread-safe / single-process sliding-window RPM + TPM + persisted daily RPD limiter."""

    def __init__(
        self,
        rpm: int = DEFAULT_RPM,
        tpm: int = DEFAULT_TPM,
        rpd: int = DEFAULT_RPD,
    ) -> None:
        self.rpm = rpm
        self.tpm = tpm
        self.rpd = rpd
        self._req_window: deque[tuple[float, int]] = deque()
        self._tok_window: deque[tuple[float, int]] = deque()
        self._day = _today_utc()
        self._daily_reqs = 0
        self._daily_tokens = 0
        self._load_daily_state()

    def _load_daily_state(self) -> None:
        try:
            if STATE_PATH.exists():
                data = json.loads(STATE_PATH.read_text(encoding="utf-8"))
                if data.get("day") == self._day:
                    self._daily_reqs = int(data.get("daily_reqs", 0))
                    self._daily_tokens = int(data.get("daily_tokens", 0))
        except Exception:
            pass

    def _persist_state(self, extra: dict | None = None) -> None:
        ensure_dirs()
        payload = {
            "day": self._day,
            "daily_reqs": self._daily_reqs,
            "daily_tokens": self._daily_tokens,
            "rpm_limit": self.rpm,
            "tpm_limit": self.tpm,
            "rpd_limit": self.rpd,
            "rpm_current": sum(n for _, n in self._req_window),
            "tpm_current": sum(t for _, t in self._tok_window),
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        if extra:
            payload.update(extra)
        STATE_PATH.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")

    def _prune(self, now: float) -> None:
        today = _today_utc()
        if today != self._day:
            self._day = today
            self._daily_reqs = 0
            self._daily_tokens = 0
        cutoff = now - 60.0
        while self._req_window and self._req_window[0][0] <= cutoff:
            self._req_window.popleft()
        while self._tok_window and self._tok_window[0][0] <= cutoff:
            self._tok_window.popleft()

    def acquire(
        self,
        tokens: int,
        items: int = 1,
        should_stop: Callable[[], bool] | None = None,
    ) -> bool:
        """Block until 1 batched HTTP request costing `tokens` fits inside RPM/TPM/RPD."""
        while True:
            if should_stop and should_stop():
                return False
            now = time.monotonic()
            self._prune(now)

            if self._daily_reqs >= self.rpd:
                self._persist_state({"paused_reason": "rpd_exhausted"})
                return False

            used_reqs = sum(n for _, n in self._req_window)
            used_tok = sum(t for _, t in self._tok_window)
            req_ok = (used_reqs + 1 <= self.rpm) or (len(self._req_window) == 0)
            tok_ok = (used_tok + tokens <= self.tpm) or (len(self._tok_window) == 0)

            if req_ok and tok_ok:
                self._req_window.append((now, 1))
                self._tok_window.append((now, tokens))
                self._daily_reqs += 1
                self._daily_tokens += tokens
                return True

            sleep_s = 0.5
            if not req_ok and self._req_window:
                sleep_s = max(sleep_s, 60.0 - (now - self._req_window[0][0]) + 0.25)
            if not tok_ok and self._tok_window:
                sleep_s = max(sleep_s, 60.0 - (now - self._tok_window[0][0]) + 0.25)
            time.sleep(min(sleep_s, 2.0))

    def snapshot(self, extra: dict | None = None) -> None:
        self._prune(time.monotonic())
        self._persist_state(extra)
