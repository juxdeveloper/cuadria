"""Isolated subprocess worker for executing a single `ops.aidata_jobs` batch job.

Supports two execution modes:
1. **True Parallel Multi-Provider Mode (default when no `--model` override is set):**
   Reads all *enabled* providers from Bifrost (`BifrostAdmin.get_status`), spawns one
   rate-paced async consumer per provider pulling from a shared `asyncio.Queue`,
   and tracks per-provider cooldowns + automatic re-queueing on transient failures
   or timeouts. Every enabled provider runs simultaneously up to its safe free-tier RPM.
2. **Single-Model Mode (when `--model` override is provided):**
   Uses the specified Bifrost model / router alias with a single bounded semaphore.
"""

from __future__ import annotations

import argparse
import asyncio
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timezone
import json
import logging
import os
import signal
import time
from typing import Any

from aidata.bifrost_admin import BifrostAdmin
from aidata.nimstats import get_healthy_nim_models
from aidata.store import AIDataStore, merge_provider_stats
from chronos_ai.bifrost_client import BifrostAuthError, BifrostClient, BifrostError
from chronos_ai.config import AISettings, configure_logging
from chronos_ai.db import AIDatabase
from chronos_ai.pipeline import process_one_professor
from chronos_ai.prompt import PROMPT_VERSION

logger = logging.getLogger("aidata.worker")


@dataclass
class ProviderSlot:
    """Runtime pacing, cooldown, and telemetry state for one enabled provider."""

    provider: str
    model: str
    bifrost_model: str
    priority: int
    rpm_limit: int
    min_interval_s: float
    worker_concurrency: int
    max_input_tokens: int | None
    models: tuple[str, ...] = ()
    daily_req_remaining: int | None = None
    daily_tok_remaining: int | None = None
    # Dynamic runtime state
    model_index: int = 0
    cooldown_until: float = 0.0
    consecutive_errors: int = 0
    last_dispatch_ts: float = 0.0
    pace_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    saved: int = 0
    skipped: int = 0
    failed: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0
    exhausted: bool = False

    def next_model(self) -> tuple[str, str]:
        """Return next `(model, bifrost_model)`, health-filtered via nimstats for `nvidia-nim`."""
        pool = self.models if self.models else (self.model,)
        if self.provider == "nvidia-nim" and len(pool) > 1:
            healthy = get_healthy_nim_models(pool)
            if healthy:
                pool = tuple(healthy)
        idx = self.model_index % len(pool)
        self.model_index = (idx + 1) % len(pool)
        chosen = pool[idx]
        return chosen, f"{self.provider}/{chosen}"

    def register_success(self, *, prompt_tok: int, comp_tok: int) -> None:
        self.consecutive_errors = 0
        self.cooldown_until = 0.0
        self.prompt_tokens += prompt_tok
        self.completion_tokens += comp_tok
        if self.daily_req_remaining is not None:
            self.daily_req_remaining = max(0, self.daily_req_remaining - 1)
        if self.daily_tok_remaining is not None:
            self.daily_tok_remaining = max(0, self.daily_tok_remaining - (prompt_tok + comp_tok))
        if (self.daily_req_remaining is not None and self.daily_req_remaining <= 0) or (
            self.daily_tok_remaining is not None and self.daily_tok_remaining <= 0
        ):
            self.exhausted = True
            self.cooldown_until = time.monotonic() + 600.0

    def register_error(self, error_text: str, *, now: float | None = None) -> float:
        """Put provider into exponential cooldown; returns cooldown duration in seconds."""
        t = time.monotonic() if now is None else now
        self.consecutive_errors += 1
        lower = error_text.lower()
        if "429" in lower or "rate limit" in lower or "quota" in lower or "itpm" in lower:
            base = 20.0
        elif "timeout" in lower or "timed out" in lower or "401" in lower or "unauthorized" in lower:
            base = 45.0
        else:
            base = 15.0
        delay = min(300.0, base * (2 ** min(self.consecutive_errors - 1, 3)))
        self.cooldown_until = max(self.cooldown_until, t + delay)
        return delay

    def is_available(self, *, now: float | None = None) -> bool:
        t = time.monotonic() if now is None else now
        return (not self.exhausted) and (t >= self.cooldown_until)

    def to_stats_dict(self) -> dict[str, Any]:
        return {
            "provider": self.provider,
            "model": self.model,
            "priority": self.priority,
            "rpm_limit": self.rpm_limit,
            "concurrency": self.worker_concurrency,
            "saved": self.saved,
            "skipped": self.skipped,
            "failed": self.failed,
            "prompt_tokens": self.prompt_tokens,
            "completion_tokens": self.completion_tokens,
            "exhausted": self.exhausted,
        }


