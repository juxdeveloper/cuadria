"""CLI entry point for the Cuadria tiered + encrypted data exporter."""

from __future__ import annotations

import argparse
from pathlib import Path

from chronos_scrapers.config import Settings
from chronos_export.crypto import key_id_for, load_or_create_data_key
from chronos_export.export import DEFAULT_DATA_DIR, export_all_schools


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Export Cuadria PostgreSQL data (public + AES-256-GCM encrypted)")
    parser.add_argument("--school", action="append", dest="schools", help="Export only specific school slug(s)")
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_DATA_DIR)
    args = parser.parse_args(argv)

    settings = Settings.load()
    key = load_or_create_data_key()
    manifest = export_all_schools(
        dsn=settings.database_url,
        key=key,
        out_dir=args.out_dir,
        school_slugs=args.schools,
    )

    print(
        f"Exported {len(manifest['schools'])} school(s) to {args.out_dir} "
        f"(schema v{manifest['schema_version']}, AES-256-GCM kid={key_id_for(key)})"
    )
    for s in manifest["schools"]:
        c = s["counts"]
        sz = s["sizes_bytes"]
        hot_kb = f"{sz['hot_quota']/1024:.1f}KB" if "hot_quota" in sz else "N/A"
        print(
            f"  {s['slug']:<14} off={c['offerings']:>4} inst={c['instructors']:>4} "
            f"rated={c['rated_instructors']:>4} mp={c['mp_profiles']:>4} ai={c['ai_insights']:>4} | "
            f"hot={hot_kb:<7} pub={sz['warm_official']/1024:.1f}KB "
            f"insights(128b)={sz['insights_buckets_total']/1024:.1f}KB"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
