"""Unit tests for the Global 1D NPMLE + Bayesian AI scoring engine."""

from __future__ import annotations

import numpy as np
import pytest

from chronos_scoring.engine import (
    NPMLEConfig,
    bayesian_ai_update,
    fit_npmle_1d,
    welford_update,
)


def test_welford_matches_batch_numpy() -> None:
    rng = np.random.default_rng(42)
    samples = np.clip(rng.normal(7.2, 1.8, size=150), 0.0, 10.0)

    c, m, m2 = 0, 0.0, 0.0
    for x in samples:
        c, m, m2 = welford_update(c, m, m2, float(x))

    assert c == len(samples)
    assert np.isclose(m, np.mean(samples), atol=1e-12)
    expected_m2 = float(np.sum((samples - np.mean(samples)) ** 2))
    assert np.isclose(m2, expected_m2, atol=1e-10)


def test_welford_rejects_out_of_range() -> None:
    with pytest.raises(ValueError):
        welford_update(0, 0.0, 0.0, 10.1)
    with pytest.raises(ValueError):
        welford_update(0, 0.0, 0.0, -0.5)
    with pytest.raises(ValueError):
        welford_update(0, 0.0, 0.0, float("nan"))


def test_npmle_small_sample_shrinkage() -> None:
    # Population mostly around 7.0, plus two 10.0 entities: n=1 vs n=100
    counts = np.array([20] * 40 + [1, 100], dtype=np.int64)
    means = np.array([7.0] * 40 + [10.0, 10.0], dtype=np.float64)
    m2s = np.array([2.0 * 19] * 40 + [0.0, 0.5 * 99], dtype=np.float64)

    res = fit_npmle_1d(counts, means, m2s, NPMLEConfig(grid_size=201, nu_0=5.0, max_iter=2000, tol=1e-5))
    assert res.converged
    assert np.isclose(np.sum(res.prior_weights), 1.0, atol=1e-9)
    assert np.all((res.scores >= 0.0) & (res.scores <= 10.0))

    score_n1 = res.scores[-2]
    score_n100 = res.scores[-1]
    assert score_n1 < score_n100
    assert score_n100 > 9.5
    assert score_n1 < 9.5


def test_npmle_variance_awareness_and_zero_variance_protection() -> None:
    # Two identical means (9.0) with same n=10: low variance vs high variance
    # Plus a zero-variance streak (n=2, m2=0) to confirm no division-by-zero / NaN
    counts = np.array([25] * 30 + [10, 10, 2], dtype=np.int64)
    means = np.array([6.5] * 30 + [9.0, 9.0, 10.0], dtype=np.float64)
    m2s = np.array([3.0 * 24] * 30 + [0.1, 80.0, 0.0], dtype=np.float64)

    res = fit_npmle_1d(counts, means, m2s, NPMLEConfig(grid_size=101, nu_0=5.0))
    assert np.all(np.isfinite(res.scores))
    assert np.all(np.isfinite(res.posterior_vars))
    # Low variance entity stays closer to 9.0 than high variance entity
    assert res.scores[-3] > res.scores[-2]
    assert res.scores[-1] < 10.0


def test_npmle_unrated_and_edge_cases() -> None:
    # All unrated
    res_empty = fit_npmle_1d(
        np.array([0, 0, 0], dtype=np.int64),
        np.array([0.0, 0.0, 0.0], dtype=np.float64),
        np.array([0.0, 0.0, 0.0], dtype=np.float64),
    )
    assert res_empty.rated_count == 0
    assert res_empty.unrated_count == 3
    assert np.allclose(res_empty.scores, 5.0)

    # All n=1 (total dof == 0 -> uses positive global_var fallback)
    cfg = NPMLEConfig(default_global_var=1.5)
    res_dof0 = fit_npmle_1d(
        np.array([1, 1, 0], dtype=np.int64),
        np.array([0.0, 10.0, 0.0], dtype=np.float64),
        np.array([0.0, 0.0, 0.0], dtype=np.float64),
        cfg,
    )
    assert res_dof0.global_var == pytest.approx(1.5)
    assert np.all(np.isfinite(res_dof0.scores))
    # Unrated entity equals global prior mean
    assert res_dof0.scores[2] == pytest.approx(res_dof0.prior_mean)


def test_bayesian_ai_update_calibrates_scale_and_weights_by_precision() -> None:
    rng = np.random.default_rng(7)
    n = 50
    mp_scores = np.clip(rng.normal(7.5, 1.0, size=n), 0.0, 10.0)
    # AI systematically 1.1 points lower with mild noise
    ai_scores = np.clip(mp_scores - 1.1 + rng.normal(0.0, 0.25, size=n), 0.0, 10.0)
    # Entity 0 has huge uncertainty (small n); entity 1 has tiny uncertainty (huge n)
    mp_vars = np.full(n, 0.15, dtype=np.float64)
    mp_vars[0] = 2.0
    mp_vars[1] = 0.01
    mp_scores[0] = 5.0
    ai_scores[0] = 8.0 - 1.1  # calibrated ~8.0
    mp_scores[1] = 5.0
    ai_scores[1] = 8.0 - 1.1  # calibrated ~8.0
    rated_mask = np.ones(n, dtype=bool)

    ai_res = bayesian_ai_update(mp_scores, mp_vars, ai_scores, rated_mask, min_overlap=10)
    assert ai_res.slope is not None and ai_res.slope > 0.5
    assert ai_res.overlap_count == n

    # Entity 0 (uncertain MP) should move much closer to calibrated AI than entity 1 (confident MP)
    shift_uncertain = abs(ai_res.scores[0] - mp_scores[0])
    shift_confident = abs(ai_res.scores[1] - mp_scores[1])
    assert shift_uncertain > shift_confident * 5.0
    assert np.all((ai_res.scores >= 0.0) & (ai_res.scores <= 10.0))


def test_bayesian_ai_update_skips_when_insufficient_overlap() -> None:
    mp_scores = np.array([6.0, 8.0, 7.0])
    mp_vars = np.array([0.2, 0.2, 0.2])
    ai_scores = np.array([5.0, np.nan, np.nan])
    rated_mask = np.array([True, True, True])

    res = bayesian_ai_update(mp_scores, mp_vars, ai_scores, rated_mask, min_overlap=10)
    assert res.slope is None
    assert np.allclose(res.scores, mp_scores)