def build_provider_slots(
    router_status: dict[str, Any],
    *,
    requested_concurrency: int,
    global_max_input_tokens: int | None,
) -> list[ProviderSlot]:
    """Build paced `ProviderSlot` objects for every enabled, non-exhausted provider."""
    slots: list[ProviderSlot] = []
    # Exact per-provider free-tier safe concurrency (prevents 429 "1 call at a time" cooldown thrashing)
    prov_conc_cap = {
        "ifm": max(1, min(requested_concurrency, 2)),         # 2 rotating IFM free-tier API keys (1 in-flight per key)
        "gonkabroker": max(1, min(requested_concurrency, 2)), # 600 RPM, 1M tokens/month
        "radeon": max(1, min(requested_concurrency, 6)),      # 60 RPM, $5/day budget (paced at 1.05s interval)
        "orcarouter": max(1, min(requested_concurrency, 2)),  # Free tier (10 RPM / 50 RPD unfunded)
        "tokenrouter": 1,                                     # Conservative safe concurrency (~8 RPM free promo)
        "axforge": 1,                                        # Free plan enforces "1 call at a time"
        "vaaya": max(1, min(requested_concurrency, 2)),      # 30 RPM, 200k TPD
        "nvidia-nim": max(1, min(requested_concurrency, 2)), # ~35 RPM across rotating models
        "gemini": max(1, min(requested_concurrency, 2)),     # 14 RPM, 240k TPM
        "groq": 1,                                           # 10 RPM, 7k ITPM (bursting causes 413/429)
    }
    prov_tok_cap = {
        "groq": 5600,  # Keep safely under Groq's 7,000 ITPM on-demand ceiling
    }

    for p in router_status.get("providers") or []:
        if not p.get("enabled"):
            continue
        prov = str(p["provider"])
        rpm = max(1, int(p.get("short_req_max") or 10))
        d_req_rem: int | None = None
        if p.get("daily_req_max") is not None:
            d_req_rem = max(0, int(p["daily_req_max"]) - int(p.get("daily_req_used") or 0))
        d_tok_rem: int | None = None
        if p.get("daily_tok_max") is not None:
            d_tok_rem = max(0, int(p["daily_tok_max"]) - int(p.get("daily_tok_used") or 0))

        is_exhausted = (d_req_rem is not None and d_req_rem <= 0) or (
            d_tok_rem is not None and d_tok_rem <= 0
        )
        if is_exhausted:
            logger.info(
                "Provider %s currently daily-exhausted (req_rem=%s tok_rem=%s); keeping in pool for automatic quota-reset recovery.",
                prov,
                d_req_rem,
                d_tok_rem,
            )

        # Add 5% safety cushion to RPM pacing interval
        min_interval = (60.0 / rpm) * 1.05
        cap_tok = prov_tok_cap.get(prov)
        if cap_tok is not None and global_max_input_tokens is not None:
            eff_tok = min(global_max_input_tokens, cap_tok)
        elif cap_tok is not None:
            eff_tok = cap_tok
        else:
            eff_tok = global_max_input_tokens

        raw_models = p.get("models")
        model_tuple = tuple(str(m) for m in raw_models) if isinstance(raw_models, list) and raw_models else (str(p["model"]),)

        slots.append(
            ProviderSlot(
                provider=prov,
                model=str(p["model"]),
                bifrost_model=str(p["bifrost_model"]),
                models=model_tuple,
                priority=int(p.get("priority") or 99),
                rpm_limit=rpm,
                min_interval_s=round(min_interval, 3),
                worker_concurrency=prov_conc_cap.get(prov, 1),
                max_input_tokens=eff_tok,
                daily_req_remaining=d_req_rem,
                daily_tok_remaining=d_tok_rem,
                exhausted=is_exhausted,
                cooldown_until=(time.monotonic() + 600.0) if is_exhausted else 0.0,
            )
        )

    slots.sort(key=lambda s: s.priority)
    return slots


