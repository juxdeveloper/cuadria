# Cuadria Unified Scraping Framework Reference

> LLM-optimized architecture and CLI reference. Original specs and raw samples remain untouched in `scrap/`.

## 1. Module Layout (Single Responsibility Principle)

```text
cuadria_scrapers/
├── config.py                  # .env loader & logging setup
├── models.py                  # Immutable dataclasses (OfferingInput, InstructorInput, ScheduleBlockInput, ...)
├── normalize.py               # Pure text/name/title/day/time/LICENCIATURA/SHA-256 helpers
├── http_client.py             # Resilient stdlib HTTP client (rate limit, retries, backoff, TLS, cookies, gzip)
├── db.py                      # Pooled psycopg v3 repository (atomic batch upserts, checkpoints, fuzzy linking, merging)
├── base.py                    # Parent classes: BaseScraper & BaseSchoolScraper (SIGINT/SIGTERM, runs, checkpoints)
├── cli.py                     # Unified CLI entrypoint (`python -m cuadria_scrapers ...`)
├── schools/                   # Modular child scrapers (1 file per UNAM school, inheriting BaseSchoolScraper)
│   ├── __init__.py            # SCHOOL_SCRAPERS registry
│   ├── fingenieria.py         # Facultad de Ingeniería (static JS catalog + per-subject HTML, live quota, L+ linking)
│   ├── fciencias.py           # Facultad de Ciencias (Drupal 10 SSR JSON, helpers, per-person blocks, live quota)
│   ├── ffilosofia.py          # Facultad de Filosofía y Letras (TLS bypass, AYDTE. helpers, emails, syllabus PDFs)
│   ├── fpoliticas.py          # FCPyS (7 areas, ISO-8859-1, live Insc./Disp./<meter>, async A DISTANCIA)
│   ├── fsocial.py             # ENTS (single SSR dump, Escolarizado/Abierta/A distancia, shifts, semesters)
│   ├── fes_acatlan.py         # FES Acatlán (TLS bypass, 3-step ASP cookie session, NUL strip, multi-block ' y ')
│   ├── fes_aragon.py          # FES Aragón (direct JSON API queysA.php, HTML entity unescape, static cupo)
│   └── fes_zaragoza.py        # FES Zaragoza (SAEF iframe FullCalendar inline JSON, sub-sections)
└── external/                  # Augmented-data scrapers (inheriting BaseScraper)
    ├── misprofesores.py       # Steps 2-6: univs -> link inst -> profs -> link profs -> profiles+merge
    └── cedula.py              # Steps 7-8: SEP JWT client, LICENCIATURA EN filter, disambiguate & link
```

---

## 2. End-to-End Pipeline Workflow (Steps 1–8)

```mermaid
flowchart TD
    S1["Step 1: Official UNAM Schools<br/>(8 child scrapers -> official.*)"]
    S2["Step 2: MisProfesores Universities<br/>(augmented.mp_universities)"]
    S3["Step 3: Fuzzy-Link Institutions<br/>(linking.institution_mp_universities)"]
    S4["Step 4: MisProfesores Professors<br/>(only linked UNAM universities -> augmented.mp_professors)"]
    S5["Step 5: Fuzzy-Link Instructors<br/>(linking.instructor_mp_profiles)"]
    S6["Step 6: MisProfesores Profiles & Merge<br/>(augmented.mp_reviews + augmented.mp_merged_profiles)"]
    S7["Step 7: Fetch SEP Cédula Profesional<br/>(filter LICENCIATURA EN -> augmented.sep_cedulas)"]
    S8["Step 8: Disambiguate & Link Cédulas<br/>(exact name + UNAM/CDMX + earliest year -> linking.instructor_cedulas)"]

    S1 --> S3
    S1 --> S5
    S1 --> S7
    S2 --> S3
    S3 --> S4
    S4 --> S5
    S5 --> S6
    S7 --> S8
```

---

## 3. Running Scrapers (Unified CLI or Individual Scripts)

Always activate `.venv` or invoke `.venv/bin/python`:

