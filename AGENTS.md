# AGENTS.md — Cuadria Repository Guide

> This file is optimized for AI coding agents and human contributors. It maps the repository layout, module boundaries, local commands, and strict security rules.

## Repository Structure

```text
cuadria/
├── README.md                  # Project overview, architecture diagram, and quick start
├── AGENTS.md                  # This agent & contributor navigation guide
├── LICENSE                    # PolyForm Noncommercial License 1.0.0
├── .gitignore                 # Excludes secrets, .env, keys, SQL schemas, DB dumps, and build artifacts
├── .env.example               # Backend environment variable template
├── backend/                   # Python 3.12+ backend services, scrapers, AI pipelines & tests
│   ├── requirements.txt       # Python dependencies
│   ├── cuadria_scrapers/      # UNAM faculty & external (SIAE, SEP Cédula, MisProfesores) scrapers
│   ├── cdata/                 # Scraper background daemon & Rich TUI/CLI manager
│   ├── cuadria_ai/            # LLM prompt engineering, Pydantic schemas & Bifrost client
│   ├── aidata/                # AI batch analysis daemon & CLI (Bifrost multi-provider router)
│   ├── cuadria_scoring/       # Global 1D NPMLE + Bayesian AI professor scoring engine
│   ├── cuadria_export/        # Tiered public + AES-256-GCM static packager & local dev API server
│   ├── ragdata/               # Vector embedding & RAG document indexing worker
│   ├── aiserve/               # Cuadrix RAG inference HTTP server, router, quota & 12 screen skills
│   └── tests/                 # Backend pytest suite
├── frontend/                  # React 19 + Vite 6 + TypeScript + Tailwind v4 PWA + Edge Functions
│   ├── .env.example           # Frontend / Cloudflare Pages environment variable template
│   ├── index.html             # App shell & early PWA install prompt capture
│   ├── vite.config.ts         # Vite + Workbox PWA + dev proxy configuration
│   ├── package.json           # Node dependencies & scripts
│   ├── public/                # Static PWA icons, favicon & robots.txt
│   ├── src/                   # React UI, Zustand store, Web Worker DRM vault, Cuadrix widget, pages
│   └── functions/api/         # Cloudflare Pages Functions (Google JWKS auth, Firestore sync, RAG proxy, sem4 gate)
└── docs/                      # Subsystem documentation (AIDATA, CDATA, EXPORT, FRONTEND, SCORING, SCRAPERS)
```

## Module Boundaries & Conventions

### Frontend (`frontend/`)
- **Stack**: Vite 6, React 19, TypeScript, Tailwind CSS v4, Zustand, Dexie (IndexedDB), Comlink Web Workers, Workbox PWA.
- **DRM & Offline Vault**: `frontend/src/workers/vault.worker.ts` handles AES-256-GCM decryption using non-extractable `CryptoKey`s, binary IndexedDB caching, MiniSearch indexing, and the backtracking schedule solver.
- **Edge Functions**: `frontend/functions/api/` runs on Cloudflare Pages Functions. It verifies Google ID tokens via RS256 JWKS (`_googleAuth.ts`), syncs compressed profiles (`profile.ts`), gates restricted bundles (`restricted/sem4.ts`), and proxies Cuadrix RAG requests (`rag/*`).
- **Commands** (run inside `frontend/`):
  - `npm install`
  - `npm run dev` — local dev server (`:5173`)
  - `npm run typecheck` — `tsc --noEmit`
  - `npm run build` — `tsc -b && vite build`

### Backend (`backend/`)
- **Stack**: Python, `psycopg` (PostgreSQL + `pgvector`), `httpx`, `pydantic`, `numpy`, `cryptography`, `rich`.
- **Execution**: Run Python modules from `backend/` with `PYTHONPATH=.` (e.g., `python -m cuadria_scoring`, `python -m cuadria_export`, `python -m pytest tests/`).
- **Clear Separation**:
  - **Ingestion**: `cuadria_scrapers` + `cdata`
  - **AI & Scoring**: `cuadria_ai` + `aidata` + `cuadria_scoring`
  - **Packaging & Local API**: `cuadria_export`
  - **RAG Inference**: `ragdata` + `aiserve`

## Security & Privacy Rules (Strict)

1. **Never commit secrets**: `.env`, API keys, OAuth client secrets, Firebase service account JSONs, or encryption keys (`CUADRIA_DATA_KEY`, `CUADRIA_SEM4_KEY`) must stay strictly out of version control.
2. **No database data or SQL schemas**: This repository contains application source code only—no PostgreSQL dumps, no SQL migration/schema files, and no exported school `.json`/`.enc` datasets.
3. **Environment templates**: Always configure new environments by copying `.env.example` (root for backend, `frontend/.env.example` for frontend) to `.env` locally.