def _update_job_metadata(store: AIDataStore, job_id: int, metadata: dict[str, Any]) -> None:
    with store._pool.connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE ops.aidata_jobs SET metadata = COALESCE(metadata, '{}'::jsonb) || %s::jsonb, updated_at = now() WHERE id = %s",
                (json.dumps(metadata), job_id),
            )
        conn.commit()


def _model_matches(requested: str, resolved: str | None) -> bool:
    if not resolved:
        return True
    req_bare = (
        requested.split("/", 1)[1]
        if "/" in requested and requested.split("/", 1)[0] in ("ifm", "nvidia-nim", "groq", "gemini", "axforge", "vaaya", "gonkabroker", "orcarouter", "tokenrouter", "radeon")
        else requested
    )
    return req_bare.lower() == resolved.lower() or requested.lower() == resolved.lower()


async def _run_parallel_pool(
    *,
    job_id: int,
    candidate_ids: list[int],
    slots: list[ProviderSlot],
    db: AIDatabase,
    store: AIDataStore,
    base_settings: AISettings,
    force: bool,
    stop_flag: list[bool],
    history_offset: dict[str, Any] | None = None,
    run_started_at: str | None = None,
) -> tuple[int, int, int, int, int, int, str | None, str | None]:
    """Execute professors in parallel across all enabled provider slots."""
    off = history_offset or {}
    base_done = int(off.get("done") or 0)
    base_saved = int(off.get("saved") or 0)
    base_skipped = int(off.get("skipped") or 0)
    base_failed = int(off.get("failed") or 0)
    base_pt = int(off.get("prompt_tokens") or 0)
    base_ct = int(off.get("completion_tokens") or 0)
    base_fb = int(off.get("fallback_count") or 0)
    base_providers = off.get("providers") if isinstance(off.get("providers"), list) else []

    run_total = len(candidate_ids)
    total = base_done + run_total
    queue: asyncio.Queue[int] = asyncio.Queue()
    for iid in candidate_ids:
        queue.put_nowait(iid)

    attempts: dict[int, int] = defaultdict(int)
    max_attempts = max(2, len(slots) + 1)
    primary_provider = slots[0].provider if slots else None

    done = 0
    saved = 0
    skipped = 0
    failed = 0
    in_flight = 0
    prompt_tokens = 0
    completion_tokens = 0
    fallback_count = 0
    last_error: str | None = None
    auth_error: str | None = None
    lock = asyncio.Lock()

    logger.info(
        "Job %d parallel max-RPM pool active with %d provider(s): %s (base_done=%d remaining=%d)",
        job_id,
        len(slots),
        ", ".join(
            f"{s.provider}({s.rpm_limit}rpm,conc={s.worker_concurrency},max_tok={s.max_input_tokens})"
            for s in slots
        ),
        base_done,
        run_total,
    )

    def _persist_meta() -> None:
        cur_stats = [s.to_stats_dict() for s in slots]
        meta: dict[str, Any] = {
            "mode": "parallel_max_rpm",
            "providers": merge_provider_stats(base_providers, cur_stats),
            "run_providers": cur_stats,
        }
        if run_started_at:
            meta["run_started_at"] = run_started_at
        _update_job_metadata(store, job_id, meta)

    _persist_meta()

    async with BifrostClient(
        base_url=base_settings.bifrost_base_url,
        virtual_key=base_settings.bifrost_virtual_key,
        api_key=base_settings.bifrost_api_key,
        timeout_seconds=base_settings.timeout_seconds,
        max_retries=1,  # Fail fast on worker errors so other providers pick up the item immediately
        temperature=base_settings.temperature,
        reasoning_effort=base_settings.reasoning_effort,
    ) as client:

        async def _provider_worker(slot: ProviderSlot, worker_idx: int) -> None:
            nonlocal done, saved, skipped, failed, in_flight
            nonlocal prompt_tokens, completion_tokens, fallback_count
            nonlocal last_error, auth_error

            slot_settings = AISettings(
                database_url=base_settings.database_url,
                bifrost_base_url=base_settings.bifrost_base_url,
                bifrost_virtual_key=base_settings.bifrost_virtual_key,
                bifrost_api_key=base_settings.bifrost_api_key,
                model=slot.bifrost_model,
                max_reviews=base_settings.max_reviews,
                max_input_tokens=slot.max_input_tokens,
                concurrency=slot.worker_concurrency,
                timeout_seconds=base_settings.timeout_seconds,
                max_retries=1,
                temperature=base_settings.temperature,
                reasoning_effort=base_settings.reasoning_effort,
                log_level=base_settings.log_level,
            )

            while not stop_flag[0] and auth_error is None:
                now = time.monotonic()
                if slot.exhausted:
                    if queue.empty() and in_flight == 0:
                        return
                    if now < slot.cooldown_until:
                        await asyncio.sleep(min(2.0, slot.cooldown_until - now))
                        continue
                    # Re-check Bifrost live daily quota so reset/upgraded providers resume seamlessly
                    if worker_idx == 1:
                        try:
                            rs = await asyncio.to_thread(BifrostAdmin().get_status, store)
                            pinfo = next((x for x in (rs.get("providers") or []) if x.get("provider") == slot.provider), None)
                            if pinfo and pinfo.get("enabled"):
                                r_rem = (
                                    max(0, int(pinfo["daily_req_max"]) - int(pinfo.get("daily_req_used") or 0))
                                    if pinfo.get("daily_req_max") is not None
                                    else None
                                )
                                t_rem = (
                                    max(0, int(pinfo["daily_tok_max"]) - int(pinfo.get("daily_tok_used") or 0))
                                    if pinfo.get("daily_tok_max") is not None
                                    else None
                                )
                                if (r_rem is None or r_rem > 0) and (t_rem is None or t_rem > 0):
                                    slot.daily_req_remaining = r_rem
                                    slot.daily_tok_remaining = t_rem
                                    slot.exhausted = False
                                    slot.cooldown_until = 0.0
                                    slot.consecutive_errors = 0
                                    logger.info("Provider %s quota recovered (req_rem=%s tok_rem=%s); resuming automatically.", slot.provider, r_rem, t_rem)
                                    continue
                        except Exception as exc:
                            logger.debug("Quota re-check failed for %s: %s", slot.provider, exc)
                        slot.cooldown_until = time.monotonic() + 600.0
                    await asyncio.sleep(2.0)
                    continue
                if now < slot.cooldown_until:
                    if queue.empty() and in_flight == 0:
                        return
                    await asyncio.sleep(min(0.5, slot.cooldown_until - now))
                    continue

                try:
                    iid = queue.get_nowait()
                except asyncio.QueueEmpty:
                    if in_flight == 0:
                        return
                    await asyncio.sleep(0.25)
                    continue

                in_flight += 1

                # Enforce per-provider RPM spacing and rotate models inside this provider
                async with slot.pace_lock:
                    now2 = time.monotonic()
                    wait_s = slot.min_interval_s - (now2 - slot.last_dispatch_ts)
                    if wait_s > 0:
                        await asyncio.sleep(wait_s)
                    slot.last_dispatch_ts = time.monotonic()
                    chosen_model, chosen_bifrost_model = slot.next_model()

                if stop_flag[0] or auth_error is not None or slot.exhausted:
                    in_flight -= 1
                    queue.put_nowait(iid)
                    queue.task_done()
                    return

                req_settings = AISettings(
                    database_url=slot_settings.database_url,
                    bifrost_base_url=slot_settings.bifrost_base_url,
                    bifrost_virtual_key=slot_settings.bifrost_virtual_key,
                    bifrost_api_key=slot_settings.bifrost_api_key,
                    model=chosen_bifrost_model,
                    max_reviews=slot_settings.max_reviews,
                    max_input_tokens=slot_settings.max_input_tokens,
                    concurrency=slot_settings.concurrency,
                    timeout_seconds=slot_settings.timeout_seconds,
                    max_retries=slot_settings.max_retries,
                    temperature=slot_settings.temperature,
                    reasoning_effort=slot_settings.reasoning_effort,
                    log_level=slot_settings.log_level,
                )

                try:
                    outcome = await process_one_professor(
                        instructor_id=iid,
                        db=db,
                        client=client,
                        settings=req_settings,
                        force=force,
                        save_to_db=True,
                    )
                except BifrostAuthError as exc:
                    # Isolate 401/403 to this single provider slot so healthy providers keep running
                    slot.exhausted = True
                    slot.cooldown_until = time.monotonic() + 1800.0
                    slot.failed += 1
                    async with lock:
                        last_error = f"[{slot.provider}] {exc}"
                        logger.error(
                            "[%s#%d] Auth/permission error; pausing only this provider slot and re-queueing ID %d: %s",
                            slot.provider,
                            worker_idx,
                            iid,
                            str(exc)[:200],
                        )
                        queue.put_nowait(iid)
                        other_alive = any(not s.exhausted for s in slots if s is not slot)
                        if not other_alive:
                            auth_error = str(exc)
                    in_flight -= 1
                    queue.task_done()
                    return
                except BifrostError as exc:
                    err_msg = str(exc)
                    cooldown = slot.register_error(err_msg)
                    slot.failed += 1
                    async with lock:
                        attempts[iid] += 1
                        last_error = f"[{slot.provider}] {err_msg}"
                        # Always re-queue transient provider/rate-limit/schema errors inside the SAME job
                        # so every professor is saved without leaving failed rows or spawning retry jobs.
                        logger.warning(
                            "[%s#%d] ID %d retry (attempt %d), cooldown %.0fs, re-queued: %s",
                            slot.provider,
                            worker_idx,
                            iid,
                            attempts[iid],
                            cooldown,
                            err_msg[:180],
                        )
                        queue.put_nowait(iid)
                        await asyncio.to_thread(
                            store.update_job_progress,
                            job_id,
                            progress_done=base_done + done,
                            progress_total=total,
                            saved_count=base_saved + saved,
                            skipped_count=base_skipped + skipped,
                            failed_count=base_failed + failed,
                            prompt_tokens=base_pt + prompt_tokens,
                            completion_tokens=base_ct + completion_tokens,
                            fallback_count=base_fb + fallback_count,
                            current_item=f"{slot.provider}: ID {iid} retry #{attempts[iid]}",
                            last_error=last_error[:500],
                        )
                        await asyncio.to_thread(_persist_meta)
                    in_flight -= 1
                    queue.task_done()
                    continue
                except Exception as exc:
                    # Local non-provider error: fail this professor without cooling down the provider
                    err_msg = str(exc)
                    slot.failed += 1
                    async with lock:
                        done += 1
                        failed += 1
                        last_error = f"[local] {err_msg}"
                        logger.error("[%d/%d] [%s#%d] ID %d local error: %s", done, total, slot.provider, worker_idx, iid, err_msg)
                        await asyncio.to_thread(
                            store.record_failure,
                            instructor_id=iid,
                            job_id=job_id,
                            prompt_version=PROMPT_VERSION,
                            error=err_msg,
                        )
                        await asyncio.to_thread(
                            store.update_job_progress,
                            job_id,
                            progress_done=base_done + done,
                            progress_total=total,
                            saved_count=base_saved + saved,
                            skipped_count=base_skipped + skipped,
                            failed_count=base_failed + failed,
                            prompt_tokens=base_pt + prompt_tokens,
                            completion_tokens=base_ct + completion_tokens,
                            fallback_count=base_fb + fallback_count,
                            current_item=f"ID {iid} -> local error",
                            last_error=last_error[:500],
                        )
                        await asyncio.to_thread(_persist_meta)
                    in_flight -= 1
                    queue.task_done()
                    continue

                # Success path
                in_flight -= 1
                queue.task_done()
                if outcome.status == "saved":
                    slot.register_success(
                        prompt_tok=outcome.prompt_tokens,
                        comp_tok=outcome.completion_tokens,
                    )
                    slot.saved += 1
                elif outcome.status.startswith("skipped"):
                    slot.skipped += 1
                else:
                    slot.failed += 1

                async with lock:
                    done += 1
                    prompt_tokens += outcome.prompt_tokens
                    completion_tokens += outcome.completion_tokens
                    if outcome.status == "saved":
                        saved += 1
                        if primary_provider and outcome.provider and outcome.provider != primary_provider:
                            fallback_count += 1
                        await asyncio.to_thread(store.clear_failure, iid)
                    elif outcome.status.startswith("skipped"):
                        skipped += 1
                        await asyncio.to_thread(store.clear_failure, iid)
                    else:
                        failed += 1
                        last_error = outcome.error or outcome.status
                        await asyncio.to_thread(
                            store.record_failure,
                            instructor_id=iid,
                            job_id=job_id,
                            prompt_version=PROMPT_VERSION,
                            error=last_error,
                        )

                    label = (
                        f"{outcome.full_name} (ID {iid}) -> {outcome.status} "
                        f"[{outcome.provider or slot.provider}/{outcome.resolved_model or chosen_model}]"
                    )
                    logger.info(
                        "[%d/%d] [%s#%d] %s (tok=%d+%d)",
                        done,
                        total,
                        slot.provider,
                        worker_idx,
                        label,
                        outcome.prompt_tokens,
                        outcome.completion_tokens,
                    )
                    await asyncio.to_thread(
                        store.update_job_progress,
                        job_id,
                        progress_done=base_done + done,
                        progress_total=total,
                        saved_count=base_saved + saved,
                        skipped_count=base_skipped + skipped,
                        failed_count=base_failed + failed,
                        prompt_tokens=base_pt + prompt_tokens,
                        completion_tokens=base_ct + completion_tokens,
                        fallback_count=base_fb + fallback_count,
                        current_item=label,
                        last_error=last_error[:500] if last_error else None,
                    )
                    await asyncio.to_thread(_persist_meta)

        worker_tasks = [
            asyncio.create_task(_provider_worker(slot, idx))
            for slot in slots
            for idx in range(1, slot.worker_concurrency + 1)
        ]
        await asyncio.gather(*worker_tasks)

        # If all active workers returned early due to cooldown while items remain, drain once cooled
        while not stop_flag[0] and auth_error is None and not queue.empty():
            active = [s for s in slots if not s.exhausted]
            if not active:
                break
            next_ready = min(s.cooldown_until for s in active)
            sleep_s = max(0.5, min(5.0, next_ready - time.monotonic()))
            await asyncio.sleep(sleep_s)
            retry_tasks = [
                asyncio.create_task(_provider_worker(slot, idx))
                for slot in active
                for idx in range(1, slot.worker_concurrency + 1)
            ]
            await asyncio.gather(*retry_tasks)

    return done, saved, skipped, failed, prompt_tokens, completion_tokens, last_error, auth_error