```bash
# 0. Apply pending SQL migrations (idempotent)
.venv/bin/python -m cuadria_scrapers migrate

# Step 1: Official UNAM schools (all 8 or one at a time)
.venv/bin/python -m cuadria_scrapers schools --all
.venv/bin/python -m cuadria_scrapers school fingenieria
.venv/bin/python -m cuadria_scrapers.schools.fciencias --limit 5

# Steps 2-6: misprofesores.com (full pipeline or one step at a time)
.venv/bin/python -m cuadria_scrapers misprofesores --step all
.venv/bin/python -m cuadria_scrapers misprofesores --step universities        # Step 2
.venv/bin/python -m cuadria_scrapers misprofesores --step link-institutions   # Step 3
.venv/bin/python -m cuadria_scrapers misprofesores --step professors          # Step 4
.venv/bin/python -m cuadria_scrapers misprofesores --step link-professors     # Step 5
.venv/bin/python -m cuadria_scrapers misprofesores --step profiles            # Step 6

# Steps 7-8: SEP Cédula Profesional (fetch, disambiguate & link earliest LICENCIATURA EN degree)
.venv/bin/python -m cuadria_scrapers cedula
```

### Resumability & Flags
- **Default (`resume=True`)**: Skips units already marked `completed` in `ops.scrape_checkpoints`. Safe to interrupt with `Ctrl+C` (`SIGINT`) or `SIGTERM` and re-run without data loss or duplication.
- `--no-resume`: Clears checkpoints for the current term/step and re-scrapes from scratch.
- `--limit N`: Caps units/profiles/instructors processed (ideal for smoke testing).

---

## 4. Data Integrity & Keyword Matching Guarantees

1. **3-Layer Institution Keyword Matching (Step 3)**: Configured per school inside `official.institutions.scraping_config -> mp_match_rules` ([004_mp_keyword_matching.sql](file:///home/ubuntu/chronos/db/migrations/004_mp_keyword_matching.sql)):
   - `include_regex`: faculty/campus names, abbreviations, and common student variants (e.g. `FI UNAM`, `FCPyS`, `FFyL`, `ENTS`, `ENEP Acatlán`).
   - `include_unam_umbrella`: `true` for CU faculties so generic `UNAM` / `U.N.A.M.` CDMX entries (including `UNAM_1059`) are linked too; `false` for FES campuses.
   - `location_exclude_regex` + `exclude_regex`: blocks other states, other universities (`IPN`, `UAM`, `UAEM`, etc.), and other UNAM faculties.
2. **Atomic Per-Unit Transactions**: Each school unit (subject, plan, area, or group) upserts its offerings, instructors, schedule blocks, quota delta snapshots, and checkpoint inside a single PostgreSQL transaction (`db.persist_offerings_batch`).
2. **Stale Reconciliation Guard**: Offerings missing from the portal are marked `is_active = false` **only** when a full run (`limit=None`) completes with `errors == 0`.
3. **Zero Duplicate Reviews**: `augmented.mp_reviews` keys every review on `(mp_professor_id, content_hash)` (SHA-256 of normalized date, subject, scores, and comment).
4. **Aggregated MisProfesores Profiles**: `db.rebuild_mp_merged_profiles()` merges multiple fuzzy-matched profiles per official instructor into `augmented.mp_merged_profiles` using rating-weighted averages, summed tag counts, and `source_slugs[]` provenance.
5. **SEP Disambiguation**: Filters strictly to `LICENCIATURA EN...`, prefers exact normalized full name -> UNAM/CDMX institution -> earliest `year_issued`, and records `is_ambiguous = true` when multiple distinct CURPs match.

---

## 5. Testing

```bash
.venv/bin/pytest -v tests/
```
- [tests/test_normalize.py](file:///home/ubuntu/chronos/tests/test_normalize.py): Normalization, name splitting, schedule parsing, license filtering.
- [tests/test_school_parsers.py](file:///home/ubuntu/chronos/tests/test_school_parsers.py): Offline parser verification against all 8 real `scrap/schools/*/sample_response.raw` payloads.
- [tests/test_external_logic.py](file:///home/ubuntu/chronos/tests/test_external_logic.py): MisProfesores parsers & SEP disambiguation logic.
- [tests/test_db_integration.py](file:///home/ubuntu/chronos/tests/test_db_integration.py): Live PostgreSQL 18 idempotency, quota deltas, MP merging, and SEP linking.


## Automatic `real_score` recompute

`rebuild_mp_merged_profiles()` in [cuadria_scrapers/db.py](file:///home/ubuntu/chronos/cuadria_scrapers/db.py) calls `safe_recompute_scores(dsn)` once at the end when `merged_count > 0`. See [SCORING.md](file:///home/ubuntu/chronos/docs/SCORING.md).
