# Cuadria Reliability Scoring (`cuadria_scoring`)

> Concise reference for the high-reliability `official.instructors.real_score` column. Implementation: [cuadria_scoring/engine.py](file:///home/ubuntu/chronos/cuadria_scoring/engine.py), schema: [006_npmle_real_score.sql](file:///home/ubuntu/chronos/db/migrations/006_npmle_real_score.sql).

## 1. Overview

`real_score` (`0.00–10.00`, `NULL` for unrated instructors) combines MisProfesores student ratings with AI `global_score` in two stages:

1. **Stage 1 — Global 1D Kiefer-Wolfowitz NPMLE (MP ratings)**
   - Uses O(1) Welford running stats on `official.instructors` (`rating_count`, `rating_mean`, `rating_m2`).
   - Global within-professor variance $\sigma_{\text{global}}^2 = \sum M_{2,i} / \sum \max(n_i - 1, 0)$ (fallback `1.0`).
   - Pooled variance with shrinkage weight $\nu_0 = 5.0$: $\hat{\sigma}_i^2 = (M_{2,i} + \nu_0 \sigma_{\text{global}}^2) / (\max(n_i - 1, 0) + \nu_0)$, $\text{SE}_i = \sqrt{\hat{\sigma}_i^2 / n_i}$.
   - Fits empirical prior `g` on a uniform 201-point grid over `[0, 10]` via vectorized EM (`max_iter = 2000`, `tol = 1e-5`, log-space stabilized).
   - Extracts posterior mean $\mu_{\text{mp},i}$ and variance $\text{Var}_{\text{mp},i}$. Unrated professors (`rating_count = 0`) stay `real_score = NULL`.

2. **Stage 2 — Precision-Weighted Bayesian AI Update**
   - Fits OLS mapping $\hat{y}_i = a \cdot \text{ai}_i + b$ on overlapping rated instructors with AI `global_score` (minimum overlap `10`; falls back to pure MP NPMLE if degenerate/negative slope).
   - Estimates excess AI residual variance $\tau^2$ against high-confidence MP estimates ($\text{Var}_{\text{mp}} \le 0.15$ when $\ge 20$ exist), floored at `0.05`.
   - Conjugate Normal-Normal blend:
     $$\text{real\_score}_i = \frac{\mu_{\text{mp},i}/\text{Var}_{\text{mp},i} + \hat{y}_i/\tau^2}{1/\text{Var}_{\text{mp},i} + 1/\tau^2}$$

## 2. Persistence & Export

- **Per-instructor state**: `official.instructors` (`rating_count`, `rating_mean`, `rating_m2`, `real_score`).
- **Model artifact**: single row `ops.npmle_state` (`id = 1`) storing `grid`, `prior_weights`, `global_var`, `prior_mean`, convergence metadata, and `ai_calib_*`.
- **Frontend export**: included in `frontend/data/{slug}/warm/private.json.enc` (AES-256-GCM encrypted; see [EXPORT.md](file:///home/ubuntu/chronos/docs/EXPORT.md)).

## 3. Fitted Snapshot (`ops.npmle_state`, `2026-12-20 20:00 UTC`)

| Metric | Value |
| :--- | :--- |
| Rated / Unrated | `5,981` / `4,452` |
| EM iterations / Converged | `1,579` / `true` |
| `global_var` ($\sigma_{\text{global}}^2$) | `6.33` |
| `prior_mean` | `7.46` |
| AI overlap | `1,746` |
| AI `slope` / `intercept` / `residual_var` ($\tau^2$) | `0.730` / `2.825` / `0.523` |

## 4. Usage

```bash
.venv/bin/python -m cuadria_scoring
```
