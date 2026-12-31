/**
 * Ultra-compressed Google-synced profile codec & rate-limit-proof sync client.
 *
 * Format: `v1.<base64url(deflateSync(level:9, shortKeyJSON))>`
 * Typical size: ~300–900 bytes (80–92% smaller than raw JSON), keeping
 * Cloudflare KV free tier (100k reads/day, 1k writes/day, 1 GB) practically infinite.
 */

import { deflateSync, inflateSync } from 'fflate';
import type { CuadrixChatSession, SchoolSlug } from '@/types/schema';

export interface SyncableGeneratorSettings {
  whitelistInstructorIds?: string[];
  blacklistInstructorIds?: string[];
  whitelistGroupCodes?: Record<string, string[]>;
  blacklistGroupCodes?: Record<string, string[]>;
  disabledRangesByDay?: Record<number, Array<{ start: number; end: number }>>;
  maxFreeBlocks?: number | null;
  minClassesPerDay?: number | null;
  maxClassesPerDay?: number | null;
  considerHelpers?: boolean;
  systemWeight?: number;
  manualRankings?: Record<string, number>;
  onlyWithQuota?: boolean;
}

export interface SyncableProfileState {
  activeSchoolSlug: SchoolSlug | null;
  activeCareerId: string | null;
  activePlanId: string | null;
  activeSemester: number | null;
  firstOpenSeen: boolean;
  selectedSubjectIds: string[];
  subjectTiers: string[][];
  subjectColors: Record<string, number>;
  generator: SyncableGeneratorSettings;
  catalogFilters: Record<string, unknown>;
  catalogSortBy: string;
  catalogSortDir: 'asc' | 'desc';
  scheduleFolders: unknown[];
  savedSchedules: unknown[];
  savedLists: unknown[];
  lastUsedListId: string | null;
  savedPresets: unknown[];
  historySettings: Record<string, unknown>;
  history: unknown[];
  profileWidgetOrder: string[];
  cuadrixChats: CuadrixChatSession[];
  deletedCuadrixChatIds?: Record<string, number>;
  activeCuadrixChatId: string | null;
  compareScheduleIds: string[];
  compareProfessorIds: string[];
}

const GOOGLE_ID_TOKEN_KEY = 'cuadria_google_id_token';
const LOCAL_PROFILE_PREFIX = 'cuadria_prof_v1:';
const MAX_COMPRESSED_BYTES = 65_536; // 64 KB hard cap (matches Firestore /api/profile)
const DEBOUNCE_MS = 3_000;
const MIN_PUSH_INTERVAL_MS = 15_000;
const MAX_CAS_RETRIES = 3;
const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_TOMBSTONES = 40;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str: string): Uint8Array {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function fnv1a(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** Drop null/undefined/empty values recursively to minimize bytes before deflate. */
function pruneEmpty(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined || v === '') continue;
    if (Array.isArray(v) && v.length === 0) continue;
    if (typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length === 0) {
      continue;
    }
    out[k] = v;
  }
  return out;
}

function compactDisabledRanges(
  map: Record<number, Array<{ start: number; end: number }>> | undefined
): Array<[number, number, number]> | undefined {
  if (!map) return undefined;
  const tuples: Array<[number, number, number]> = [];
  for (const [dayKey, ranges] of Object.entries(map)) {
    const d = Number(dayKey);
    if (!Number.isFinite(d) || !Array.isArray(ranges)) continue;
    for (const r of ranges) {
      if (r && Number.isFinite(r.start) && Number.isFinite(r.end)) {
        tuples.push([d, Math.round(r.start), Math.round(r.end)]);
      }
    }
  }
  return tuples.length > 0 ? tuples : undefined;
}

function expandDisabledRanges(
  tuples: Array<[number, number, number]> | undefined
): Record<number, Array<{ start: number; end: number }>> {
  const out: Record<number, Array<{ start: number; end: number }>> = {};
  if (!Array.isArray(tuples)) return out;
  for (const t of tuples) {
    if (!Array.isArray(t) || t.length < 3) continue;
    const [d, start, end] = t;
    if (!out[d]) out[d] = [];
    out[d].push({ start, end });
  }
  return out;
}

