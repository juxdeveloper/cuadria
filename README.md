# Cuadria

**Full-Stack UNAM Schedule Optimizer, AI Professor Insights & RAG Assistant**

Cuadria is a full-stack platform that collects official UNAM faculty schedules, enriches them with external academic and student-review sources, computes calibrated Bayesian professor scores, generates Spanish AI insights, packages tiered encrypted static payloads, and serves an offline-first React PWA with a context-aware RAG assistant (**Cuadrix**).

> **License:** [PolyForm Noncommercial License 1.0.0](LICENSE) — Strictly for non-commercial use.
> **Note:** This repository contains **frontend and backend source code only**. Environment secrets, API keys, SQL schemas, and database snapshots are intentionally excluded.

---

## Architecture Diagram

```mermaid
flowchart TB
    subgraph Sources["External & Official Sources"]
        UNAM["UNAM Faculty Endpoints<br/>(8 Faculties / FES)"]
        EXT["External Sources<br/>(SIAE, SEP Cédula, MisProfesores)"]
    end

    subgraph Backend["Backend (Python — backend/)"]
        SCRAP["chronos_scrapers + cdata<br/>Resumable Scrapers & Daemon"]
        DB[("PostgreSQL + pgvector<br/>(Private Runtime Store)")]
        AI["chronos_ai + aidata<br/>Bifrost LLM Batch Pipeline"]
        SCORE["chronos_scoring<br/>1D NPMLE + Bayesian Scoring"]
        EXPORT["chronos_export<br/>Tiered Public + AES-256-GCM Packager"]
        RAGIDX["ragdata<br/>Vector Embedding Worker"]
        AISERVE["aiserve<br/>Cuadrix RAG Router, Skills & Quota"]
    end

    subgraph Edge["Edge & Cloud (Cloudflare Pages + Functions)"]
        PAGES["Static PWA Assets +<br/>Tiered JSON / .enc Bundles"]
        FN["Pages Functions (/api/*)<br/>JWKS Auth, Profile Sync, sem4 Gate, RAG Proxy"]
        FS[("Firestore<br/>Compressed User Profiles")]
    end

    subgraph Frontend["Frontend PWA (React 19 + TS — frontend/)"]
        UI["Cuadria UI<br/>Generator, Catalog, Profile, Collections"]
        WORKER["Web Worker Vault (Comlink)<br/>AES-256-GCM Decrypt, MiniSearch, Solver"]
        IDB[("IndexedDB (Dexie)<br/>Binary .enc Cache + Non-extractable CryptoKey")]
        CUADRIX["Cuadrix Widget<br/>Screen-Aware AI Assistant"]
    end

    UNAM --> SCRAP
    EXT --> SCRAP
    SCRAP --> DB
    DB --> AI --> DB
    DB --> SCORE --> DB
    DB --> RAGIDX --> DB
    DB --> EXPORT --> PAGES

    PAGES --> UI
    PAGES --> WORKER
    WORKER <--> IDB
    UI <--> WORKER

    UI <--> FN
    CUADRIX <--> FN
    FN <--> FS
    FN <-->|"Private Tunnel"| AISERVE
    AISERVE <--> DB
```

---

## Repository Organization

The codebase is cleanly split between [`frontend/`](frontend/) and [`backend/`](backend/), with subsystem documentation in [`docs/`](docs/):

| Directory | Purpose | Key Technologies |
| :--- | :--- | :--- |
| [`frontend/`](frontend/) | React PWA, Web Worker DRM vault, backtracking schedule solver, and Cloudflare Pages Functions | React 19, Vite 6, TypeScript, Tailwind v4, Zustand, Dexie, Comlink, Workbox |
| [`backend/`](backend/) | Scrapers, daemon managers, LLM batch pipeline, NPMLE scoring, AES-256-GCM exporter, and RAG server | Python 3.12+, `psycopg`, `httpx`, `pydantic`, `numpy`, `cryptography`, `rich` |
| [`docs/`](docs/) | Architecture & operational guides for each subsystem | Markdown |

See [`AGENTS.md`](AGENTS.md) for a detailed module-by-module map optimized for both human developers and AI coding agents.

---

## Quick Start

### 1. Frontend (`frontend/`)

```bash
cd frontend
cp .env.example .env          # Fill in VITE_GOOGLE_CLIENT_ID (optional for local dev)
npm install
npm run typecheck             # TypeScript check
npm run dev                   # Start Vite dev server at http://localhost:5173
npm run build                 # Production build -> frontend/dist/
```

### 2. Backend (`backend/`)

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp ../.env.example ../.env    # Configure local PostgreSQL & gateway keys

# Run tests
pytest tests/

# Run individual backend services
python -m chronos_scoring --help
python -m chronos_export --help
python -m chronos_export.serve --port 8787
python -m aiserve --help
```

---

## Documentation

- [`docs/FRONTEND.md`](docs/FRONTEND.md) — Frontend PWA architecture, offline vault, sync & Cloudflare Pages deployment
- [`docs/EXPORT.md`](docs/EXPORT.md) — Tiered public + AES-256-GCM packaging, `sem4` gate & Pages Functions
- [`docs/AIDATA.md`](docs/AIDATA.md) — `aidata` AI batch CLI, `chronos_ai` pipeline & Bifrost gateway
- [`docs/SCORING.md`](docs/SCORING.md) — Global 1D NPMLE + Bayesian AI `real_score` methodology
- [`docs/SCRAPERS.md`](docs/SCRAPERS.md) — Official & external scraper architecture
- [`docs/CDATA.md`](docs/CDATA.md) — `cdata` scraper daemon & CLI manager
