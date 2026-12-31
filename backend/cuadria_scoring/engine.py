"""Pure NumPy Global 1D Kiefer-Wolfowitz NPMLE scoring & Bayesian AI update.

Implements the exact specification:
  1. Incremental O(1) Welford running statistics (count, mean, m2).
  2. Global within-entity variance sigma_global^2 with positive fallback.
  3. Pooled variance sigma_hat_i^2 with shrinkage weight nu_0 and SE_i.
  4. Vectorized Normal likelihood matrix across a uniform [0, 10] grid
     computed in log-space with 1e-300 underflow guards.
  5. Vectorized Expectation-Maximization (EM) loop for the empirical prior g.
  6. Posterior mean & posterior variance extraction.
  7. Precision-weighted Bayesian AI update (Proposal 2): calibrates AI scores
     onto the MP NPMLE scale via OLS and combines using inverse-variance weights.
"""

from __future__ import annotations

from dataclasses import dataclass
import math
import numpy as np

SCORE_MIN = 0.0
SCORE_MAX = 10.0
EPS = 1e-300
DEFAULT_GLOBAL_VAR_FALLBACK = 1.0
DEFAULT_AI_MIN_OVERLAP = 10
DEFAULT_AI_RESIDUAL_VAR_FLOOR = 0.05


@dataclass(frozen=True)
class NPMLEConfig:
    """Hyperparameters for the Global 1D NPMLE engine."""

    grid_size: int = 201
    nu_0: float = 5.0
    max_iter: int = 2000
    tol: float = 1e-5
    default_global_var: float = DEFAULT_GLOBAL_VAR_FALLBACK
    min_ai_overlap: int = DEFAULT_AI_MIN_OVERLAP
    ai_residual_var_floor: float = DEFAULT_AI_RESIDUAL_VAR_FLOOR

    def __post_init__(self) -> None:
        if self.grid_size < 2:
            raise ValueError(f"grid_size must be >= 2, got {self.grid_size}")
        if self.nu_0 <= 0.0:
            raise ValueError(f"nu_0 must be > 0, got {self.nu_0}")
        if self.max_iter < 1:
            raise ValueError(f"max_iter must be >= 1, got {self.max_iter}")
        if self.tol <= 0.0:
            raise ValueError(f"tol must be > 0, got {self.tol}")
        if self.default_global_var <= 0.0:
            raise ValueError(f"default_global_var must be > 0, got {self.default_global_var}")


@dataclass(frozen=True)
class NPMLEResult:
    """Output of a pure Global 1D NPMLE pass."""

    scores: np.ndarray           # (N,) float64 posterior means (prior_mean for n == 0)
    posterior_vars: np.ndarray   # (N,) float64 posterior variances (prior_var for n == 0)
    grid: np.ndarray             # (M,) float64 uniform support points on [0.0, 10.0]
    prior_weights: np.ndarray    # (M,) float64 learned prior g (sum = 1)
    global_var: float            # computed sigma_global^2
    prior_mean: float            # sum(g * grid)
    prior_var: float             # sum(g * (grid - prior_mean)^2)
    iterations: int
    converged: bool
    rated_count: int
    unrated_count: int


@dataclass(frozen=True)
class AICalibrationResult:
    """Output of the precision-weighted Bayesian AI update (Proposal 2)."""

    scores: np.ndarray           # (N,) float64 final blended scores (NaN/unchanged if unrated)
    ai_calibrated: np.ndarray    # (N,) float64 calibrated AI scores on MP scale (NaN if no AI)
    overlap_count: int
    slope: float | None
    intercept: float | None
    residual_var: float | None


def welford_update(
    count: int,
    mean: float,
    m2: float,
    new_value: float,
) -> tuple[int, float, float]:
    """Update (count, mean, m2) in O(1) using Welford's online algorithm."""
    x = float(new_value)
    if not math.isfinite(x):
        raise ValueError(f"Rating value must be finite, got {new_value!r}")
    if x < SCORE_MIN or x > SCORE_MAX:
        raise ValueError(f"Rating value must be in [{SCORE_MIN}, {SCORE_MAX}], got {x}")
    if count < 0:
        raise ValueError(f"count must be >= 0, got {count}")
    if m2 < 0.0:
        raise ValueError(f"m2 must be >= 0, got {m2}")

    n = int(count) + 1
    if n == 1:
        return 1, x, 0.0

    delta = x - float(mean)
    new_mean = float(mean) + delta / n
    delta2 = x - new_mean
    new_m2 = max(0.0, float(m2) + delta * delta2)
    return n, new_mean, new_m2