/** Pack state into short-key JSON -> deflateSync(level 9) -> `v1.<base64url>`. */
export function encodeCompressedProfile(state: SyncableProfileState): string {
  const g = state.generator;
  const compactGen = pruneEmpty({
    wl: g.whitelistInstructorIds,
    bl: g.blacklistInstructorIds,
    wg: g.whitelistGroupCodes,
    bg: g.blacklistGroupCodes,
    dr: compactDisabledRanges(g.disabledRangesByDay),
    fb: g.maxFreeBlocks,
    mn: g.minClassesPerDay,
    mx: g.maxClassesPerDay,
    ch: g.considerHelpers === false ? 0 : undefined,
    sw: g.systemWeight,
    mr: g.manualRankings,
    oq: g.onlyWithQuota ? 1 : undefined,
  });

  // Compact history (keep newest 80 entries)
  const compactHistory = (state.history ?? []).slice(0, 80);

  // Compact Cuadrix chats (keep newest 16 chats, 40 msgs each, up to 1,200 chars/msg within 64 KB budget)
  const compactChats = [...(state.cuadrixChats ?? [])]
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, 16)
    .map((c) => ({
      i: c.id,
      t: c.title.slice(0, 64),
      c: c.createdAt,
      u: c.updatedAt,
      cl: c.contextLog
        ? {
            s: c.contextLog.schoolSlug,
            ao: c.contextLog.activeOption,
            ro: c.contextLog.recentOptions?.slice(0, 4),
            rp: c.contextLog.recentProfessors?.slice(0, 6),
            lr: c.contextLog.lastRoute,
          }
        : undefined,
      m: c.messages.slice(-40).map((m) => [
        m.id,
        m.role === 'user' ? 0 : 1,
        m.content.slice(0, 1200),
        m.createdAt,
      ]),
    }));

  // Compact tombstones (keep newest 40 deleted chat IDs within 30 days)
  const prunedDeleted = pruneTombstones(state.deletedCuadrixChatIds ?? {});

  const payload = pruneEmpty({
    s: state.activeSchoolSlug,
    c: state.activeCareerId,
    p: state.activePlanId,
    m: state.activeSemester,
    fo: state.firstOpenSeen ? 1 : undefined,
    j: state.selectedSubjectIds,
    t: state.subjectTiers,
    k: state.subjectColors,
    g: compactGen,
    cf: state.catalogFilters,
    cs: state.catalogSortBy !== 'global' ? state.catalogSortBy : undefined,
    cd: state.catalogSortDir !== 'desc' ? state.catalogSortDir : undefined,
    f: state.scheduleFolders,
    v: state.savedSchedules.slice(0, 60),
    l: state.savedLists.slice(0, 30),
    ll: state.lastUsedListId,
    pr: state.savedPresets.slice(0, 30),
    hs: state.historySettings,
    hi: compactHistory,
    wo: state.profileWidgetOrder,
    h: compactChats,
    hd: Object.keys(prunedDeleted).length > 0 ? prunedDeleted : undefined,
    ha: state.activeCuadrixChatId,
    x: state.compareScheduleIds,
    y: state.compareProfessorIds,
  });

  const jsonBytes = textEncoder.encode(JSON.stringify(payload));
  const compressed = deflateSync(jsonBytes, { level: 9, mem: 8 });
  return `v1.${bytesToBase64Url(compressed)}`;
}

