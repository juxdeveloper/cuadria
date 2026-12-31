"""Async batch and single-professor orchestration pipeline for Chronos AI."""

from __future__ import annotations

import asyncio
from dataclasses import asdict, dataclass, field
import logging
import time
from typing import Any

from rich.console import Console
from rich.progress import BarColumn, Progress, SpinnerColumn, TaskProgressColumn, TextColumn, TimeElapsedColumn
from rich.table import Table

from chronos_ai.bifrost_client import BifrostAuthError, BifrostClient, BifrostError, InferenceResult
from chronos_ai.config import AISettings
from chronos_ai.db import AIDatabase, SavedInsightRecord
from chronos_ai.prompt import PROMPT_VERSION, build_messages

logger = logging.getLogger(__name__)


@dataclass
class ProfessorRunOutcome:
    """Outcome of processing a single instructor."""

    instructor_id: int
    full_name: str
    status: str  # "saved" | "analyzed_not_saved" | "skipped_up_to_date" | "skipped_no_reviews" | "failed"
    total_reviews: int = 0
    selected_reviews: int = 0
    insight_id: int | None = None
    professor_score: float | None = None
    difficulty_score: float | None = None
    global_score: float | None = None
    resolved_model: str | None = None
    provider: str | None = None
    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0
    latency_ms: float | None = None
    error: str | None = None
    analysis: dict[str, Any] | None = None


@dataclass
class BatchSummary:
    """Aggregate summary for a batch run."""

    model: str
    prompt_version: str
    requested_count: int
    saved: int = 0
    analyzed_not_saved: int = 0
    skipped: int = 0
    failed: int = 0
    total_prompt_tokens: int = 0
    total_completion_tokens: int = 0
    elapsed_seconds: float = 0.0
    outcomes: list[ProfessorRunOutcome] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "model": self.model,
            "prompt_version": self.prompt_version,
            "requested_count": self.requested_count,
            "saved": self.saved,
            "analyzed_not_saved": self.analyzed_not_saved,
            "skipped": self.skipped,
            "failed": self.failed,
            "total_prompt_tokens": self.total_prompt_tokens,
            "total_completion_tokens": self.total_completion_tokens,
            "elapsed_seconds": round(self.elapsed_seconds, 2),
            "outcomes": [asdict(o) for o in self.outcomes],
        }


async def process_one_professor(
    *,
    instructor_id: int,
    db: AIDatabase,
    client: BifrostClient,
    settings: AISettings,
    force: bool = False,
    save_to_db: bool = True,
    use_strict_schema: bool = True,
    include_analysis_in_outcome: bool = False,
) -> ProfessorRunOutcome:
    """Fetch bundle, check idempotency, invoke Bifrost, validate, and save to DB."""
    bundle = await asyncio.to_thread(db.fetch_professor_bundle, instructor_id)
    if bundle is None:
        return ProfessorRunOutcome(
            instructor_id=instructor_id,
            full_name="<not found>",
            status="failed",
            error=f"Instructor {instructor_id} not found in augmented.mp_merged_profiles",
        )

    if bundle.non_empty_reviews == 0:
        return ProfessorRunOutcome(
            instructor_id=bundle.instructor_id,
            full_name=bundle.full_name,
            status="skipped_no_reviews",
            total_reviews=bundle.total_reviews,
        )

    if not force and save_to_db:
        existing = await asyncio.to_thread(db.get_latest_insight_meta, instructor_id)
        if (
            existing
            and existing["source_reviews_hash"] == bundle.source_reviews_hash
            and existing["prompt_version"] == PROMPT_VERSION
        ):
            return ProfessorRunOutcome(
                instructor_id=bundle.instructor_id,
                full_name=bundle.full_name,
                status="skipped_up_to_date",
                total_reviews=bundle.total_reviews,
                insight_id=int(existing["id"]),
                professor_score=float(existing["professor_score"]) if existing["professor_score"] is not None else None,
                difficulty_score=float(existing["difficulty_score"]) if existing["difficulty_score"] is not None else None,
                global_score=float(existing["global_score"]) if existing["global_score"] is not None else None,
                resolved_model=existing["model_name"],
            )

    messages, selected_count = build_messages(
        bundle,
        max_reviews=settings.max_reviews,
        max_input_tokens=settings.max_input_tokens,
    )
    result: InferenceResult = await client.analyze_professor(
        model=settings.model,
        messages=messages,
        use_strict_schema=use_strict_schema,
    )

    saved_rec: SavedInsightRecord | None = None
    if save_to_db:
        saved_rec = await asyncio.to_thread(
            db.save_insight,
            instructor_id=bundle.instructor_id,
            model_name=result.resolved_model,
            prompt_version=PROMPT_VERSION,
            source_reviews_count=bundle.total_reviews,
            source_reviews_hash=bundle.source_reviews_hash,
            analysis=result.analysis,
        )

    return ProfessorRunOutcome(
        instructor_id=bundle.instructor_id,
        full_name=bundle.full_name,
        status="saved" if save_to_db else "analyzed_not_saved",
        total_reviews=bundle.total_reviews,
        selected_reviews=selected_count,
        insight_id=saved_rec.insight_id if saved_rec else None,
        professor_score=saved_rec.professor_score if saved_rec else None,
        difficulty_score=saved_rec.difficulty_score if saved_rec else None,
        global_score=saved_rec.global_score if saved_rec else None,
        resolved_model=result.resolved_model,
        provider=result.provider,
        prompt_tokens=result.prompt_tokens,
        completion_tokens=result.completion_tokens,
        total_tokens=result.total_tokens,
        latency_ms=result.latency_ms,
        analysis=result.analysis.model_dump() if include_analysis_in_outcome else None,
    )