async def _run_single_model_pool(
    *,
    job_id: int,
    candidate_ids: list[int],
    db: AIDatabase,
    store: AIDataStore,
    settings: AISettings,
    force: bool,
    stop_flag: list[bool],
    history_offset: dict[str, Any] | None = None,
) -> tuple[int, int, int, int, int, int, str | None, str | None]:
    """Legacy single-model bounded concurrency mode (when `--model` override is given)."""
    off = history_offset or {}
    base_done = int(off.get("done") or 0)
    base_saved = int(off.get("saved") or 0)
    base_skipped = int(off.get("skipped") or 0)
    base_failed = int(off.get("failed") or 0)
    base_pt = int(off.get("prompt_tokens") or 0)
    base_ct = int(off.get("completion_tokens") or 0)
    base_fb = int(off.get("fallback_count") or 0)
    total = base_done + len(candidate_ids)
    done = saved = skipped = failed = prompt_tokens = completion_tokens = fallback_count = 0
    last_error: str | None = None
    auth_error: str | None = None
    sem = asyncio.Semaphore(max(1, settings.concurrency))
    lock = asyncio.Lock()

    async with BifrostClient(
        base_url=settings.bifrost_base_url,
        virtual_key=settings.bifrost_virtual_key,
        api_key=settings.bifrost_api_key,
        timeout_seconds=settings.timeout_seconds,
        max_retries=settings.max_retries,
        temperature=settings.temperature,
        reasoning_effort=settings.reasoning_effort,
    ) as client:

        async def _run_one(iid: int) -> None:
            nonlocal done, saved, skipped, failed, prompt_tokens, completion_tokens
            nonlocal fallback_count, last_error, auth_error
            async with sem:
                if stop_flag[0] or auth_error is not None:
                    return
                try:
                    outcome = await process_one_professor(
                        instructor_id=iid,
                        db=db,
                        client=client,
                        settings=settings,
                        force=force,
                        save_to_db=True,
                    )
                    async with lock:
                        done += 1
                        prompt_tokens += outcome.prompt_tokens
                        completion_tokens += outcome.completion_tokens
                        if outcome.status == "saved":
                            saved += 1
                            if not _model_matches(settings.model, outcome.resolved_model):
                                fallback_count += 1
                            await asyncio.to_thread(store.clear_failure, iid)
                        elif outcome.status.startswith("skipped"):
                            skipped += 1
                            await asyncio.to_thread(store.clear_failure, iid)
                        else:
                            failed += 1
                            last_error = outcome.error or outcome.status
                            await asyncio.to_thread(
                                store.record_failure,
                                instructor_id=iid,
                                job_id=job_id,
                                prompt_version=PROMPT_VERSION,
                                error=last_error,
                            )
                        cur_label = f"{outcome.full_name} (ID {iid}) -> {outcome.status}"
                        await asyncio.to_thread(
                            store.update_job_progress,
                            job_id,
                            progress_done=base_done + done,
                            progress_total=total,
                            saved_count=base_saved + saved,
                            skipped_count=base_skipped + skipped,
                            failed_count=base_failed + failed,
                            prompt_tokens=base_pt + prompt_tokens,
                            completion_tokens=base_ct + completion_tokens,
                            fallback_count=base_fb + fallback_count,
                            current_item=cur_label,
                            last_error=last_error,
                        )
                except BifrostAuthError as exc:
                    async with lock:
                        auth_error = str(exc)
                        last_error = str(exc)
                        failed += 1
                        done += 1
                except (BifrostError, Exception) as exc:
                    async with lock:
                        done += 1
                        failed += 1
                        last_error = str(exc)
                        await asyncio.to_thread(
                            store.record_failure,
                            instructor_id=iid,
                            job_id=job_id,
                            prompt_version=PROMPT_VERSION,
                            error=str(exc),
                        )
                        await asyncio.to_thread(
                            store.update_job_progress,
                            job_id,
                            progress_done=base_done + done,
                            progress_total=total,
                            saved_count=base_saved + saved,
                            skipped_count=base_skipped + skipped,
                            failed_count=base_failed + failed,
                            prompt_tokens=base_pt + prompt_tokens,
                            completion_tokens=base_ct + completion_tokens,
                            fallback_count=base_fb + fallback_count,
                            current_item=f"ID {iid} -> failed",
                            last_error=str(exc)[:500],
                        )

        tasks: list[asyncio.Task[None]] = []
        for iid in candidate_ids:
            if stop_flag[0] or auth_error is not None:
                break
            tasks.append(asyncio.create_task(_run_one(iid)))
            if len(tasks) >= max(4, settings.concurrency * 2):
                await asyncio.gather(*tasks)
                tasks.clear()
        if tasks:
            await asyncio.gather(*tasks)

    return done, saved, skipped, failed, prompt_tokens, completion_tokens, last_error, auth_error


