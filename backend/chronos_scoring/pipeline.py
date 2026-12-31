"""PostgreSQL persistence layer for the Global 1D NPMLE scoring engine."""

from __future__ import annotations

from dataclasses import dataclass
import logging
from typing import Any
import numpy as np
import psycopg

LOGGER = logging.getLogger(__name__)
NPMLE_ADVISORY_LOCK_KEY = 88421006

from chronos_scoring.engine import (
    AICalibrationResult,
    NPMLEConfig,
    NPMLEResult,
    bayesian_ai_update,
    fit_npmle_1d,
    welford_update,
)


@dataclass(frozen=True)
class ScoringSummary:
    """Summary returned by recompute_all_scores."""

    total_instructors: int
    rated_count: int
    unrated_count: int
    iterations: int
    converged: bool
    global_var: float
    prior_mean: float
    prior_var: float
    ai_overlap_count: int
    ai_calib_slope: float | None
    ai_calib_intercept: float | None
    ai_residual_var: float | None
    score_min: float | None
    score_max: float | None
    score_mean: float | None
    dry_run: bool


def _load_scoring_inputs(
    conn: psycopg.Connection[Any],
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Load deduplicated per-instructor rating stats and latest AI global_score.

    Deduplicates (instructor_id, mp_review.id) so duplicate MP profile links
    pointing to the same mp_professor_id never double-count a review.
    """
    rows = conn.execute(
        """
        WITH dedup_reviews AS (
            SELECT DISTINCT ON (l.instructor_id, r.id)
                   l.instructor_id,
                   r.score::double precision AS score
            FROM linking.instructor_mp_profiles l
            JOIN augmented.mp_reviews r
              ON r.mp_professor_id = l.mp_professor_id
             AND r.score IS NOT NULL
             AND r.score >= 0.0
             AND r.score <= 10.0
            ORDER BY l.instructor_id, r.id
        ),
        inst_means AS (
            SELECT instructor_id,
                   count(*)::bigint AS n,
                   avg(score)::double precision AS mean_score
            FROM dedup_reviews
            GROUP BY instructor_id
        ),
        inst_stats AS (
            SELECT d.instructor_id,
                   m.n,
                   m.mean_score,
                   sum((d.score - m.mean_score) * (d.score - m.mean_score))::double precision AS m2
            FROM dedup_reviews d
            JOIN inst_means m ON m.instructor_id = d.instructor_id
            GROUP BY d.instructor_id, m.n, m.mean_score
        )
        SELECT i.id,
               COALESCE(s.n, 0)::bigint AS rating_count,
               COALESCE(s.mean_score, 0.0)::double precision AS rating_mean,
               GREATEST(COALESCE(s.m2, 0.0), 0.0)::double precision AS rating_m2,
               a.global_score::double precision AS ai_global_score
        FROM official.instructors i
        LEFT JOIN inst_stats s ON s.instructor_id = i.id
        LEFT JOIN ai.professor_insights a
               ON a.instructor_id = i.id
              AND a.is_latest = true
        ORDER BY i.id
        """
    ).fetchall()

    n = len(rows)
    inst_ids = np.empty(n, dtype=np.int64)
    counts = np.empty(n, dtype=np.int64)
    means = np.empty(n, dtype=np.float64)
    m2s = np.empty(n, dtype=np.float64)
    ai_scores = np.full(n, np.nan, dtype=np.float64)

    for idx, (iid, cnt, mean, m2, ai_g) in enumerate(rows):
        inst_ids[idx] = int(iid)
        counts[idx] = int(cnt)
        means[idx] = float(mean)
        m2s[idx] = float(m2)
        if ai_g is not None:
            ai_scores[idx] = float(ai_g)

    return inst_ids, counts, means, m2s, ai_scores


def recompute_all_scores(
    conn: psycopg.Connection[Any],
    cfg: NPMLEConfig | None = None,
    *,
    dry_run: bool = False,
    skip_if_locked: bool = False,
) -> ScoringSummary | None:
    """Run the full universal NPMLE + Bayesian AI scoring pass atomically.

    Uses a PostgreSQL session advisory lock so concurrent batch completions
    never race when updating official.instructors or ops.npmle_state.
    """
    if cfg is None:
        cfg = NPMLEConfig()

    lock_acquired = False
    if not dry_run:
        if skip_if_locked:
            lock_acquired = bool(
                conn.execute("SELECT pg_try_advisory_lock(%s)", (NPMLE_ADVISORY_LOCK_KEY,)).fetchone()[0]
            )
            if not lock_acquired:
                LOGGER.info("Skipping NPMLE recompute: another worker holds lock %d.", NPMLE_ADVISORY_LOCK_KEY)
                return None
        else:
            conn.execute("SELECT pg_advisory_lock(%s)", (NPMLE_ADVISORY_LOCK_KEY,))
            lock_acquired = True

    try:
        return _recompute_all_scores_locked(conn, cfg, dry_run=dry_run)
    finally:
        if lock_acquired:
            try:
                conn.execute("SELECT pg_advisory_unlock(%s)", (NPMLE_ADVISORY_LOCK_KEY,))
            except Exception:
                LOGGER.debug("Advisory unlock failed during cleanup.", exc_info=True)


def safe_recompute_scores(
    dsn: str,
    cfg: NPMLEConfig | None = None,
) -> ScoringSummary | None:
    """Best-effort NPMLE recompute for batch-completion hooks.

    Never raises: skips if another recompute is already running and logs errors
    so AI or scraper jobs are never failed by a scoring refresh.
    """
    try:
        with psycopg.connect(dsn) as conn:
            return recompute_all_scores(conn, cfg, dry_run=False, skip_if_locked=True)
    except Exception:
        LOGGER.warning("Automatic NPMLE real_score recompute failed; continuing safely.", exc_info=True)
        return None


def _recompute_all_scores_locked(
    conn: psycopg.Connection[Any],
    cfg: NPMLEConfig,
    *,
    dry_run: bool = False,
) -> ScoringSummary:

    inst_ids, counts, means, m2s, ai_scores = _load_scoring_inputs(conn)
    npmle_res: NPMLEResult = fit_npmle_1d(counts, means, m2s, cfg)
    rated_mask = counts > 0

    ai_res: AICalibrationResult = bayesian_ai_update(
        npmle_res.scores,
        npmle_res.posterior_vars,
        ai_scores,
        rated_mask,
        min_overlap=cfg.min_ai_overlap,
        residual_var_floor=cfg.ai_residual_var_floor,
    )

    if npmle_res.rated_count > 0:
        rated_final = np.round(ai_res.scores[rated_mask], 2)
        score_min = float(np.min(rated_final))
        score_max = float(np.max(rated_final))
        score_mean = float(np.mean(rated_final))
    else:
        score_min = score_max = score_mean = None

    if not dry_run:
        with conn.transaction():
            with conn.cursor() as cur:
                cur.execute(
                    """
                    CREATE TEMP TABLE _tmp_npmle_scores (
                        id           BIGINT PRIMARY KEY,
                        rating_count INTEGER          NOT NULL,
                        rating_mean  DOUBLE PRECISION NOT NULL,
                        rating_m2    DOUBLE PRECISION NOT NULL,
                        real_score   NUMERIC(4,2)
                    ) ON COMMIT DROP
                    """
                )
                with cur.copy(
                    "COPY _tmp_npmle_scores (id, rating_count, rating_mean, rating_m2, real_score) FROM STDIN"
                ) as copy:
                    for idx in range(inst_ids.shape[0]):
                        cnt = int(counts[idx])
                        r_score = round(float(ai_res.scores[idx]), 2) if cnt > 0 else None
                        copy.write_row(
                            (
                                int(inst_ids[idx]),
                                cnt,
                                float(means[idx]) if cnt > 0 else 0.0,
                                float(m2s[idx]) if cnt > 0 else 0.0,
                                r_score,
                            )
                        )

                cur.execute(
                    """
                    UPDATE official.instructors i
                    SET rating_count = t.rating_count,
                        rating_mean  = t.rating_mean,
                        rating_m2    = t.rating_m2,
                        real_score   = t.real_score
                    FROM _tmp_npmle_scores t
                    WHERE i.id = t.id
                    """
                )

                cur.execute(
                    """
                    INSERT INTO ops.npmle_state (
                        id, grid_size, nu_0, max_iter, tol,
                        iterations_run, converged, global_var, prior_mean,
                        grid, prior_weights, rated_count, unrated_count,
                        ai_overlap_count, ai_calib_slope, ai_calib_intercept,
                        ai_residual_var, updated_at
                    )
                    VALUES (
                        1, %s, %s, %s, %s,
                        %s, %s, %s, %s,
                        %s, %s, %s, %s,
                        %s, %s, %s,
                        %s, now()
                    )
                    ON CONFLICT (id) DO UPDATE SET
                        grid_size          = EXCLUDED.grid_size,
                        nu_0               = EXCLUDED.nu_0,
                        max_iter           = EXCLUDED.max_iter,
                        tol                = EXCLUDED.tol,
                        iterations_run     = EXCLUDED.iterations_run,
                        converged          = EXCLUDED.converged,
                        global_var         = EXCLUDED.global_var,
                        prior_mean         = EXCLUDED.prior_mean,
                        grid               = EXCLUDED.grid,
                        prior_weights      = EXCLUDED.prior_weights,
                        rated_count        = EXCLUDED.rated_count,
                        unrated_count      = EXCLUDED.unrated_count,
                        ai_overlap_count   = EXCLUDED.ai_overlap_count,
                        ai_calib_slope     = EXCLUDED.ai_calib_slope,
                        ai_calib_intercept = EXCLUDED.ai_calib_intercept,
                        ai_residual_var    = EXCLUDED.ai_residual_var,
                        updated_at         = now()
                    """,
                    (
                        cfg.grid_size,
                        cfg.nu_0,
                        cfg.max_iter,
                        cfg.tol,
                        npmle_res.iterations,
                        npmle_res.converged,
                        npmle_res.global_var,
                        npmle_res.prior_mean,
                        npmle_res.grid.tolist(),
                        npmle_res.prior_weights.tolist(),
                        npmle_res.rated_count,
                        npmle_res.unrated_count,
                        ai_res.overlap_count,
                        ai_res.slope,
                        ai_res.intercept,
                        ai_res.residual_var,
                    ),
                )

    return ScoringSummary(
        total_instructors=int(inst_ids.shape[0]),
        rated_count=npmle_res.rated_count,
        unrated_count=npmle_res.unrated_count,
        iterations=npmle_res.iterations,
        converged=npmle_res.converged,
        global_var=npmle_res.global_var,
        prior_mean=npmle_res.prior_mean,
        prior_var=npmle_res.prior_var,
        ai_overlap_count=ai_res.overlap_count,
        ai_calib_slope=ai_res.slope,
        ai_calib_intercept=ai_res.intercept,
        ai_residual_var=ai_res.residual_var,
        score_min=score_min,
        score_max=score_max,
        score_mean=score_mean,
        dry_run=dry_run,
    )


def apply_incremental_rating(
    conn: psycopg.Connection[Any],
    instructor_id: int,
    new_score: float,
) -> tuple[int, float, float]:
    """Update one instructor's Welford state in O(1) for a future rating.

    Leaves global NPMLE refit decoupled so read paths stay O(1).
    """
    with conn.transaction():
        row = conn.execute(
            """
            SELECT rating_count, rating_mean, rating_m2
            FROM official.instructors
            WHERE id = %s
            FOR UPDATE
            """,
            (instructor_id,),
        ).fetchone()
        if row is None:
            raise ValueError(f"Instructor id={instructor_id} not found")

        new_count, new_mean, new_m2 = welford_update(int(row[0]), float(row[1]), float(row[2]), new_score)
        conn.execute(
            """
            UPDATE official.instructors
            SET rating_count = %s,
                rating_mean  = %s,
                rating_m2    = %s
            WHERE id = %s
            """,
            (new_count, new_mean, new_m2, instructor_id),
        )
        return new_count, new_mean, new_m2
