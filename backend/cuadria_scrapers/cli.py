#!/usr/bin/env python3
"""Unified CLI entrypoint for all Cuadria scrapers and DB migrations.

Examples:
    python -m cuadria_scrapers migrate
    python -m cuadria_scrapers school fingenieria --limit 3
    python -m cuadria_scrapers schools --all --limit 1
    python -m cuadria_scrapers misprofesores --step all
    python -m cuadria_scrapers cedula --limit 10
"""

from __future__ import annotations

import argparse
import json
import sys

from cuadria_scrapers.config import Settings, configure_logging
from cuadria_scrapers.db import Database
from cuadria_scrapers.external import CedulaScraper, MisProfesoresScraper
from cuadria_scrapers.schools import SCHOOL_SCRAPERS
from db.migrate import run_migrations


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Cuadria unified scraping & DB CLI")
    parser.add_argument("--dsn", default=None, help="Optional PostgreSQL DSN override.")
    parser.add_argument("--log-level", default=None, help="Log level (DEBUG, INFO, WARNING).")

    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("migrate", help="Apply pending PostgreSQL migrations.")

    p_school = sub.add_parser("school", help="Run a single UNAM school scraper.")
    p_school.add_argument("slug", choices=sorted(SCHOOL_SCRAPERS.keys()))
    p_school.add_argument("--limit", type=int, default=None)
    p_school.add_argument("--no-resume", action="store_true")

    p_schools = sub.add_parser("schools", help="Run multiple/all UNAM school scrapers.")
    p_schools.add_argument("--all", action="store_true", help="Run all 8 schools.")
    p_schools.add_argument("--only", nargs="+", choices=sorted(SCHOOL_SCRAPERS.keys()), default=None)
    p_schools.add_argument("--limit", type=int, default=None)
    p_schools.add_argument("--no-resume", action="store_true")

    p_mp = sub.add_parser("misprofesores", help="Run misprofesores.com pipeline (Steps 2-6).")
    p_mp.add_argument(
        "--step",
        choices=["all", "universities", "link-institutions", "professors", "link-professors", "profiles"],
        default="all",
    )
    p_mp.add_argument("--limit", type=int, default=None)
    p_mp.add_argument("--max-pages", type=int, default=None)
    p_mp.add_argument("--max-review-pages", type=int, default=None)
    p_mp.add_argument("--no-resume", action="store_true")

    p_ced = sub.add_parser("cedula", help="Run SEP Cédula Profesional scraper (Steps 7-8).")
    p_ced.add_argument("--limit", type=int, default=None)
    p_ced.add_argument("--no-resume", action="store_true")

    args = parser.parse_args(argv)

    if args.command == "migrate":
        applied = run_migrations(args.dsn)
        print(json.dumps({"applied_migrations": applied}, indent=2))
        return 0

    settings = Settings.load(dsn_override=args.dsn)
    configure_logging(args.log_level or settings.log_level)

    with Database(settings.database_url) as db:
        if args.command == "school":
            scraper = SCHOOL_SCRAPERS[args.slug](settings=settings, db=db)
            summary = scraper.run(limit=args.limit, resume=not args.no_resume)
            print(json.dumps(summary, indent=2))
            return 0 if summary["status"] == "completed" and summary["errors"] == 0 else 1

        if args.command == "schools":
            slugs = args.only if args.only else sorted(SCHOOL_SCRAPERS.keys())
            summaries = []
            rc = 0
            for slug in slugs:
                scraper = SCHOOL_SCRAPERS[slug](settings=settings, db=db)
                try:
                    summary = scraper.run(limit=args.limit, resume=not args.no_resume)
                except Exception as exc:
                    summary = {"school": slug, "status": "failed", "error": str(exc)}
                summaries.append(summary)
                if summary.get("status") != "completed" or summary.get("errors", 0) > 0:
                    rc = 1
            print(json.dumps(summaries, indent=2))
            return rc

        if args.command == "misprofesores":
            scraper = MisProfesoresScraper(settings=settings, db=db)
            summary = scraper.run(
                step=args.step,
                limit=args.limit,
                max_pages=args.max_pages,
                max_review_pages=args.max_review_pages,
                resume=not args.no_resume,
            )
            print(json.dumps(summary, indent=2))
            return 0 if summary["status"] == "completed" else 1

        if args.command == "cedula":
            scraper = CedulaScraper(settings=settings, db=db)
            summary = scraper.run(limit=args.limit, resume=not args.no_resume)
            print(json.dumps(summary, indent=2))
            return 0 if summary["status"] == "completed" and summary["errors"] == 0 else 1

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