/** Decode `v1.<base64url>` back into a partial `SyncableProfileState`. */
export function decodeCompressedProfile(blob: string): Partial<SyncableProfileState> | null {
  if (!blob || !blob.startsWith('v1.')) return null;
  try {
    const raw = base64UrlToBytes(blob.slice(3));
    const jsonBytes = inflateSync(raw);
    const p = JSON.parse(textDecoder.decode(jsonBytes)) as Record<string, unknown>;
    if (!p || typeof p !== 'object') return null;

    const out: Partial<SyncableProfileState> = {};
    if (typeof p.s === 'string') out.activeSchoolSlug = p.s as SchoolSlug;
    if (typeof p.c === 'string') out.activeCareerId = p.c;
    if (typeof p.p === 'string') out.activePlanId = p.p;
    if (typeof p.m === 'number') out.activeSemester = p.m;
    if (p.fo === 1) out.firstOpenSeen = true;
    if (Array.isArray(p.j)) out.selectedSubjectIds = p.j as string[];
    if (Array.isArray(p.t)) out.subjectTiers = p.t as string[][];
    if (p.k && typeof p.k === 'object') out.subjectColors = p.k as Record<string, number>;

    if (p.g && typeof p.g === 'object') {
      const cg = p.g as Record<string, unknown>;
      const gen: SyncableGeneratorSettings = {};
      if (Array.isArray(cg.wl)) gen.whitelistInstructorIds = cg.wl as string[];
      if (Array.isArray(cg.bl)) gen.blacklistInstructorIds = cg.bl as string[];
      if (cg.wg && typeof cg.wg === 'object') gen.whitelistGroupCodes = cg.wg as Record<string, string[]>;
      if (cg.bg && typeof cg.bg === 'object') gen.blacklistGroupCodes = cg.bg as Record<string, string[]>;
      if (Array.isArray(cg.dr)) {
        gen.disabledRangesByDay = expandDisabledRanges(cg.dr as Array<[number, number, number]>);
      }
      if (typeof cg.fb === 'number' || cg.fb === null) gen.maxFreeBlocks = cg.fb as number | null;
      if (typeof cg.mn === 'number' || cg.mn === null) gen.minClassesPerDay = cg.mn as number | null;
      if (typeof cg.mx === 'number' || cg.mx === null) gen.maxClassesPerDay = cg.mx as number | null;
      if (cg.ch === 0) gen.considerHelpers = false;
      if (typeof cg.sw === 'number') gen.systemWeight = cg.sw;
      if (cg.mr && typeof cg.mr === 'object') gen.manualRankings = cg.mr as Record<string, number>;
      if (cg.oq === 1) gen.onlyWithQuota = true;
      out.generator = gen;
    }

    if (p.cf && typeof p.cf === 'object') out.catalogFilters = p.cf as Record<string, unknown>;
    if (typeof p.cs === 'string') out.catalogSortBy = p.cs;
    if (p.cd === 'asc' || p.cd === 'desc') out.catalogSortDir = p.cd;
    if (Array.isArray(p.f)) out.scheduleFolders = p.f;
    if (Array.isArray(p.v)) out.savedSchedules = p.v;
    if (Array.isArray(p.l)) out.savedLists = p.l;
    if (typeof p.ll === 'string') out.lastUsedListId = p.ll;
    if (Array.isArray(p.pr)) out.savedPresets = p.pr;
    if (p.hs && typeof p.hs === 'object') out.historySettings = p.hs as Record<string, unknown>;
    if (Array.isArray(p.hi)) out.history = p.hi;
    if (Array.isArray(p.wo)) out.profileWidgetOrder = p.wo as string[];
    if (Array.isArray(p.x)) out.compareScheduleIds = p.x as string[];
    if (Array.isArray(p.y)) out.compareProfessorIds = p.y as string[];
    if (typeof p.ha === 'string') out.activeCuadrixChatId = p.ha;
    if (p.hd && typeof p.hd === 'object' && !Array.isArray(p.hd)) {
      out.deletedCuadrixChatIds = pruneTombstones(p.hd as Record<string, number>);
    }

    if (Array.isArray(p.h)) {
      out.cuadrixChats = p.h.map((item) => {
        const c = item as {
          i: string;
          t: string;
          c: number;
          u: number;
          cl?: {
            s?: string;
            ao?: { n: number; offeringIds: string[]; score?: number; updatedAt: number };
            ro?: Array<{ n: number; offeringIds: string[]; score?: number }>;
            rp?: Array<{ id: string; name?: string; updatedAt: number }>;
            lr?: string;
          };
          m: Array<[string, number, string, number]>;
        };
        return {
          id: c.i,
          title: c.t,
          createdAt: c.c,
          updatedAt: c.u,
          contextLog: c.cl
            ? {
                schoolSlug: c.cl.s,
                activeOption: c.cl.ao,
                recentOptions: c.cl.ro,
                recentProfessors: c.cl.rp,
                lastRoute: c.cl.lr,
              }
            : undefined,
          messages: (c.m ?? []).map(([id, r, content, createdAt]) => ({
            id,
            role: r === 0 ? 'user' : 'assistant',
            content,
            createdAt,
          })),
        };
      });
    }

    return out;
  } catch {
    return null;
  }
}

