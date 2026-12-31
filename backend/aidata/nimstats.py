"""Lightweight cached client for https://nimstats.aathil.com/api/fleet/reliability."""

from __future__ import annotations

import logging
import threading
import time
from typing import Any

import httpx

logger = logging.getLogger("aidata.nimstats")

NIMSTATS_RELIABILITY_URL = "https://nimstats.aathil.com/api/fleet/reliability"
DEFAULT_TTL_SECONDS = 600.0  # Matches nimstats probe cadence (~10 min)
HEALTHY_SPREAD_PCT = 20.0    # Rotate among models within 20 points of the best uptime
MIN_HEALTHY_UPTIME = 40.0    # Ignore dead/near-zero models whenever a healthier one exists


class NimStatsClient:
    """Thread-safe cached health ranker restricted strictly to caller-configured models."""

    def __init__(
        self,
        url: str = NIMSTATS_RELIABILITY_URL,
        ttl_seconds: float = DEFAULT_TTL_SECONDS,
        timeout_seconds: float = 8.0,
    ) -> None:
        self.url = url
        self.ttl_seconds = ttl_seconds
        self.timeout_seconds = timeout_seconds
        self._lock = threading.Lock()
        self._fetched_at: float = 0.0
        self._metrics: dict[str, tuple[float, float, float]] = {}

    def _parse_metrics(self, payload: dict[str, Any]) -> dict[str, tuple[float, float, float]]:
        """Map `model_id -> (d1_uptime, latest_day_uptime, d7_uptime)`."""
        out: dict[str, tuple[float, float, float]] = {}
        for item in payload.get("models") or []:
            if not isinstance(item, dict) or not item.get("id"):
                continue
            mid = str(item["id"])
            sla = item.get("sla") if isinstance(item.get("sla"), dict) else {}
            d1 = float((sla.get("d1") or {}).get("uptime") or 0.0)
            d7 = float((sla.get("d7") or {}).get("uptime") or 0.0)
            days = item.get("days") if isinstance(item.get("days"), list) else []
            latest_day = float(days[-1].get("uptime") or 0.0) if days and isinstance(days[-1], dict) else d1
            out[mid] = (d1, latest_day, d7)
        return out

    def refresh_if_stale(self, *, force: bool = False) -> dict[str, tuple[float, float, float]]:
        now = time.monotonic()
        with self._lock:
            if not force and self._metrics and (now - self._fetched_at) < self.ttl_seconds:
                return dict(self._metrics)
        try:
            with httpx.Client(timeout=self.timeout_seconds) as client:
                resp = client.get(self.url)
                resp.raise_for_status()
                parsed = self._parse_metrics(resp.json())
        except Exception as exc:
            logger.debug("nimstats fetch failed (%s); keeping cached/fallback order.", exc)
            with self._lock:
                return dict(self._metrics)

        with self._lock:
            self._metrics = parsed
            self._fetched_at = now
        return dict(parsed)

    def rank_models(self, allowed_models: tuple[str, ...] | list[str]) -> list[tuple[str, float]]:
        """Rank ONLY `allowed_models` by `(d1, latest_day, d7)` uptime descending."""
        pool = list(allowed_models)
        if not pool:
            return []
        metrics = self.refresh_if_stale()
        if not metrics:
            return [(m, -1.0) for m in pool]

        ranked = sorted(
            enumerate(pool),
            key=lambda pair: (
                metrics.get(pair[1], (-1.0, -1.0, -1.0)),
                -pair[0],  # preserve configured priority on ties
            ),
            reverse=True,
        )
        return [(m, metrics.get(m, (-1.0, -1.0, -1.0))[0]) for _, m in ranked]

    def healthy_candidates(self, allowed_models: tuple[str, ...] | list[str]) -> list[str]:
        """Return the subset of `allowed_models` that are most available right now."""
        ranked = self.rank_models(allowed_models)
        if not ranked:
            return []
        top_model, top_uptime = ranked[0]
        if top_uptime < 0:
            # No live nimstats data available -> fall back to full configured list
            return list(allowed_models)
        if top_uptime < MIN_HEALTHY_UPTIME:
            # Every model is degraded -> always pick the single best available one
            return [top_model]
        threshold = max(MIN_HEALTHY_UPTIME, top_uptime - HEALTHY_SPREAD_PCT)
        healthy = [m for m, u in ranked if u >= threshold]
        return healthy if healthy else [top_model]


_DEFAULT_CLIENT = NimStatsClient()


def rank_nim_models(allowed_models: tuple[str, ...] | list[str]) -> list[tuple[str, float]]:
    """Rank configured NVIDIA NIM models using cached nimstats health data."""
    return _DEFAULT_CLIENT.rank_models(allowed_models)


def get_healthy_nim_models(allowed_models: tuple[str, ...] | list[str]) -> list[str]:
    """Return the most available subset strictly from `allowed_models`."""
    return _DEFAULT_CLIENT.healthy_candidates(allowed_models)
