#!/usr/bin/env python3
"""CLI entrypoint for Chronos AI batch professor analysis via Bifrost.

Examples:
    # Preview the rendered Spanish prompt for a professor with >50 reviews (no LLM call)
    python -m chronos_ai preview --min-reviews 51

    # Analyze & save a single professor with >50 reviews via Bifrost
    python -m chronos_ai single --instructor-id 17322

    # Run concurrent batch analysis for all unanalyzed professors with >= 5 reviews
    python -m chronos_ai batch --min-reviews 5 --limit 50 --concurrency 4
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys

from rich.console import Console

from chronos_ai.bifrost_client import BifrostAuthError, BifrostClient, BifrostError
from chronos_ai.config import AISettings, configure_logging
from chronos_ai.db import AIDatabase
from chronos_ai.pipeline import process_one_professor, render_outcome_table, run_batch
from chronos_ai.prompt import PROMPT_VERSION, dump_prompt_preview


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="chronos_ai",
        description="Chronos AI batch professor profile generator (powered by Bifrost).",
    )
    parser.add_argument("--dsn", default=None, help="Optional PostgreSQL DSN override.")
    parser.add_argument("--bifrost-url", default=None, help="Bifrost base URL (default: http://127.0.0.1:8080).")
    parser.add_argument("--virtual-key", default=None, help="Bifrost virtual key (sent via x-bf-vk header).")
    parser.add_argument("--model", default=None, help="Model name routed by Bifrost (e.g. groq/llama-3.3-70b-versatile).")
    parser.add_argument("--max-reviews", type=int, default=None, help="Max reviews injected per professor (default: 180).")
    parser.add_argument(
        "--max-input-tokens",
        type=int,
        default=None,
        help="Optional input token budget (trims reviews to fit tight provider ITPM limits, e.g. 6000 for Groq on-demand).",
    )
    parser.add_argument("--timeout", type=float, default=None, help="HTTP timeout per request in seconds (default: 120).")
    parser.add_argument(
        "--reasoning-effort",
        default=None,
        help="Reasoning/thinking effort level sent to Bifrost (default: high; use 'off' to disable).",
    )
    parser.add_argument("--log-level", default=None, help="Log level (DEBUG, INFO, WARNING).")

    sub = parser.add_subparsers(dest="command", required=True)

    # preview
    p_prev = sub.add_parser("preview", help="Render the Spanish prompt for a professor without calling Bifrost.")
    p_prev.add_argument("--instructor-id", type=int, default=None, help="Specific official.instructors.id.")
    p_prev.add_argument("--min-reviews", type=int, default=51, help="Auto-pick first instructor with >= N reviews.")

    # single
    p_single = sub.add_parser("single", help="Analyze a single professor via Bifrost and save to ai.professor_insights.")
    p_single.add_argument("--instructor-id", type=int, default=None, help="Specific official.instructors.id.")
    p_single.add_argument("--min-reviews", type=int, default=51, help="Auto-pick first instructor with >= N reviews.")
    p_single.add_argument("--force", action="store_true", help="Re-analyze even if source_reviews_hash is unchanged.")
    p_single.add_argument("--no-save", action="store_true", help="Run inference & validation without writing to DB.")
    p_single.add_argument("--no-strict-schema", action="store_true", help="Skip strict json_schema and use json_object.")
    p_single.add_argument("--json", action="store_true", dest="as_json", help="Print full JSON result to stdout.")

    # batch
    p_batch = sub.add_parser("batch", help="Analyze multiple professors concurrently via Bifrost and save to DB.")
    p_batch.add_argument("--min-reviews", type=int, default=1, help="Minimum non-empty reviews required (default: 1).")
    p_batch.add_argument("--limit", type=int, default=None, help="Maximum number of professors to process.")
    p_batch.add_argument("--concurrency", type=int, default=None, help="Max concurrent Bifrost requests (default: 4).")
    p_batch.add_argument("--force", action="store_true", help="Re-analyze even if up-to-date in DB.")
    p_batch.add_argument("--no-save", action="store_true", help="Run inference without writing to DB.")
    p_batch.add_argument("--no-strict-schema", action="store_true", help="Skip strict json_schema and use json_object.")
    p_batch.add_argument("--json", action="store_true", dest="as_json", help="Print JSON summary to stdout.")

    return parser


async def _run_async(args: argparse.Namespace, settings: AISettings) -> int:
    console = Console(stderr=args.as_json if hasattr(args, "as_json") else False)

    with AIDatabase(settings.database_url) as db:
        if args.command == "preview":
            iid = args.instructor_id
            if iid is None:
                candidates = db.list_candidate_instructor_ids(min_reviews=args.min_reviews, limit=1)
                if not candidates:
                    print(f"No professor found with >= {args.min_reviews} non-empty reviews.", file=sys.stderr)
                    return 1
                iid = candidates[0]
            bundle = db.fetch_professor_bundle(iid)
            if bundle is None:
                print(f"Instructor {iid} not found in augmented.mp_merged_profiles.", file=sys.stderr)
                return 1
            print(
                dump_prompt_preview(
                    bundle,
                    max_reviews=settings.max_reviews,
                    max_input_tokens=settings.max_input_tokens,
                )
            )
            return 0

        async with BifrostClient(
            base_url=settings.bifrost_base_url,
            virtual_key=settings.bifrost_virtual_key,
            api_key=settings.bifrost_api_key,
            timeout_seconds=settings.timeout_seconds,
            max_retries=settings.max_retries,
            temperature=settings.temperature,
            reasoning_effort=settings.reasoning_effort,
        ) as client:
            if args.command == "single":
                iid = args.instructor_id
                if iid is None:
                    candidates = db.list_candidate_instructor_ids(min_reviews=args.min_reviews, limit=1)
                    if not candidates:
                        print(f"No professor found with >= {args.min_reviews} non-empty reviews.", file=sys.stderr)
                        return 1
                    iid = candidates[0]

                outcome = await process_one_professor(
                    instructor_id=iid,
                    db=db,
                    client=client,
                    settings=settings,
                    force=args.force,
                    save_to_db=not args.no_save,
                    use_strict_schema=not args.no_strict_schema,
                    include_analysis_in_outcome=True,
                )
                if args.as_json:
                    print(json.dumps(outcome.__dict__, ensure_ascii=False, indent=2))
                else:
                    render_outcome_table(console, outcome)
                    if outcome.analysis:
                        console.print_json(json.dumps(outcome.analysis, ensure_ascii=False))
                return 0 if outcome.status in ("saved", "analyzed_not_saved", "skipped_up_to_date") else 1

            if args.command == "batch":
                candidates = db.list_candidate_instructor_ids(
                    min_reviews=args.min_reviews,
                    limit=args.limit,
                    only_missing_or_stale=not args.force,
                    prompt_version=PROMPT_VERSION,
                )
                if not candidates:
                    console.print("[yellow]No eligible professors to process.[/yellow]")
                    return 0

                summary = await run_batch(
                    instructor_ids=candidates,
                    db=db,
                    client=client,
                    settings=settings,
                    force=args.force,
                    save_to_db=not args.no_save,
                    use_strict_schema=not args.no_strict_schema,
                    console=None if args.as_json else console,
                )
                if args.as_json:
                    print(json.dumps(summary.to_dict(), ensure_ascii=False, indent=2))
                else:
                    console.print_json(json.dumps(summary.to_dict(), ensure_ascii=False))
                return 0 if summary.failed == 0 else 1

    return 1


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)

    settings = AISettings.load(
        dsn_override=args.dsn,
        bifrost_url_override=args.bifrost_url,
        virtual_key_override=args.virtual_key,
        model_override=args.model,
        max_reviews_override=args.max_reviews,
        max_input_tokens_override=args.max_input_tokens,
        concurrency_override=getattr(args, "concurrency", None),
        timeout_override=args.timeout,
        reasoning_effort_override=args.reasoning_effort,
    )
    configure_logging(args.log_level or settings.log_level)

    try:
        return asyncio.run(_run_async(args, settings))
    except BifrostAuthError as exc:
        print(f"ERROR (Bifrost Auth): {exc}", file=sys.stderr)
        return 2
    except BifrostError as exc:
        print(f"ERROR (Bifrost): {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