export function saveGoogleIdToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (token) {
      sessionStorage.setItem(GOOGLE_ID_TOKEN_KEY, token);
      localStorage.setItem(GOOGLE_ID_TOKEN_KEY, token);
    } else {
      sessionStorage.removeItem(GOOGLE_ID_TOKEN_KEY);
      localStorage.removeItem(GOOGLE_ID_TOKEN_KEY);
    }
  } catch {
    // ignore
  }
}

export function isGoogleIdTokenExpired(token: string, skewSec = 30): boolean {
  try {
    const parts = token.split('.');
    if (parts.length < 2) return true;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const parsed = JSON.parse(atob(padded)) as { exp?: number };
    if (typeof parsed.exp !== 'number') return false;
    return parsed.exp <= Math.floor(Date.now() / 1000) + skewSec;
  } catch {
    return true;
  }
}

export function getGoogleIdToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const token =
      sessionStorage.getItem(GOOGLE_ID_TOKEN_KEY) ||
      localStorage.getItem(GOOGLE_ID_TOKEN_KEY);
    if (!token) return null;
    if (isGoogleIdTokenExpired(token)) {
      sessionStorage.removeItem(GOOGLE_ID_TOKEN_KEY);
      localStorage.removeItem(GOOGLE_ID_TOKEN_KEY);
      return null;
    }
    return token;
  } catch {
    return null;
  }
}

function saveLocalAccountBlob(email: string | null, blob: string, updatedAt: number): void {
  if (!email || typeof window === 'undefined') return;
  try {
    localStorage.setItem(
      `${LOCAL_PROFILE_PREFIX}${email.trim().toLowerCase()}`,
      JSON.stringify({ blob, updatedAt })
    );
  } catch {
    // ignore
  }
}

export function loadLocalAccountProfile(
  email: string | null
): { state: Partial<SyncableProfileState>; updatedAt: number } | null {
  if (!email || typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${LOCAL_PROFILE_PREFIX}${email.trim().toLowerCase()}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { blob?: string; updatedAt?: number };
    if (!parsed.blob) return null;
    const state = decodeCompressedProfile(parsed.blob);
    if (!state) return null;
    return { state, updatedAt: parsed.updatedAt ?? 0 };
  } catch {
    return null;
  }
}

let lastPushedHash = '';
let lastPushAt = 0;
let lastRemoteUpdateTime: string | null = null;
let inFlightPush = false;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSnapshot: {
  email: string | null;
  blob: string;
  hash: string;
  onStatus?: (s: 'idle' | 'syncing' | 'synced' | 'offline') => void;
} | null = null;
let conflictMergeHandler:
  | ((remoteState: Partial<SyncableProfileState>) => SyncableProfileState)
  | null = null;

/** Register a callback invoked on HTTP 409 OCC conflict to deterministically merge remote + local state. */
export function setProfileConflictHandler(
  handler: ((remoteState: Partial<SyncableProfileState>) => SyncableProfileState) | null
): void {
  conflictMergeHandler = handler;
}

export function chatsSignature(chats: CuadrixChatSession[]): string {
  return [...chats]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((c) => `${c.id}:${c.messages.length}:${c.updatedAt || 0}`)
    .join('|');
}

