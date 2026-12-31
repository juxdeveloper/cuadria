"""CLI entry point for the universal Global 1D NPMLE scoring engine."""

from __future__ import annotations

import argparse
import psycopg

from chronos_scrapers.config import Settings
from chronos_scoring.engine import NPMLEConfig
from chronos_scoring.pipeline import recompute_all_scores


def _cmd_recompute(args: argparse.Namespace) -> int:
    cfg = NPMLEConfig(
        grid_size=args.grid_size,
        nu_0=args.nu_0,
        max_iter=args.max_iter,
        tol=args.tol,
    )
    settings = Settings.load()
    with psycopg.connect(settings.database_url) as conn:
        summary = recompute_all_scores(conn, cfg, dry_run=args.dry_run)

    mode = "DRY RUN" if summary.dry_run else "APPLIED"
    print(f"[{mode}] Global 1D NPMLE + Bayesian AI Scoring Summary")
    print(f"  Instructors : {summary.total_instructors:,} total ({summary.rated_count:,} rated, {summary.unrated_count:,} unrated)")
    print(f"  EM loop     : {summary.iterations} iters (converged={summary.converged})")
    print(f"  Global var  : {summary.global_var:.4f}")
    print(f"  Prior mean  : {summary.prior_mean:.4f} (var={summary.prior_var:.4f})")
    if summary.ai_calib_slope is not None:
        print(
            f"  AI calib    : n={summary.ai_overlap_count:,}, "
            f"y = {summary.ai_calib_slope:.4f} * ai + {summary.ai_calib_intercept:.4f}, "
            f"tau2={summary.ai_residual_var:.4f}"
        )
    else:
        print(f"  AI calib    : skipped (overlap={summary.ai_overlap_count:,})")
    if summary.score_mean is not None:
        print(f"  real_score  : min={summary.score_min:.2f}, max={summary.score_max:.2f}, mean={summary.score_mean:.2f}")
    return 0


def _cmd_status(_args: argparse.Namespace) -> int:
    settings = Settings.load()
    with psycopg.connect(settings.database_url) as conn:
        state = conn.execute(
            """
            SELECT grid_size, nu_0, iterations_run, converged, global_var, prior_mean,
                   rated_count, unrated_count, ai_overlap_count,
                   ai_calib_slope, ai_calib_intercept, ai_residual_var, updated_at
            FROM ops.npmle_state
            WHERE id = 1
            """
        ).fetchone()
        if not state:
            print("No NPMLE state recorded yet. Run: python -m chronos_scoring recompute")
            return 1

        (
            grid_size, nu_0, iters, conv, gvar, pmean,
            rated, unrated, ai_ov, slope, intercept, tau2, updated_at,
        ) = state
        print("NPMLE Model State (ops.npmle_state)")
        print(f"  Updated     : {updated_at}")
        print(f"  Hyperparams : grid_size={grid_size}, nu_0={nu_0}")
        print(f"  EM loop     : {iters} iters (converged={conv})")
        print(f"  Global var  : {gvar:.4f} | Prior mean: {pmean:.4f}")
        print(f"  Coverage    : {rated:,} rated, {unrated:,} unrated")
        if slope is not None:
            print(f"  AI calib    : n={ai_ov:,}, y = {slope:.4f}*ai + {intercept:.4f}, tau2={tau2:.4f}")

        print("\nPer-Institution real_score Coverage:")
        rows = conn.execute(
            """
            SELECT i.slug,
                   count(ins.id) AS total,
                   count(ins.real_score) AS scored,
                   min(ins.real_score),
                   max(ins.real_score),
                   avg(ins.real_score)::numeric(5,2)
            FROM official.institutions i
            LEFT JOIN official.instructors ins ON ins.institution_id = i.id
            GROUP BY i.slug
            ORDER BY i.slug
            """
        ).fetchall()
        for slug, total, scored, smin, smax, savg in rows:
            print(f"  {slug:<14} {scored:>4}/{total:<4} scored | min={smin} max={smax} mean={savg}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Chronos/Cuadria Global 1D NPMLE scoring CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    p_rec = sub.add_parser("recompute", help="Fit global NPMLE + AI update and persist real_score")
    p_rec.add_argument("--grid-size", type=int, default=201)
    p_rec.add_argument("--nu-0", type=float, default=5.0)
    p_rec.add_argument("--max-iter", type=int, default=2000)
    p_rec.add_argument("--tol", type=float, default=1e-5)
    p_rec.add_argument("--dry-run", action="store_true")
    p_rec.set_defaults(func=_cmd_recompute)

    p_stat = sub.add_parser("status", help="Show latest NPMLE state and per-school coverage")
    p_stat.set_defaults(func=_cmd_status)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
