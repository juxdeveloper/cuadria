# Cuadria (Chronos) Data Export & Encryption Reference

> Full-school tiered packaging from PostgreSQL 18 into public + AES-256-GCM encrypted static JSON payloads. Source of truth: [chronos_export/export.py](file:///home/ubuntu/chronos/chronos_export/export.py) and [chronos_export/crypto.py](file:///home/ubuntu/chronos/chronos_export/crypto.py).

## 1. Tiered Payload Model (`schema_version: 3`)

Every school under `frontend/data/{slug}/` is split so official data and live quotas remain **public & unencrypted**, while AI, MisProfesores, scoring, and cédula data are **AES-256-GCM encrypted** until Google Login:

| Tier | Output Path | Encryption | Contents |
| :--- | :--- | :---: | :--- |
| **Manifest** | `frontend/data/schools.json` | Public | All 8 schools, term, schedule model, counts, asset paths, `kid` |
| **Hot** | `frontend/data/{slug}/hot/quota.json` | Public | Live seat counts keyed by `offering_id` (only when `quota_realtime_supported = true`: `fciencias`, `fingenieria`, `fpoliticas`) |
| **Warm (Official)** | `frontend/data/{slug}/warm/official.json` | Public | Careers, study plans, subjects, public instructor names/IDs, offerings, normalized `schedule_blocks`, static quota (when non-realtime) |
| **Warm (Private)** | `frontend/data/{slug}/warm/private.json.enc` | **AES-256-GCM** | `scoring_by_instructor_id` (`real_score`, `rating_count`, `rating_mean`, `is_rated`; `real_score = null` for unrated), `mp_by_instructor_id`, `cedulas_by_instructor_id`, `npmle_meta` |
| **Cold (AI)** | `frontend/data/{slug}/cold/ai.json.enc` | **AES-256-GCM** | Latest `ai.professor_insights` keyed by `instructor_id` (strictly `is_latest = true`, ignoring older versions; includes `expected_evaluation` from `v2.0-es` onward) |

## 2. Encryption Envelope (Web Crypto API Compatible)

```json
{
  "v": 1,
  "alg": "AES-256-GCM",
  "kid": "<first 8 hex chars of SHA-256(key)>",
  "iv": "<base64 12-byte random nonce>",
  "ct": "<base64 ciphertext || 16-byte GCM tag>"
}
```

- The 256-bit Data Encryption Key (`CUADRIA_DATA_KEY`) is stored **only** in `.env` (`chmod 600`) and never exported into `frontend/`.
- In production, the key is released only after verifying the user's Google ID token server-side.
- On localhost, [chronos_export/serve.py](file:///home/ubuntu/chronos/chronos_export/serve.py) exposes `POST /api/dev/unlock` strictly on `127.0.0.1` so the dummy page decrypts `.enc` files directly in-browser via Web Crypto API.

- **Web Crypto note:** the envelope `alg` label is `AES-256-GCM`, but the browser algorithm name must be `'AES-GCM'` (with a 256-bit key) in both `crypto.subtle.importKey` and `decrypt`; `'AES-256-GCM'` throws `Algorithm: Unrecognized name`. The `iv` is the 12-byte nonce; `ct` already includes the 16-byte tag.
- Re-export after new data lands: `.venv/bin/python -m chronos_scoring recompute && .venv/bin/python -m chronos_export`.

## 3. Excluded Fields (Never Exported)

- `augmented.mp_reviews` (kept server-side for RAG)
- `augmented.sep_cedulas.raw_payload`
- `official.instructors.email`

## 4. Restricted `sem4` Gate (`fi_comp_2023_sem4`)

- FI Ingeniería en Computación Plan 2023 4° semestre is split out of the public `fingenieria` export into `.cdata/restricted/fi_comp_2023_sem4.enc` (and served via `/api/restricted/sem4` in [sem4.ts](file:///home/ubuntu/chronos/web/functions/api/restricted/sem4.ts) / `chronos_export/serve.py` strictly to whitelisted Google accounts).
- In the browser, [vault.worker.ts](file:///home/ubuntu/chronos/web/src/workers/vault.worker.ts) persists the encrypted `sem4` envelope as binary `ArrayBuffer` (`id: 'fingenieria:sem4'`) with its own non-extractable `CryptoKey` (`kid: '__cuadria_sem4__'`, `extractable: false`), hot-merges it into `fingenieria` on restore/refresh, and wipes both entries on logout or HTTP `403`.

## 5. Browser Vault Storage & Cloudflare Pages Functions

- **Binary IndexedDB cache (`cuadria_db`):** newly fetched `.enc` payloads are persisted in `encBlobs` as raw binary `iv` + `ct` `ArrayBuffer` fields (with exact `version` from `manifest_exported_at`), keeping legacy `raw` JSON fallback. All imported keys use `extractable: false`.
- **Production static deploy:** Cloudflare Pages deploys must copy `frontend/data/` into `web/dist/data/` before `wrangler pages deploy dist --project-name=cuadria-juxdeveloper`; otherwise SPA fallback serves `index.html` for `/data/*`.
- **Edge APIs (`web/functions/api/`):**
  - `_googleAuth.ts` — Local Google ID token verification via cached Google JWKS + Web Crypto RS256 (with `tokeninfo` fallback).
  - `session/unlock.ts` — Verifies Google ID token and releases the AES-256-GCM data key (`kid`, `key_b64`).
  - `restricted/sem4.ts` — Whitelist-gated delivery of `fi_comp_2023_sem4.enc` and its key.
  - `profile.ts` — Compressed profile sync (`v1.<deflate+base64url>`) stored in Firestore keyed by verified Google `sub`.
  - `rag/chat.ts` — Proxies Cuadrix RAG requests to the private Oracle backend via Cloudflare Tunnel.
  - `rag/quota.ts` — Returns real CDMX daily Cuadrix quota from PostgreSQL on Oracle (unlimited strictly for `juxdeveloper@gmail.com`).
- `official.schedule_blocks.raw_schedule`
- `ops.*`, `app.*`, `ai.rag_documents`

## 4. Commands

```bash
# Export all 8 schools (REPEATABLE READ READ ONLY snapshot)
.venv/bin/python -m chronos_export

# Export specific school(s)
.venv/bin/python -m chronos_export --school fingenieria --school fciencias

# Run localhost dummy test server (SSH tunnel: ssh -L 8787:127.0.0.1:8787 user@host)
.venv/bin/python -m chronos_export.serve --port 8787

# Security & leak verification tests
.venv/bin/python -m pytest tests/test_export_encryption.py -v
```

Legacy 2-professor preview script remains in [chronos_export/preview.py](file:///home/ubuntu/chronos/chronos_export/preview.py).