async function performPush(keepalive = false): Promise<void> {
  if (inFlightPush && !keepalive) return;
  const job = pendingSnapshot;
  if (!job) return;
  if (job.hash === lastPushedHash) {
    pendingSnapshot = null;
    return;
  }

  const token = getGoogleIdToken();
  const updatedAt = Date.now();
  saveLocalAccountBlob(job.email, job.blob, updatedAt);

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    job.onStatus?.('offline');
    return;
  }

  if (resOkIsNeeded(job)) {
    return;
  }

  // Rely on either the Bearer Google ID token (if fresh) OR the 30-day HttpOnly
  // `cuadria_session` cookie (`credentials: 'same-origin'`).
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  inFlightPush = true;
  lastPushAt = Date.now();
  job.onStatus?.('syncing');

  try {
    let currentBlob = job.blob;
    let currentHash = job.hash;
    let currentUpdatedAt = updatedAt;

    for (let attempt = 0; attempt <= MAX_CAS_RETRIES; attempt += 1) {
      const payload: Record<string, unknown> = {
        blob: currentBlob,
        updatedAt: currentUpdatedAt,
      };
      if (lastRemoteUpdateTime) {
        payload.ifUpdateTime = lastRemoteUpdateTime;
      }

      const res = await fetch('/api/profile', {
        method: 'PUT',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify(payload),
        keepalive,
      });

      if (res.ok) {
        const saved = (await res.json().catch(() => ({}))) as { updateTime?: string | null };
        if (saved.updateTime) {
          lastRemoteUpdateTime = saved.updateTime;
        }
        lastPushedHash = currentHash;
        if (pendingSnapshot?.hash === job.hash || pendingSnapshot?.hash === currentHash) {
          pendingSnapshot = null;
        }
        job.onStatus?.('synced');
        return;
      }

      // Optimistic Concurrency Control conflict: another device wrote first.
      // Decode winner -> deterministic union merge -> retry with new updateTime.
      if (res.status === 409 && attempt < MAX_CAS_RETRIES) {
        const conflict = (await res.json().catch(() => ({}))) as {
          blob?: string | null;
          updateTime?: string | null;
        };
        if (conflict.updateTime) {
          lastRemoteUpdateTime = conflict.updateTime;
        }
        if (conflict.blob && conflictMergeHandler) {
          const decoded = decodeCompressedProfile(conflict.blob);
          if (decoded) {
            const mergedState = conflictMergeHandler(decoded);
            currentBlob = encodeCompressedProfile(mergedState);
            currentHash = fnv1a(currentBlob);
            currentUpdatedAt = Date.now();
            saveLocalAccountBlob(job.email, currentBlob, currentUpdatedAt);
            if (currentBlob.length > MAX_COMPRESSED_BYTES) {
              job.onStatus?.('idle');
              return;
            }
            // Small jitter to avoid synchronized CAS storms
            await new Promise((r) => setTimeout(r, 80 + Math.random() * 140));
            continue;
          }
        }
        job.onStatus?.('idle');
        return;
      }

      if (res.status === 429 || res.status >= 500) {
        // Exponential backoff with jitter so transient failures never hammer Firestore
        const backoffMs = Math.min(45_000, 5_000 * 3 ** Math.min(attempt, 2)) + Math.round(Math.random() * 600);
        if (attempt < MAX_CAS_RETRIES) {
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
      }
      if (res.status === 401 || res.status === 503) {
        job.onStatus?.('idle');
        return;
      }
      job.onStatus?.('idle');
      return;
    }
  } catch {
    job.onStatus?.(typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'idle');
  } finally {
    inFlightPush = false;
  }
}

function resOkIsNeeded(job: NonNullable<typeof pendingSnapshot>): boolean {
  if (job.blob.length > MAX_COMPRESSED_BYTES) {
    console.warn(
      `[profileSync] Compressed profile (${job.blob.length} B) exceeds ${MAX_COMPRESSED_BYTES} B limit; skipping cloud push.`
    );
    pendingSnapshot = null;
    return true;
  }
  return false;
}

/** Prune tombstones older than 30 days and keep the newest MAX_TOMBSTONES entries. */
export function pruneTombstones(
  map: Record<string, number> | undefined
): Record<string, number> {
  if (!map) return {};
  const cutoff = Date.now() - TOMBSTONE_TTL_MS;
  const entries = Object.entries(map)
    .filter(([, ts]) => typeof ts === 'number' && Number.isFinite(ts) && ts >= cutoff)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_TOMBSTONES);
  return Object.fromEntries(entries);
}

/** Merge two tombstone maps keeping the latest deletion timestamp per chatId. */
export function mergeTombstones(
  local: Record<string, number> | undefined,
  remote: Record<string, number> | undefined
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const src of [local ?? {}, remote ?? {}]) {
    for (const [id, ts] of Object.entries(src)) {
      if (typeof ts !== 'number' || !Number.isFinite(ts)) continue;
      if (!out[id] || ts > out[id]) out[id] = ts;
    }
  }
  return pruneTombstones(out);
}