def fit_npmle_1d(
    counts: np.ndarray,
    means: np.ndarray,
    m2s: np.ndarray,
    cfg: NPMLEConfig | None = None,
) -> NPMLEResult:
    """Fit the Global 1D Kiefer-Wolfowitz NPMLE with pooled variance & EM."""
    if cfg is None:
        cfg = NPMLEConfig()

    counts_arr = np.asarray(counts, dtype=np.int64)
    means_arr = np.asarray(means, dtype=np.float64)
    m2s_arr = np.asarray(m2s, dtype=np.float64)

    n_total = counts_arr.shape[0]
    if means_arr.shape != (n_total,) or m2s_arr.shape != (n_total,):
        raise ValueError("counts, means, and m2s must all have the same 1D shape (N,)")

    grid = np.linspace(SCORE_MIN, SCORE_MAX, cfg.grid_size, dtype=np.float64)
    uniform_prior = np.full(cfg.grid_size, 1.0 / cfg.grid_size, dtype=np.float64)

    rated_mask = counts_arr > 0
    rated_count = int(np.count_nonzero(rated_mask))
    unrated_count = n_total - rated_count

    if rated_count == 0:
        prior_mean = float(np.sum(uniform_prior * grid))
        prior_var = float(np.sum(uniform_prior * (grid - prior_mean) ** 2))
        return NPMLEResult(
            scores=np.full(n_total, prior_mean, dtype=np.float64),
            posterior_vars=np.full(n_total, prior_var, dtype=np.float64),
            grid=grid,
            prior_weights=uniform_prior,
            global_var=float(cfg.default_global_var),
            prior_mean=prior_mean,
            prior_var=prior_var,
            iterations=0,
            converged=True,
            rated_count=0,
            unrated_count=unrated_count,
        )

    n_r = counts_arr[rated_mask].astype(np.float64)
    x_r = np.clip(means_arr[rated_mask], SCORE_MIN, SCORE_MAX)
    m2_r = np.maximum(m2s_arr[rated_mask], 0.0)
    dof_r = np.maximum(n_r - 1.0, 0.0)

    # 1. Global within-entity variance (safe fallback if total dof == 0)
    total_dof = float(np.sum(dof_r))
    if total_dof > 0.0:
        raw_global_var = float(np.sum(m2_r)) / total_dof
        global_var = raw_global_var if raw_global_var > EPS else float(cfg.default_global_var)
    else:
        global_var = float(cfg.default_global_var)

    # 2. Pooled variance & Standard Error for rated entities
    pooled_var = (m2_r + cfg.nu_0 * global_var) / (dof_r + cfg.nu_0)
    pooled_var = np.maximum(pooled_var, EPS)
    se_r = np.sqrt(pooled_var / n_r)
    se_var = np.maximum(se_r * se_r, EPS)

    # 3. Likelihood matrix L (R, M) stabilized in log-space to prevent underflow
    diff = x_r[:, np.newaxis] - grid[np.newaxis, :]
    log_L = -0.5 * (diff * diff) / se_var[:, np.newaxis]
    log_L -= np.max(log_L, axis=1, keepdims=True)
    L = np.exp(log_L)

    # 4. Global Prior Fit via vectorized EM loop
    g = uniform_prior.copy()
    converged = False
    iters_run = 0
    for it in range(1, cfg.max_iter + 1):
        iters_run = it
        weighted = L * g[np.newaxis, :]
        denom = np.sum(weighted, axis=1, keepdims=True)
        denom = np.maximum(denom, EPS)
        P = weighted / denom

        g_new = np.mean(P, axis=0)
        g_sum = float(np.sum(g_new))
        if g_sum > EPS:
            g_new = g_new / g_sum
        else:
            g_new = uniform_prior.copy()

        max_delta = float(np.max(np.abs(g_new - g)))
        g = g_new
        if max_delta < cfg.tol:
            converged = True
            break

    # Final posterior using the converged prior g
    weighted = L * g[np.newaxis, :]
    denom = np.maximum(np.sum(weighted, axis=1, keepdims=True), EPS)
    P = weighted / denom

    # 5. Posterior mean & posterior variance extraction
    prior_mean = float(np.clip(np.sum(g * grid), SCORE_MIN, SCORE_MAX))
    prior_var = float(np.maximum(np.sum(g * (grid - prior_mean) ** 2), EPS))

    rated_means = np.clip(P @ grid, SCORE_MIN, SCORE_MAX)
    rated_diff = grid[np.newaxis, :] - rated_means[:, np.newaxis]
    rated_vars = np.maximum(np.sum(P * (rated_diff * rated_diff), axis=1), EPS)

    scores = np.full(n_total, prior_mean, dtype=np.float64)
    posterior_vars = np.full(n_total, prior_var, dtype=np.float64)
    scores[rated_mask] = rated_means
    posterior_vars[rated_mask] = rated_vars

    return NPMLEResult(
        scores=scores,
        posterior_vars=posterior_vars,
        grid=grid,
        prior_weights=g,
        global_var=global_var,
        prior_mean=prior_mean,
        prior_var=prior_var,
        iterations=iters_run,
        converged=converged,
        rated_count=rated_count,
        unrated_count=unrated_count,
    )


