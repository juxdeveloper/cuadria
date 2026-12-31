# `aidata` — Chronos AI Batch Analysis Reference

> LLM-optimized architecture and operations guide for the `aidata` global CLI (`/usr/local/bin/aidata`) and the `chronos_ai` analysis package. Implements [CHRONOS.md](file:///home/ubuntu/chronos/CHRONOS.md) §5 (Data Analysis and AI Insights) by generating precomputed Spanish AI profiles into `ai.professor_insights`.

## 1. Overview

```text
official.instructors ─┐
augmented.mp_merged_profiles + mp_reviews ─┴─► chronos_ai (filter → select → prompt) ─► Bifrost gateway ─► free-tier LLM providers
                                                                                              │
                                                                  ai.professor_insights ◄─────┘ (strict JSON, reason-before-score)
```

- **Gateway**: the pre-installed [Bifrost](http://127.0.0.1:8080) daemon (`/v1/chat/completions`, virtual key `chronos-ai`, header `x-bf-vk`). Chronos never configures provider keys; they live only in `/home/ubuntu/.bifrost/.env` (`chmod 600`). `chronos_ai`/`aidata` only handle data and call Bifrost.
- **Prompt**: `PROMPT_VERSION = "v2.0-es"`, fully Spanish, ultra-compact (`1,972` chars / `~658` est. tokens system prompt + `~724` est. tokens strict JSON Schema = `~1,382` est. tokens fixed overhead). Enforces concrete inferred values for every field and explicitly forbids refusal phrases (`"no se puede determinar"`, `"no especificada"`, `"sin evidencia"`).
- **Output**: strict JSON (19 required fields, `extra="forbid"`, Pydantic v2 validation) where each metric emits `*_reason` **before** `*_score` (chain-of-thought-then-grade), followed by `expected_evaluation` (approximate percentages summing to 100% on separate lines + auto-normalized blank line `\n\n` + brief rationale), plus `advantages` / `disadvantages` (up to 10 each, deduplicated). `professor_score`, `difficulty_score`, and `global_score` (50/50) are computed deterministically by PostgreSQL `GENERATED ALWAYS` columns (see [DATABASE.md](file:///home/ubuntu/chronos/docs/DATABASE.md)).
- **Refusal protection**: `_FORBIDDEN_REFUSAL_RE` in [schemas.py](file:///home/ubuntu/chronos/chronos_ai/schemas.py) rejects any response containing `"no se puede determinar"`, `"no es posible determinar"`, `"no especificada"`, or `"no especificado"` in any `*_reason` or `expected_evaluation`, and requires `expected_evaluation` to start with a percentage line (`NN% ...`).
- **Reasoning & determinism**: `temperature=0.1` and `reasoning_effort="high"` by default (automatic fallback `xhigh`/`max` → `high` → omitted if a provider rejects it).

## 2. Layout

```text
chronos_ai/
├── config.py          # AISettings (env + CLI overrides)
├── schemas.py         # ReviewRecord, ProfessorInputBundle, ProfessorAnalysisOutput, strict JSON Schema
├── prompt.py          # SYSTEM_PROMPT_ES, noise filter, stratified review selection, per-comment format
├── db.py              # AIDatabase: candidates, bundle fetch, source hash, atomic save_insight
├── bifrost_client.py  # async httpx client (fallbacks, retries, auth fail-fast)
├── pipeline.py        # process_one_professor, run_batch
└── __main__.py        # `python -m chronos_ai preview|single|batch`
aidata/
├── cli.py             # single-letter commands (h u d f s n p r q m t)
├── daemon.py          # detached Unix-socket supervisor (.aidata/daemon.sock)
├── worker.py          # isolated job subprocess: parallel multi-provider pool
├── bifrost_admin.py   # provider specs, quotas/ETAs, enable/disable, priority router
├── store.py           # ops.aidata_* repository, job consolidation/in-place resume
├── ui.py              # Rich dashboard (strikeout exhausted providers, reset/deplete ETAs)
├── ipc.py, paths.py
db/migrations/005_aidata_jobs.sql
```

## 3. Input Pipeline (what is sent to the LLM)

Only the minimum evidence is sent. **Never sent**: SEP `cédula` data, emails, schedules, reviewer identity, or any official-schedule fields.

1. **Noise filtering before every request** (`SQL_USEFUL_REVIEW_FILTER` in SQL + `classify_review_noise()` in Python): blank, placeholders (`[comentario esperando revisión]`, `[comentario bloqueado]`…), punctuation/emoji/digits-only, repeated-letter garbage, trivial single words. ~80% of downloaded reviews are useful. Professors with 0 useful reviews are skipped automatically.
2. **Deduplication** of normalized review texts.
3. **Stratified selection** (only when over `CHRONOS_AI_MAX_REVIEWS`, default 500): 50% most recent, 30% most informative, 20% score extremes, ≤50% per subject.
4. **Token budget** (`CHRONOS_AI_MAX_INPUT_TOKENS`, default 45000; Groq auto-clamped to 5600).
5. **Prompt payload**: professor name, one summary line (review count, mandatory-attendance %, avg given grade, MisProfesores score/recommendation/difficulty, top 5 tags), then compact lines `[YYYY-MM | Materia | X/10 | facilidad Y/10] texto`.
6. **Idempotency**: `source_reviews_hash` (SHA-256 of all evidence) + `prompt_version` (`v2.0-es`); unchanged profiles with the current prompt version are skipped, while older prompt versions (e.g. `v1.0-es`) are automatically treated as stale/pending. `--force` re-analyzes unconditionally. Saves are atomic (previous row → `is_latest=false`, preserved for audit; new row inserted with `is_latest=true`).

## 4. `aidata` Command Reference

| Command | Action |
| :--- | :--- |
| `aidata h` | Rich help |
| `aidata u` | Start background daemon (recovers orphaned `running` jobs as `paused`) |
| `aidata d [--drain-queue]` | Graceful daemon stop after the active job finishes |
| `aidata f [job]` | Force stop daemon, or halt one job (3 s grace + `SIGKILL`) |
| `aidata s [job] [-w]` | Dashboard: jobs, progress, ETA, provider quotas; `s <job>` = detail + per-provider breakdown + log tail; `-w` live watch |
| `aidata n all [--test] [--school SLUG]` | Queue every unanalyzed/stale professor (optionally one school, e.g. `--school fsocial`) |
| `aidata n <ids...>` / `aidata n --failed` | Queue specific `official.instructors.id`s / retry failures |
| `aidata p [job]` | Cooperative pause (in-flight rows commit, resumable) |
| `aidata r [job] [--force]` | Resume **the same job row in place** (cumulative counters/ETA preserved via `metadata.history_offset`; no duplicate rows) |
| `aidata q` | Live Bifrost quota table |
| `aidata m [on\|off <provider> \| order <p1 p2 ...>]` | Enable/disable providers losslessly and reorder priority |
| `aidata t` | Dataset overview: eligible/pending/done/failed counts, noise breakdown, profiles by model |

Job options for `n`/`r`: `--test`, `--limit N`, `--concurrency N`, `--min-reviews N`, `--max-input-tokens N`, `--model M`, `--force`. Exit codes: `0` ok · `1` error · `2` already running/conflict.

Queued jobs run **one at a time, FIFO** (protects free quotas). Only one active job per `job_key` is allowed (partial unique index).

### Status dashboard semantics
- **Exhausted providers**: `EXH` badge, whole row struck through, the exhausted limit marked `!` (e.g. `199.4k/190k!`), plus an `EXHAUSTED NOW:` banner with the wait until it resets.
- **Reset** column: time until the blocking window (or next used window) resets, from Bifrost's `*_last_reset` + window (`1m`, `1h`, `24h`, `720h`=`30d`).
- **Deplete** column: projected time to exhaust a limit at the live burn rate (yellow/red when it will run out before its window resets).

## 5. Parallel Multi-Provider Engine (`aidata/worker.py`)

- Every **enabled** provider runs concurrently from one shared queue, each paced at `60/RPM × 1.05` and capped by free-plan concurrency (`ifm=2` across 2 rotating keys, `axforge=1`, `groq=1`, `vaaya=2`, `nvidia-nim=2`, `gemini=2`).
- Explicit `provider/model` is sent per request, so each worker is pinned to its provider (the Bifrost `chronos-priority-router` rule only matches the alias `model == 'chronos-router'` and is used for single-model/fallback mode).
- Errors (`429/5xx/timeouts`) trigger exponential cooldown (cap 300 s) and automatic re-queue to other providers; local Python errors fail only that professor.
- Daily/long-window exhausted providers stay in the pool and are re-checked against Bifrost every 600 s, resuming automatically on reset.
- Crash/restart safe: `aidata u` pauses orphaned jobs; `aidata r` resumes in place.

## 6. Bifrost Provider Setup (current state)

Rate limits are two-layer in Bifrost: per-VK short window (RPM/TPM) and per-model long window (RPD/TPD).

| Provider | Model(s) | Free-tier limits used | State |
| :--- | :--- | :--- | :--- |
| `nvidia-nim` | `qwen/qwen4-35b-a3b` (only reliable fast model; `minimax-m3.1-flash`, `inkling-2-small`, `glm-5.3-flash` time out; `deepseek-v4.1-flash` is EOL/410) | **40 RPM only** (no TPM/RPD/TPD caps); Bifrost timeout 90 s | **ON (P1)** |
| `ifm` | `IFM/K2-Horizon-375B-A23B` (512K ctx, **2 rotating API keys**: `ifm-primary` + `ifm-secondary`, `conc=2`) | 60 RPM · 1.2M tok/**hour** · 10k RPD · 10M TPD | **ON (P2)** |
| `axforge` | `glm-5.3-flash` (custom provider, 1 call at a time) | 30 RPM · **no RPD** · 3M tokens/30 d pool (1.3M used) | **ON (P3)** for `fingenieria`, auto-turned OFF before `fciencias` |
| `vaaya` | `deepseek/deepseek-v4-flash:free` (custom provider `https://vaaya.ai/api/llm`) | 28 RPM · 100k TPM · 500 RPD · 190k TPD | **ON (P4)**, `EXH` — auto-resumes after TPD reset |
| `groq` | `qwen/qwen3.8-27b` (max effort `high`) | 10 RPM · 7k ITPM / 1k OTPM · 95 RPD · 190k TPD | **OFF** (avoids 5,600-token context clamp) |
| `gemini` | `gemini-3.1-flash-lite` only (key allowlist) | 14 RPM · 240k TPM · 480 RPD · 3M TPD | OFF (re-enable with `aidata m on gemini`) |
| `runcrate` | `zai-org/GLM-5.3-Flash` | `free_tier_paused` (HTTP 503) | OFF |

Toggle with `aidata m on|off <provider>`; disabling is lossless (`blacklisted_models:["*"]`, limits/keys preserved). While a job runs, pause (`aidata p`), toggle, then `aidata r` so the pool picks up the new set.

## 7. Secrets

Never put keys in chat, code, or git. Provider keys → `/home/ubuntu/.bifrost/.env` (`chmod 600`, Bifrost reads them). Project `.env` only holds `BIFROST_BASE_URL`, `BIFROST_VIRTUAL_KEY`, and tuning knobs (see [.env.example](file:///home/ubuntu/chronos/.env.example)). `BIFROST_MODEL` is auto-synced by `aidata m` to the current priority-1 model.

## 8. Database (`ops` schema, migrations [005_aidata_jobs.sql](file:///home/ubuntu/chronos/db/migrations/005_aidata_jobs.sql) & [007_expected_evaluation.sql](file:///home/ubuntu/chronos/db/migrations/007_expected_evaluation.sql))

| Table | Purpose |
| :--- | :--- |
| `ops.aidata_jobs` | Job state, progress, tokens, ETA inputs, `metadata` (provider stats, `history_offset`, `run_started_at`) |
| `ops.aidata_failures` | Per-professor failures for `aidata n --failed` |
| `ops.aidata_daemon_state` | Daemon pid/status + persisted `router_config` (order, disabled) |
| `ai.professor_insights.expected_evaluation` | Added in migration `007`: nullable `TEXT` holding approximate percentage breakdown + `\n\n` + brief rationale (populated from `v2.0-es` onward) |

## 9. Current Progress Snapshot (2026-12-21)

Dataset: **`6,207` merged MP profiles**, **`5,831` eligible** (`≥ 1` useful review; `376` skipped), **`112,880` total reviews** (`89,705` useful).

`ai.professor_insights` (all prior `v1.0-es` rows kept safe with `is_latest=false` as replaced; exports/scoring strictly read `is_latest=true`): **`2,896` latest rows** total (`29` on `v2.0-es`, `2,867` stale `v1.0-es`, `2,935` never analyzed).

| Order | School | Status |
| :---: | :--- | :--- |
| 1 | `fingenieria` (`job #1`, `--force`, `v2.0-es`) | **Running** (`9/1210`, `axforge` ON) |
| 2 | `fciencias` | Automated transition watcher disables `axforge` after `#1` completes, then queues `school:fciencias --force` |
| 3 | `fsocial` | Queued automatically after `fciencias` (FIFO sequential) |
| — | `ffilosofia`, `fes_acatlan`, `fpoliticas`, `fes_aragon` | Pending (to be queued after if desired) |
| — | `fes_zaragoza` | No eligible professors (0 merged profiles) |

Watcher log: `.aidata/logs/chain_after_fingenieria.log`.

## 10. Tests

```bash
.venv/bin/python -m pytest -q tests/test_chronos_ai.py tests/test_aidata.py   # 13 tests
```
Covers schema ordering, `expected_evaluation` percentage/blank-line/refusal validation, review selection/noise filter, prompt rendering, source hash, Bifrost client fallbacks, DB round trip (`50/50` `global_score`), provider alias/slots/cooldown, quota ETAs + strikeout rendering, job consolidation and in-place resume.


## Automatic `real_score` recompute

When a job completes or pauses with `saved > 0`, [aidata/worker.py](file:///home/ubuntu/chronos/aidata/worker.py) calls `chronos_scoring.safe_recompute_scores()` once (non-throwing, advisory-locked, atomic). Raw AI scores are never modified. See [SCORING.md](file:///home/ubuntu/chronos/docs/SCORING.md). Workers started before this hook was added pick it up on their next job launch.