/**
 * Conflict-safe multi-device chat merge with Tombstone support:
 * - Keeps every unique chat by `id`, picking the newest `updatedAt` (and deduplicating messages).
 * - Drops any chat whose tombstone `deletedAt >= chat.updatedAt` (prevents zombie resurrection!).
 */
export function mergeCuadrixChats(
  local: CuadrixChatSession[],
  remote: CuadrixChatSession[],
  deletedMap?: Record<string, number>
): CuadrixChatSession[] {
  const tombstones = deletedMap ?? {};
  const byId = new Map<string, CuadrixChatSession>();
  for (const chat of [...local, ...remote]) {
    const deletedAt = tombstones[chat.id];
    if (deletedAt && deletedAt >= (chat.updatedAt || 0)) {
      continue;
    }
    const existing = byId.get(chat.id);
    if (!existing) {
      byId.set(chat.id, chat);
      continue;
    }
    const winner = (chat.updatedAt || 0) >= (existing.updatedAt || 0) ? chat : existing;
    const loser = winner === chat ? existing : chat;
    const msgMap = new Map(loser.messages.map((m) => [m.id, m]));
    for (const m of winner.messages) {
      msgMap.set(m.id, m);
    }
    const mergedMessages = Array.from(msgMap.values())
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
      .slice(-40);
    byId.set(chat.id, {
      ...winner,
      messages: mergedMessages,
      updatedAt: Math.max(winner.updatedAt || 0, loser.updatedAt || 0),
    });
  }
  return Array.from(byId.values())
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, 16);
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    if (pendingSnapshot) {
      void performPush(false);
    }
  });
}

export function scheduleProfilePush(
  state: SyncableProfileState,
  email: string | null,
  onStatus?: (s: 'idle' | 'syncing' | 'synced' | 'offline') => void
): void {
  const blob = encodeCompressedProfile(state);
  const hash = fnv1a(blob);
  if (hash === lastPushedHash) return;

  pendingSnapshot = { email, blob, hash, onStatus };
  if (pendingTimer) clearTimeout(pendingTimer);

  const elapsed = Date.now() - lastPushAt;
  const wait = elapsed < MIN_PUSH_INTERVAL_MS
    ? Math.max(DEBOUNCE_MS, MIN_PUSH_INTERVAL_MS - elapsed)
    : DEBOUNCE_MS;

  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    void performPush(false);
  }, wait);
}

export function flushProfilePush(): void {
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  void performPush(true);
}

let lastPullAt = 0;

export async function pullRemoteProfileIfStale(
  email: string | null,
  maxAgeMs = 30_000
): Promise<{ state: Partial<SyncableProfileState>; updatedAt: number } | null> {
  if (Date.now() - lastPullAt < maxAgeMs) return null;
  if (!email || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return null;
  }
  return pullRemoteProfile(email);
}

export async function pullRemoteProfile(
  email: string | null
): Promise<{ state: Partial<SyncableProfileState>; updatedAt: number } | null> {
  if (!email || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return loadLocalAccountProfile(email);
  }
  const token = getGoogleIdToken();
  lastPullAt = Date.now();
  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const res = await fetch('/api/profile', {
      method: 'GET',
      credentials: 'same-origin',
      headers,
    });
    if (res.ok) {
      const data = (await res.json()) as {
        blob?: string | null;
        updatedAt?: number;
        updateTime?: string | null;
      };
      if (data.updateTime) {
        lastRemoteUpdateTime = data.updateTime;
      }
      if (data.blob) {
        const decoded = decodeCompressedProfile(data.blob);
        if (decoded) {
          lastPushedHash = fnv1a(data.blob);
          saveLocalAccountBlob(email, data.blob, data.updatedAt ?? Date.now());
          return { state: decoded, updatedAt: data.updatedAt ?? 0 };
        }
      }
    }
  } catch {
    // Fallback to per-account compressed local snapshot
  }
  return loadLocalAccountProfile(email);
}