def bayesian_ai_update(
    mp_scores: np.ndarray,
    mp_vars: np.ndarray,
    ai_scores: np.ndarray,
    rated_mask: np.ndarray,
    *,
    min_overlap: int = DEFAULT_AI_MIN_OVERLAP,
    residual_var_floor: float = DEFAULT_AI_RESIDUAL_VAR_FLOOR,
) -> AICalibrationResult:
    """Calibrate AI scores onto the MP NPMLE scale and blend by inverse variance.

    For rated professors with both MP NPMLE (mu_mp, var_mp) and AI global score:
      1. Fit OLS linear mapping y_hat = a * ai + b on the overlapping rated set.
      2. Estimate excess residual noise variance:
           tau2 = max(mean((y_hat - mu_mp)^2) - mean(var_mp), floor)
      3. Conjugate Normal-Normal update:
           real = (mu_mp / var_mp + y_hat / tau2) / (1 / var_mp + 1 / tau2)
    """
    mp_s = np.asarray(mp_scores, dtype=np.float64)
    mp_v = np.maximum(np.asarray(mp_vars, dtype=np.float64), EPS)
    ai_raw = np.asarray(ai_scores, dtype=np.float64)
    r_mask = np.asarray(rated_mask, dtype=bool)

    ai_valid = np.isfinite(ai_raw)
    overlap_mask = r_mask & ai_valid
    overlap_count = int(np.count_nonzero(overlap_mask))

    out_scores = mp_s.copy()
    ai_calibrated = np.full_like(ai_raw, np.nan, dtype=np.float64)

    if overlap_count < max(2, int(min_overlap)):
        return AICalibrationResult(
            scores=out_scores,
            ai_calibrated=ai_calibrated,
            overlap_count=overlap_count,
            slope=None,
            intercept=None,
            residual_var=None,
        )

    x = ai_raw[overlap_mask]
    y = mp_s[overlap_mask]
    v_ov = mp_v[overlap_mask]

    x_mean = float(np.mean(x))
    y_mean = float(np.mean(y))
    x_var = float(np.mean((x - x_mean) ** 2))

    if x_var <= 1e-12:
        slope = 0.0
        intercept = y_mean
    else:
        cov_xy = float(np.mean((x - x_mean) * (y - y_mean)))
        slope = cov_xy / x_var
        if slope <= 0.0:
            # Degenerate/inverted AI signal: safely fall back to pure MP NPMLE
            return AICalibrationResult(
                scores=out_scores,
                ai_calibrated=ai_calibrated,
                overlap_count=overlap_count,
                slope=None,
                intercept=None,
                residual_var=None,
            )
        intercept = y_mean - slope * x_mean

    ai_cal_ov = np.clip(slope * x + intercept, SCORE_MIN, SCORE_MAX)
    resid_sq = (ai_cal_ov - y) ** 2

    # Estimate true AI residual variance against the most precise MP posterior means
    # (avoids double-counting shrinkage when low-n posterior means pull toward prior).
    hi_conf = v_ov <= 0.15
    if int(np.count_nonzero(hi_conf)) >= 20:
        tau2 = max(float(np.mean(resid_sq[hi_conf]) - np.mean(v_ov[hi_conf])), float(residual_var_floor))
    else:
        tau2 = max(float(np.mean(resid_sq)), float(residual_var_floor))

    # Populate calibrated AI scores for all valid AI rows
    ai_calibrated[ai_valid] = np.clip(slope * ai_raw[ai_valid] + intercept, SCORE_MIN, SCORE_MAX)

    # Precision-weighted update strictly for rated professors that also have AI
    prec_mp = 1.0 / mp_v[overlap_mask]
    prec_ai = 1.0 / tau2
    blended = (mp_s[overlap_mask] * prec_mp + ai_cal_ov * prec_ai) / (prec_mp + prec_ai)
    out_scores[overlap_mask] = np.clip(blended, SCORE_MIN, SCORE_MAX)

    return AICalibrationResult(
        scores=out_scores,
        ai_calibrated=ai_calibrated,
        overlap_count=overlap_count,
        slope=float(slope),
        intercept=float(intercept),
        residual_var=float(tau2),
    )