async def _execute_job(job_id: int) -> int:
    settings_base = AISettings.load()
    store = AIDataStore(settings_base.database_url)
    stop_flag = [False]
    loop = asyncio.get_running_loop()

    def _handle_stop() -> None:
        if not stop_flag[0]:
            logger.info("SIGTERM received for job %d; draining in-flight professors...", job_id)
        stop_flag[0] = True

    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            loop.add_signal_handler(sig, _handle_stop)
        except NotImplementedError:
            pass

    try:
        job = store.get_job(job_id)
        if not job:
            logger.error("Job %d not found.", job_id)
            return 1

        explicit_model = job.get("model_override") or None
        settings = AISettings.load(
            model_override=explicit_model,
            max_reviews_override=int(job["max_reviews"]),
            max_input_tokens_override=job.get("max_input_tokens"),
            concurrency_override=int(job["concurrency"]),
        )
        force = bool(job.get("force"))
        mode = str(job["mode"])
        min_reviews = int(job["min_reviews"])
        limit_count = job.get("limit_count")
        job_meta = job.get("metadata") if isinstance(job.get("metadata"), dict) else {}
        school_slug = job_meta.get("school") or None
        hist_off = job_meta.get("history_offset") if isinstance(job_meta.get("history_offset"), dict) else {}
        base_done = int(hist_off.get("done") or 0)
        base_saved = int(hist_off.get("saved") or 0)
        base_skipped = int(hist_off.get("skipped") or 0)
        base_failed = int(hist_off.get("failed") or 0)
        base_pt = int(hist_off.get("prompt_tokens") or 0)
        base_ct = int(hist_off.get("completion_tokens") or 0)
        base_fb = int(hist_off.get("fallback_count") or 0)
        run_started_at = datetime.now(timezone.utc).isoformat()

        with AIDatabase(settings.database_url) as db:
            if mode == "ids" and job.get("instructor_ids"):
                candidate_ids = [int(x) for x in job["instructor_ids"]]
            elif mode == "failed":
                candidate_ids = (
                    [int(x) for x in job["instructor_ids"]]
                    if job.get("instructor_ids")
                    else store.list_failed_instructor_ids(limit=limit_count)
                )
            else:
                candidate_ids = db.list_candidate_instructor_ids(
                    min_reviews=min_reviews,
                    limit=limit_count,
                    only_missing_or_stale=not force,
                    prompt_version=PROMPT_VERSION,
                    school_slug=school_slug,
                )

            run_total = len(candidate_ids)
            total = base_done + run_total
            store.update_job_progress(
                job_id,
                progress_done=base_done,
                progress_total=total,
                saved_count=base_saved,
                skipped_count=base_skipped,
                failed_count=base_failed,
                prompt_tokens=base_pt,
                completion_tokens=base_ct,
                fallback_count=base_fb,
                current_item=f"Starting ({run_total} remaining)" if run_total else "No eligible professors",
            )
            if run_total == 0:
                store.finalize_job(job_id, status="completed")
                logger.info("Job %d completed: 0 remaining eligible professors.", job_id)
                return 0

            # Decide parallel max-RPM pool vs single-model mode
            slots: list[ProviderSlot] = []
            if explicit_model is None:
                try:
                    router_status = BifrostAdmin().get_status(store=store)
                    slots = build_provider_slots(
                        router_status,
                        requested_concurrency=settings.concurrency,
                        global_max_input_tokens=settings.max_input_tokens,
                    )
                except Exception as exc:
                    logger.warning("Could not query Bifrost admin for parallel pool (%s); falling back to single-model mode.", exc)

            if slots:
                done, saved, skipped, failed, pt, ct, last_error, auth_failed = await _run_parallel_pool(
                    job_id=job_id,
                    candidate_ids=candidate_ids,
                    slots=slots,
                    db=db,
                    store=store,
                    base_settings=settings,
                    force=force,
                    stop_flag=stop_flag,
                    history_offset=hist_off,
                    run_started_at=run_started_at,
                )
            else:
                done, saved, skipped, failed, pt, ct, last_error, auth_failed = await _run_single_model_pool(
                    job_id=job_id,
                    candidate_ids=candidate_ids,
                    db=db,
                    store=store,
                    settings=settings,
                    force=force,
                    stop_flag=stop_flag,
                    history_offset=hist_off,
                )

        if auth_failed is not None:
            store.finalize_job(job_id, status="failed", last_error=auth_failed)
            return 1
        if stop_flag[0]:
            store.finalize_job(job_id, status="paused")
            if saved > 0:
                from chronos_scoring import safe_recompute_scores

                safe_recompute_scores(settings.database_url)
            logger.info("Job %d paused cleanly (%d/%d done).", job_id, done, total)
            return 0
        final_status = "completed" if (failed == 0 or saved > 0 or skipped > 0) else "failed"
        store.finalize_job(job_id, status=final_status, last_error=last_error if failed > 0 else None)
        if saved > 0:
            from chronos_scoring import safe_recompute_scores

            scoring_summary = safe_recompute_scores(settings.database_url)
            if scoring_summary is not None:
                logger.info(
                    "NPMLE real_score updated after job %d: rated=%d unrated=%d converged=%s mean=%.2f",
                    job_id,
                    scoring_summary.rated_count,
                    scoring_summary.unrated_count,
                    scoring_summary.converged,
                    scoring_summary.score_mean or 0.0,
                )
        logger.info(
            "Job %d finished (%s): saved=%d skipped=%d failed=%d tokens=%d+%d",
            job_id,
            final_status,
            saved,
            skipped,
            failed,
            pt,
            ct,
        )
        return 0 if final_status == "completed" else 1
    finally:
        store.close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Isolated aidata batch worker subprocess")
    parser.add_argument("--job-id", type=int, required=True)
    args = parser.parse_args(argv)
    configure_logging(os.getenv("CHRONOS_LOG_LEVEL", "INFO"))
    return asyncio.run(_execute_job(args.job_id))


if __name__ == "__main__":
    raise SystemExit(main())
