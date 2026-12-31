# Cuadria Frontend Architecture (`web/`)

> Current production state of the **Cuadria** web app (Vite 6 + React 19 + TypeScript + Tailwind v4 + Motion + Workbox PWA), deployed at **https://cuadria-juxdeveloper.pages.dev**. For the original design spec, see [Frontend.md](file:///home/ubuntu/chronos/Frontend.md).

## 1. Directory Overview

- `web/index.html` — `es-MX` dark shell, Google Fonts (`Newsreader`, `Plus Jakarta Sans`, `JetBrains Mono`), iOS/PWA meta tags, and early synchronous `beforeinstallprompt` / `appinstalled` capture (`window.__cuadriaDeferredPrompt`).
- `web/public/` — `favicon.svg`, `robots.txt`, and generated PNG PWA icons (`pwa-192x192.png`, `pwa-512x512.png`, `pwa-maskable-512x512.png`, `apple-touch-icon.png`).
- `web/vite.config.ts` — Dev middleware serving `/data` from `../frontend/data`, proxy to `127.0.0.1:8787` for `/api/*`, `manualChunks` (`vendor-react`, `vendor-motion`, `vendor-dnd`, `vendor-icons`, `vendor-pdf`), and Workbox PWA config.
- `web/functions/api/` — Cloudflare Pages Functions (`_googleAuth.ts`, `session/unlock.ts`, `restricted/sem4.ts`, `profile.ts`, `rag/chat.ts`, `rag/quota.ts`).
- `web/src/hooks/usePwaInstall.ts` — Single-use `beforeinstallprompt` lifecycle (reads early `<head>` capture, guards re-entrant taps, listens to `display-mode: standalone` changes and `appinstalled`).
- `web/src/lib/` — `auth.ts`, `googleAuth.ts` (GIS forced to `?hl=es-MX` / `locale: 'es_MX'`), `profileSync.ts` (`v1.<deflate+base64url>` Firestore sync), `sharing.ts`, `pdfExport.ts`, `storage.ts` (Dexie binary `encBlobs`), `vaultClient.ts` (Comlink proxy), `whitelist.ts`, `utils.ts`.
- `web/src/workers/vault.worker.ts` — Decrypts AES-256-GCM bundles, manages non-extractable `CryptoKey`s and `sem4` hot-merge, runs MiniSearch and the exact backtracking schedule solver.
- `web/src/components/ui/` — `CuadriaLogo.tsx`, `DynamicStar.tsx`, `FacultyIcon.tsx`, `InstallAppButton.tsx` (native prompt + 2-step Safari/Android fallback sheet), `InviteOnlyModal.tsx` (portaled to `document.body`).
- `web/src/components/chrome/` — `GlobalHeader.tsx` (centered logo, normal `rounded-lg` faculty & install buttons, `MobileBottomNav`), `GlobalFooter.tsx` (`threshold: 0`, `rootMargin: '0px 0px 48px 0px'`), `CompactFooter.tsx` (auto-hides while `GlobalFooter` is visible), `CreditsSection.tsx` (compact 3-card legal summary).
- `web/src/components/cuadrix/CuadrixWidget.tsx` — Context-aware RAG assistant (`aiserve/` with 12 screen skills + `out_of_scope` guard), isometric SVG cube mascot, large illuminated desktop trigger (`88×88px`), mobile bottom-up sheet animation, persisted chat history & scroll.

## 2. Key Screens & Behaviors

- **Landing (`/`, `/welcome`)** — Exact `100dvh` hero with scroll-linked docking logo, stacked *"Entrar a Cuadria"* + *"Instalar aplicación"* CTA (`rounded-t-lg` / `rounded-b-lg` when not installed), swipeable 5-slide showroom (including *Offline y webapp*), 6 concise feature cards (text left, large borderless icon right), embedded credits, and `GlobalFooter` + `CompactFooter`.
- **Login (`/login`)** — Native-styled dark Cuadria Google Sign-In button with invisible official GIS `renderButton` overlay (`?hl=es-MX`, `locale: 'es_MX'`), eliminating the white iframe box while keeping OAuth security intact.
- **Generator (`/app/generador/...`)** — Keep-alive horizontal slide shell preserving state and route (`cuadria_last_route`).
  - Phase 1–3: per-faculty drafts (`cuadria_school_drafts`), drag-handle-only mobile reordering.
  - Phase 4 (*Ajustes*): inline steppers + animated `DailyLimitPreviewPopup` (`∞` unlimited, `0` free day); when a faculty has no live quotas (`!showQuota`), *Límites diarios* expands to full width and folds the helpers switch neatly inside. Shows an offline warning when toggling *"Solo grupos con cupo disponible"* without internet.
  - Phase 5 (*Resultados*): Reels-style vertical feed, zero scrollbars, double-tap save with toast folder picker, collapsible right-side mobile action tab, 2-schedule comparison (fullscreen on mobile), native Web Share API, and PDF export with embedded fonts.
- **Catalog (`/app/catalogo`)** — Compact professor cards, custom embedded sort menu, 2-professor synchronized comparison modal, and `GlobalFooter` at the end of the scrollable list.
- **Professor Profile (`/app/profesor/:id`)** — Reorderable widgets (`CSS.Translate` + auto-scroll), `v3.0-es` *Forma de evaluación* breakdown, `MisProfesores.com` attribution, bold `Mayor = mejor` / `Mayor = más fácil`, synchronized pros/cons expansion on desktop (`>= 768px`), and informative disclaimers on *Asistencia* and *Cédula profesional*.
- **Collections (`/app/colecciones`)** — Compact `grid-cols-3` sub-tabs (*Guardados*, *Ajustes*, *Historial*) and `GlobalFooter` at the bottom.

## 3. Offline, Sync & PWA Details

- **Workbox runtime caching:**
  - `navigateFallback: '/index.html'` (denylist: `/^\/api\//`, `/^\/data\//`).
  - `/data/*.enc` → `CacheFirst` (30 days).
  - `/data/schools.json` → `NetworkFirst` (`networkTimeoutSeconds: 4`, 7 days).
  - `/data/*/official.json` → `StaleWhileRevalidate` (30 days).
  - `/data/*quota.json` → `NetworkFirst` (`networkTimeoutSeconds: 4`, 1 hour).
- **Profile sync (`profileSync.ts`):**
  - Compresses state with `fflate` `deflateSync(level: 9)` into `v1.<base64url>` (24 KB hard cap).
  - `DEBOUNCE_MS = 5s`, `MIN_PUSH_INTERVAL_MS = 25s`, automatic retry on `online` event.
  - Skips cloud calls when there is no valid non-expired Google ID token or when offline, and only reports `'offline'` on real connectivity loss (never on `401`/`503`/`429`/`5xx`).
- **Build & Deploy (Cloudflare Pages):**
  ```bash
  cd /home/ubuntu/chronos/web
  npm run typecheck && npm run build
  rm -rf dist/data && cp -a ../frontend/data dist/data
  wrangler pages deploy dist --project-name=cuadria-juxdeveloper --commit-dirty=true
  ```
