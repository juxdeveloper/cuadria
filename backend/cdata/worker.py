#!/usr/bin/env python3
"""Isolated subprocess worker executed by the `cdata` daemon for one task.

Usage (invoked internally by daemon.py):
    python -m cdata.worker --task-id 42
"""

from __future__ import annotations

import argparse
import logging
import sys
from typing import Any

from cuadria_scrapers.config import Settings, configure_logging
from cuadria_scrapers.db import Database
from cuadria_scrapers.external import CedulaScraper, MisProfesoresScraper
from cuadria_scrapers.schools import SCHOOL_SCRAPERS

from .store import TaskStore
from .tasks import SCHOOL_TASKS, resolve_task

LOGGER = logging.getLogger("cdata.worker")


def _make_progress_cb(store: TaskStore, task_id: int):
    def _cb(update: dict[str, Any]) -> None:
        try:
            store.update_progress(
                task_id,
                done=update.get("done"),
                total=update.get("total"),
                upserted=update.get("upserted"),
                errors=update.get("errors"),
                current_item=update.get("current_item"),
                last_error=update.get("last_error"),
                run_id=update.get("run_id"),
            )
        except Exception as exc:
            LOGGER.warning("Progress update failed for task %d: %s", task_id, exc)

    return _cb


def execute_task(task_id: int) -> int:
    settings = Settings.load()
    configure_logging(settings.log_level)
    store = TaskStore(settings.database_url)
    task_row = store.get_task(task_id)
    if not task_row:
        LOGGER.error("Task %d not found in ops.cdata_tasks", task_id)
        return 1

    spec = resolve_task(task_row["task_key"])
    resume = not bool(task_row.get("fresh", False))
    limit = task_row.get("limit_count")
    progress_cb = _make_progress_cb(store, task_id)

    LOGGER.info("Worker starting task #%d (%s, resume=%s, limit=%s)", task_id, spec.key, resume, limit)

    try:
        with Database(settings.database_url) as db:
            if spec.kind == "school":
                scraper = SCHOOL_SCRAPERS[spec.target](settings=settings, db=db)
                summary = scraper.run(limit=limit, resume=resume, progress_cb=progress_cb)
                status = summary.get("status", "failed")
                errors = int(summary.get("errors", 0))
                if status == "interrupted":
                    return 2
                return 0 if status == "completed" and errors == 0 else 1

            if spec.kind == "schools_all":
                total_schools = len(SCHOOL_TASKS)
                agg_upserted = 0
                agg_errors = 0
                store.update_progress(
                    task_id,
                    done=0,
                    total=total_schools,
                    upserted=0,
                    errors=0,
                    current_item=f"0/{total_schools} schools",
                )
                for idx, s_task in enumerate(SCHOOL_TASKS, start=1):
                    school_cls = SCHOOL_SCRAPERS[s_task.target]
                    scraper = school_cls(settings=settings, db=db)

                    def _school_cb(update: dict[str, Any], _slug: str = s_task.key, _idx: int = idx) -> None:
                        item = update.get("current_item") or ""
                        sub_done = update.get("done")
                        sub_total = update.get("total")
                        label = f"{_slug} ({_idx}/{total_schools})"
                        if sub_done is not None and sub_total:
                            label += f" [{sub_done}/{sub_total}]"
                        if item:
                            label += f" {item}"
                        store.update_progress(
                            task_id,
                            current_item=label,
                            run_id=update.get("run_id"),
                            last_error=update.get("last_error"),
                        )

                    try:
                        summary = scraper.run(limit=limit, resume=resume, progress_cb=_school_cb)
                        agg_upserted += int(summary.get("offerings_upserted", 0))
                        agg_errors += int(summary.get("errors", 0))
                        if summary.get("status") == "interrupted":
                            store.update_progress(
                                task_id, done=idx - 1, total=total_schools,
                                upserted=agg_upserted, errors=agg_errors,
                                current_item=f"interrupted in {s_task.key}",
                            )
                            return 2
                    except KeyboardInterrupt:
                        return 2
                    except Exception as exc:
                        agg_errors += 1
                        LOGGER.exception("School %s failed inside schools_all: %s", s_task.key, exc)
                        store.update_progress(task_id, last_error=f"{s_task.key}: {exc}"[:500])

                    store.update_progress(
                        task_id,
                        done=idx,
                        total=total_schools,
                        upserted=agg_upserted,
                        errors=agg_errors,
                        current_item=f"finished {s_task.key} ({idx}/{total_schools})",
                    )
                return 0 if agg_errors == 0 else 1

            if spec.kind == "misprofesores":
                is_test = bool((task_row.get("metadata") or {}).get("test", False))
                scraper = MisProfesoresScraper(settings=settings, db=db)
                summary = scraper.run(
                    step=spec.target,
                    limit=limit,
                    max_pages=2 if (is_test and spec.target == "universities") else None,
                    max_review_pages=1 if (is_test and spec.target == "profiles") else None,
                    resume=resume,
                    progress_cb=progress_cb,
                )
                status = summary.get("status", "failed")
                if status == "interrupted":
                    return 2
                return 0 if status == "completed" else 1

            if spec.kind == "cedula":
                scraper = CedulaScraper(settings=settings, db=db)
                summary = scraper.run(limit=limit, resume=resume, progress_cb=progress_cb)
                status = summary.get("status", "failed")
                errors = int(summary.get("errors", 0))
                if status == "interrupted":
                    return 2
                return 0 if status == "completed" and errors == 0 else 1

        LOGGER.error("Unsupported task kind: %s", spec.kind)
        return 1
    except KeyboardInterrupt:
        return 2
    except Exception as exc:
        LOGGER.exception("Fatal worker error for task #%d (%s): %s", task_id, spec.key, exc)
        try:
            store.update_progress(task_id, last_error=str(exc)[:500])
        except Exception:
            pass
        return 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="cdata task worker subprocess")
    parser.add_argument("--task-id", type=int, required=True)
    args = parser.parse_args(argv)
    return execute_task(args.task_id)


if __name__ == "__main__":
    raise SystemExit(main())