async def run_batch(
    *,
    instructor_ids: list[int],
    db: AIDatabase,
    client: BifrostClient,
    settings: AISettings,
    force: bool = False,
    save_to_db: bool = True,
    use_strict_schema: bool = True,
    include_analysis_in_outcome: bool = False,
    console: Console | None = None,
) -> BatchSummary:
    """Process a list of instructors concurrently with bounded semaphore."""
    started = time.monotonic()
    summary = BatchSummary(
        model=settings.model,
        prompt_version=PROMPT_VERSION,
        requested_count=len(instructor_ids),
    )
    if not instructor_ids:
        return summary

    sem = asyncio.Semaphore(max(1, settings.concurrency))
    auth_abort = asyncio.Event()
    auth_error_holder: list[BifrostAuthError] = []

    async def _worker(iid: int, progress: Progress | None, task_id: Any) -> ProfessorRunOutcome:
        if auth_abort.is_set():
            return ProfessorRunOutcome(
                instructor_id=iid,
                full_name="",
                status="failed",
                error="Aborted after Bifrost authentication error",
            )
        async with sem:
            if auth_abort.is_set():
                return ProfessorRunOutcome(
                    instructor_id=iid,
                    full_name="",
                    status="failed",
                    error="Aborted after Bifrost authentication error",
                )
            try:
                outcome = await process_one_professor(
                    instructor_id=iid,
                    db=db,
                    client=client,
                    settings=settings,
                    force=force,
                    save_to_db=save_to_db,
                    use_strict_schema=use_strict_schema,
                    include_analysis_in_outcome=include_analysis_in_outcome,
                )
            except BifrostAuthError as exc:
                auth_error_holder.append(exc)
                auth_abort.set()
                outcome = ProfessorRunOutcome(
                    instructor_id=iid,
                    full_name="",
                    status="failed",
                    error=str(exc),
                )
            except (BifrostError, Exception) as exc:
                logger.error("Instructor %d failed: %s", iid, exc)
                outcome = ProfessorRunOutcome(
                    instructor_id=iid,
                    full_name="",
                    status="failed",
                    error=str(exc),
                )
            if progress is not None:
                progress.advance(task_id)
            return outcome

    if console is not None:
        with Progress(
            SpinnerColumn(),
            TextColumn("[progress.description]{task.description}"),
            BarColumn(),
            TaskProgressColumn(),
            TimeElapsedColumn(),
            console=console,
            transient=False,
        ) as progress:
            task_id = progress.add_task(
                f"Analyzing {len(instructor_ids)} professor(s) via Bifrost...",
                total=len(instructor_ids),
            )
            outcomes = await asyncio.gather(*(_worker(iid, progress, task_id) for iid in instructor_ids))
    else:
        outcomes = await asyncio.gather(*(_worker(iid, None, None) for iid in instructor_ids))

    for o in outcomes:
        summary.outcomes.append(o)
        summary.total_prompt_tokens += o.prompt_tokens
        summary.total_completion_tokens += o.completion_tokens
        if o.status == "saved":
            summary.saved += 1
        elif o.status == "analyzed_not_saved":
            summary.analyzed_not_saved += 1
        elif o.status.startswith("skipped"):
            summary.skipped += 1
        else:
            summary.failed += 1

    summary.elapsed_seconds = time.monotonic() - started

    if auth_error_holder:
        raise auth_error_holder[0]

    return summary


def render_outcome_table(console: Console, outcome: ProfessorRunOutcome) -> None:
    """Pretty-print a single professor analysis outcome to the terminal."""
    table = Table(title=f"Chronos AI Profile — {outcome.full_name} (ID {outcome.instructor_id})")
    table.add_column("Field", style="cyan", no_wrap=True)
    table.add_column("Value", style="white")

    table.add_row("Status", outcome.status)
    table.add_row("Insight DB ID", str(outcome.insight_id or "—"))
    table.add_row("Reviews", f"{outcome.selected_reviews} selected / {outcome.total_reviews} total")
    table.add_row("Model / Provider", f"{outcome.resolved_model or '—'} ({outcome.provider or 'bifrost'})")
    table.add_row(
        "Tokens",
        f"in={outcome.prompt_tokens} / out={outcome.completion_tokens} / total={outcome.total_tokens}",
    )
    if outcome.latency_ms is not None:
        table.add_row("Latency", f"{outcome.latency_ms:.0f} ms")
    if outcome.global_score is not None:
        table.add_row(
            "Computed Scores",
            f"Global={outcome.global_score:.2f} | Professor={outcome.professor_score:.2f} | Difficulty={outcome.difficulty_score:.2f}",
        )
    if outcome.error:
        table.add_row("Error", f"[red]{outcome.error}[/red]")

    console.print(table)
