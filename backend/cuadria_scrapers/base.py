"""Parent classes (`BaseScraper` and `BaseSchoolScraper`) for all Cuadria scrapers.

Architecture (Single Responsibility + Inheritance):
- `BaseScraper` owns lifecycle, signal handling (SIGINT/SIGTERM), PostgreSQL `Database`,
  `ResilientHttpClient`, `ops.scrape_runs`, and `ops.scrape_checkpoints`.
- `BaseSchoolScraper(BaseScraper)` standardizes all 8 UNAM school scrapers:
  each school child script implements only `discover_term()`, `iter_units()`, and
  `scrape_unit()` while inheriting persistence, retries, rate limiting, resume,
  stale-offering reconciliation, and CLI arguments.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
import argparse
import logging
import signal
import threading
from typing import Any, Callable, Iterable

ProgressCallback = Callable[[dict[str, Any]], None]

from .config import Settings, configure_logging
from .db import Database
from .http_client import ResilientHttpClient
from .models import OfferingInput


class BaseScraper(ABC):
    """Abstract base class shared by school and external scrapers."""

    source_type: str = "school"
    source_slug: str = "base"

    # HTTP defaults (overridable by child classes)
    rate_limit_rps: float = 2.0
    min_delay: float | None = None
    max_delay: float | None = None
    http_timeout: float = 30.0
    verify_tls: bool = True
    use_cookies: bool = False
    default_headers: dict[str, str] | None = None

    def __init__(
        self,
        settings: Settings | None = None,
        db: Database | None = None,
    ) -> None:
        self.settings = settings or Settings.load()
        self._owns_db = db is None
        self.db = db or Database(self.settings.database_url)
        self.stop_event = threading.Event()
        self.logger = logging.getLogger(f"cuadria.{self.source_slug}")
        self.http = ResilientHttpClient(
            rate_limit_rps=self.rate_limit_rps,
            min_delay=self.min_delay,
            max_delay=self.max_delay,
            timeout=max(self.http_timeout, self.settings.http_timeout),
            verify_tls=self.verify_tls,
            use_cookies=self.use_cookies,
            default_headers=self.default_headers,
            stop_event=self.stop_event,
        )

    def _install_signal_handlers(self) -> tuple[Any, Any]:
        def _handle(signum: int, _frame: Any) -> None:
            self.logger.warning("Received signal %s — finishing current unit cleanly...", signum)
            self.stop_event.set()

        prev_int = signal.getsignal(signal.SIGINT)
        prev_term = signal.getsignal(signal.SIGTERM)
        if threading.current_thread() is threading.main_thread():
            signal.signal(signal.SIGINT, _handle)
            signal.signal(signal.SIGTERM, _handle)
        return prev_int, prev_term

    def _restore_signal_handlers(self, prev_int: Any, prev_term: Any) -> None:
        if threading.current_thread() is threading.main_thread():
            signal.signal(signal.SIGINT, prev_int)
            signal.signal(signal.SIGTERM, prev_term)

    def close(self) -> None:
        if self._owns_db:
            self.db.close()

    @abstractmethod
    def run(self, **kwargs: Any) -> dict[str, Any]:
        """Execute the scraper workflow and return a summary dictionary."""


class BaseSchoolScraper(BaseScraper, ABC):
    """Parent class for all UNAM faculty/school scrapers.

    Child classes must define:
        source_slug: str  (matching `official.institutions.slug`)
        discover_term() -> tuple[str, str | None]  (canonical_term, raw_term)
        iter_units(term_code, raw_term) -> Iterable[tuple[str, Any]]
        scrape_unit(unit_key, unit_ctx, term_code, raw_term) -> list[OfferingInput]
    """

    source_type: str = "school"
    step_name: str = "scrape_unit"

    @abstractmethod
    def discover_term(self) -> tuple[str, str | None]:
        """Return (canonical_term_code, raw_term_code), e.g. ('2027-1', '20271')."""

    @abstractmethod
    def iter_units(self, term_code: str, raw_term: str | None) -> Iterable[tuple[str, Any]]:
        """Yield `(unit_key, unit_context)` items to scrape (subjects, plans, areas, or groups)."""

    @abstractmethod
    def scrape_unit(
        self,
        unit_key: str,
        unit_ctx: Any,
        term_code: str,
        raw_term: str | None,
    ) -> list[OfferingInput]:
        """Fetch and parse a single work unit into normalized `OfferingInput` records."""

    def post_run_hook(self, institution_id: int, term_id: int, run_id: int) -> None:
        """Optional hook called after all units complete cleanly."""

    def run(
        self,
        *,
        limit: int | None = None,
        resume: bool = True,
        mode: str | None = None,
        progress_cb: ProgressCallback | None = None,
    ) -> dict[str, Any]:
        eff_mode = mode or ("test" if limit else "full")
        prev_int, prev_term = self._install_signal_handlers()
        institution_id = self.db.get_institution_id(self.source_slug)
        run_id = self.db.start_run(
            self.source_type,
            self.source_slug,
            mode=eff_mode,
            metadata={"limit": limit, "resume": resume},
        )
        if progress_cb:
            progress_cb({"run_id": run_id, "current_item": "discovering term..."})

        processed = 0
        upserted = 0
        errors = 0
        last_error: str | None = None
        status = "completed"

        try:
            term_code, raw_term = self.discover_term()
            term_id = self.db.upsert_term(institution_id, term_code, raw_term_code=raw_term, is_current=True)
            scope_key = term_code

            if not resume:
                self.db.clear_checkpoints(self.source_slug, scope_key, self.step_name)
                completed_keys: set[str] = set()
            else:
                completed_keys = self.db.get_completed_checkpoints(
                    self.source_slug, scope_key, self.step_name
                )

            if progress_cb:
                progress_cb({"current_item": "discovering units..."})

            all_units = list(self.iter_units(term_code, raw_term))
            pending_units = [
                (k, ctx) for (k, ctx) in all_units if not (resume and k in completed_keys)
            ]
            if limit is not None:
                pending_units = pending_units[:limit]
            total_units = len(pending_units)

            if progress_cb:
                progress_cb({
                    "done": 0,
                    "total": total_units,
                    "upserted": 0,
                    "errors": 0,
                    "current_item": f"{total_units} pending unit(s)" if total_units else "up to date",
                })

            self.logger.info(
                "Starting %s (term=%s, mode=%s, resuming=%d completed, pending=%d)",
                self.source_slug,
                term_code,
                eff_mode,
                len(completed_keys),
                total_units,
            )

            for unit_key, unit_ctx in pending_units:
                if self.stop_event.is_set():
                    status = "interrupted"
                    break

                if progress_cb:
                    progress_cb({"current_item": unit_key})

                try:
                    offerings = self.scrape_unit(unit_key, unit_ctx, term_code, raw_term)
                    count = self.db.persist_offerings_batch(
                        institution_id,
                        term_id,
                        run_id,
                        offerings,
                        checkpoint=(self.source_slug, scope_key, self.step_name, unit_key),
                    )
                    processed += 1
                    upserted += count
                    if progress_cb:
                        progress_cb({
                            "done": processed,
                            "total": total_units,
                            "upserted": upserted,
                            "errors": errors,
                            "current_item": unit_key,
                        })
                    self.logger.info(
                        "[%s] unit=%s -> %d offerings upserted (total=%d)",
                        self.source_slug,
                        unit_key,
                        count,
                        upserted,
                    )
                except KeyboardInterrupt:
                    status = "interrupted"
                    break
                except Exception as exc:
                    errors += 1
                    last_error = f"unit={unit_key}: {exc}"
                    if progress_cb:
                        progress_cb({
                            "done": processed,
                            "total": total_units,
                            "upserted": upserted,
                            "errors": errors,
                            "last_error": last_error[:500],
                            "current_item": unit_key,
                        })
                    self.logger.error("[%s] Failed %s", self.source_slug, last_error)
                    self.db.save_checkpoint(
                        self.source_slug,
                        scope_key,
                        self.step_name,
                        unit_key,
                        status="failed",
                        run_id=run_id,
                        last_error=str(exc)[:500],
                    )

            # Only reconcile stale offerings when a TRUE FULL fresh sweep (no skipped checkpoints) finishes cleanly
            if (
                status == "completed"
                and eff_mode == "full"
                and limit is None
                and errors == 0
                and not resume
                and len(completed_keys) == 0
            ):
                deactivated = self.db.deactivate_stale_offerings(institution_id, term_id, run_id)
                if deactivated:
                    self.logger.info("[%s] Deactivated %d stale offerings", self.source_slug, deactivated)

            if status == "completed":
                self.post_run_hook(institution_id, term_id, run_id)

        except KeyboardInterrupt:
            status = "interrupted"
        except Exception as exc:
            status = "failed"
            errors += 1
            last_error = str(exc)
            self.logger.exception("[%s] Fatal error: %s", self.source_slug, exc)
            raise
        finally:
            self.db.finish_run(
                run_id,
                status,
                items_processed=processed,
                items_upserted=upserted,
                errors_count=errors,
                error_summary=last_error,
            )
            self._restore_signal_handlers(prev_int, prev_term)

        return {
            "run_id": run_id,
            "school": self.source_slug,
            "status": status,
            "units_processed": processed,
            "offerings_upserted": upserted,
            "errors": errors,
        }

    @classmethod
    def run_cli(cls, argv: list[str] | None = None) -> int:
        parser = argparse.ArgumentParser(description=f"Cuadria scraper for {cls.source_slug}")
        parser.add_argument("--limit", type=int, default=None, help="Limit number of units to scrape (smoke/test mode).")
        parser.add_argument("--no-resume", action="store_true", help="Clear checkpoints and scrape from scratch.")
        parser.add_argument("--dsn", default=None, help="Optional PostgreSQL DSN override.")
        parser.add_argument("--log-level", default=None, help="Logging level (DEBUG, INFO, WARNING).")
        args = parser.parse_args(argv)

        settings = Settings.load(dsn_override=args.dsn)
        configure_logging(args.log_level or settings.log_level)

        scraper = cls(settings=settings)
        try:
            summary = scraper.run(limit=args.limit, resume=not args.no_resume)
            print(summary)
            return 0 if summary["status"] == "completed" and summary["errors"] == 0 else 1
        finally:
            scraper.close()
