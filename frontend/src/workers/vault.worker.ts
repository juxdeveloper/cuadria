import * as Comlink from 'comlink';
import MiniSearch from 'minisearch';
import { db } from '@/lib/storage';
import { ALLOWED_SCHOOL_SLUGS, dayMaskToDays, getSchoolShortName, sortSchools } from '@/lib/utils';
import type {
  AIData,
  Career,
  CedulaRecord,
  EncryptedEnvelope,
  FacultyGridMeta,
  Instructor,
  InstructorAIRecord,
  InstructorScoring,
  MisProfesoresRecord,
  NpmleMeta,
  Offering,
  PrivateData,
  QuotaData,
  QuotaRecord,
  RelaxationSuggestion,
  ScheduleBlock,
  ScheduleBlockView,
  ScheduleResult,
  SchoolEntry,
  SchoolSlug,
  StudyPlan,
  Subject,
} from '@/types/schema';

/* ── Worker-local types ─────────────────────────────────────────────────── */

type NormSubject = Omit<Subject, 'id' | 'linked_theory_subject_id'> & {
  id: string;
  linked_theory_subject_id: string | null;
};

type NormInstructor = Omit<Instructor, 'id'> & { id: string };

type NormOfferingInstructor = {
  instructor_id: string;
  role: string;
  raw_role_label: string | null;
};

type NormScheduleBlock = Omit<ScheduleBlock, 'instructor_id'> & {
  instructor_id: string | null;
};

type NormOfferingPlan = {
  plan_id: string | null;
  career_id: string | null;
  semester_number: number | null;
};

type NormStaticQuota = {
  total_seats: number | null;
  enrolled_seats: number | null;
  seats_left: number | null;
};

type NormOffering = Omit<Offering, 'id' | 'subject_id' | 'instructors' | 'schedule_blocks' | 'plans' | 'static_quota'> & {
  id: string;
  subject_id: string;
  instructors: NormOfferingInstructor[];
  plans: NormOfferingPlan[];
  schedule_blocks: NormScheduleBlock[];
  static_quota: NormStaticQuota | null;
};

export interface ExtendedFacultyGridMeta extends FacultyGridMeta {
  minMinute: number;
  maxMinute: number;
  blockMinutes: number;
  hasHelpers: boolean;
  hasQuotaData: boolean;
  hasCareers: boolean;
  hasStudyPlans: boolean;
  hasSemesters: boolean;
  availableSemesters: number[];
  scheduleModel: string;
  availableDays: number[];
}

export interface SubjectWithLinks extends Subject {
  linkedLabIds: string[];
  linkedTheoryId: string | null;
  offeringCount: number;
}

export type ExtendedCatalogSortKey =
  | 'real_score'
  | 'mp_score'
  | 'mp_recommendation_pct'
  | 'ai_global_score'
  | 'ai_professor_score'
  | 'ai_difficulty_score'
  | 'mandatory_attendance_score'
  | 'rating_count'
  | 'cedula_year'
  | 'name';

export interface ExtendedCatalogFilters {
  query?: string;
  careerId?: string | null;
  planId?: string | null;
  minRealScore?: number | null;
  minMpScore?: number | null;
  /** Minimum AI global score (standard name) */
  minGlobalAiScore?: number | null;
  /** Minimum AI professor/quality score */
  minQualityAiScore?: number | null;
  /** Minimum AI difficulty/accessibility score (higher = easier/better) */
  minDifficultyAiScore?: number | null;
  /** Minimum AI attendance/flexibility score (higher = less mandatory/better) */
  minAttendanceAiScore?: number | null;
  /** @deprecated Backward-compat alias for minGlobalAiScore */
  minAiGlobalScore?: number | null;
  /** @deprecated Legacy filter */
  maxDifficulty?: number | null;
  /** @deprecated Legacy filter */
  maxAttendance?: number | null;
  onlyRated?: boolean;
  onlyWithCedula?: boolean;
  onlyWithQuota?: boolean;
  excludeHelpers?: boolean;
  sortBy?: ExtendedCatalogSortKey;
  sortDir?: 'asc' | 'desc';
}

export interface OfferingSummaryRow {
  offeringId: string;
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  groupCode: string;
  sectionCode: string | null;
  instructorIds: string[];
  instructorNames: string[];
  primaryInstructorName: string | null;
  seatsLeft: number | null;
  totalSeats: number | null;
  quotaIsLive: boolean;
  hasQuota: boolean;
}

export interface ProfessorSummaryRow {
  instructorId: string;
  fullName: string;
  titlePrefix: string | null;
  subjectIds: string[];
  realScore: number | null;
  ratingCount: number;
  mpScore: number | null;
  mpRecommendationPct: number | null;
  aiGlobalScore: number | null;
  aiProfessorScore: number | null;
  aiDifficultyScore: number | null;
  mandatoryAttendanceScore: number | null;
  cedulaYear: number | null;
  cedulaProfession: string | null;
  cedulaInstitution: string | null;
  top3Pros: string[];
  top3Cons: string[];
  groupCodes: string[];
  isHelper: boolean;
  hasQuota: boolean;
}

export interface ProfessorFullProfile {
  instructor: Instructor;
  scoring: InstructorScoring | null;
  mp: (Omit<MisProfesoresRecord, 'tags'> & { tags: Record<string, number> | string[] }) | null;
  cedulas: CedulaRecord[];
  ai: (InstructorAIRecord & { expected_evaluation: string | null }) | null;
  subjectIds: string[];
  groupCodes: string[];
  isHelper: boolean;
  offerings: Offering[];
}

export interface SolverConfig {
  schoolSlug: SchoolSlug;
  subjectIds: string[];
  subjectPriorityTiers: string[][];
  whitelistInstructorIds?: string[];
  blacklistInstructorIds?: string[];
  whitelistGroupCodes?: string[];
  blacklistGroupCodes?: string[];
  /** 6 entries (Mon=0 .. Sat=5), each an array of disabled [startMin, endMin] ranges */
  disabledRangesByDay?: Array<Array<[number, number]>>;
  /** Optional legacy blocked slots format */
  blockedSlots?: { dayMask: number; startMinute: number; endMinute: number }[];
  maxFreeBlocks?: number | null;
  minClassesPerDay?: number | null;
  maxClassesPerDay?: number | null;
  considerHelpers?: boolean;
  /** 0..10 (step 0.5). Higher = trust system real_score more; lower = trust manualRankings more */
  systemWeight?: number;
  manualRankings?: Record<string, string[]>;
  onlyWithQuota?: boolean;
  subjectColors?: Record<string, number>;
}

export interface SolveBatchResult {
  schedules: ScheduleResult[];
  totalGenerated: number;
  hasMore: boolean;
  candidateCounts: Record<string, number>;
  relaxationSuggestion: RelaxationSuggestion | null;
  rejectionStats: Record<string, number>;
}

export interface SolveAtOptionResult {
  schedule: ScheduleResult | null;
  totalGenerated: number;
  hasMore: boolean;
  relaxationSuggestion: RelaxationSuggestion | null;
}

export interface QuotaRefreshResult {
  changedCount: number;
  newlyZeroSeatLabels: string[];
  lastUpdated: number;
}

/* ── Helpers ────────────────────────────────────────────────────────────── */

function base64ToUint8Array(b64: string): Uint8Array<ArrayBuffer> {
  const clean = b64.replace(/-/g, '+').replace(/_/g, '/');
  const pad = clean.length % 4 === 0 ? '' : '='.repeat(4 - (clean.length % 4));
  const binary = atob(clean + pad);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function isEncryptedEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.iv === 'string' && typeof v.ct === 'string' && typeof v.kid === 'string';
}

const INSIGHTS_BUCKET_COUNT = 128;

function fnv1a32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

function insightBucketIndex(instructorId: string): number {
  return fnv1a32(String(instructorId)) % INSIGHTS_BUCKET_COUNT;
}

async function insightBucketFilename(slug: string, bucketIdx: number): Promise<string> {
  const input = new TextEncoder().encode(
    `cuadria:${slug}:${String(bucketIdx).padStart(3, '0')}`
  );
  const digest = await crypto.subtle.digest('SHA-256', input);
  const hex = Array.from(new Uint8Array(digest))
    .slice(0, 5)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `b_${hex}.json.enc`;
}

function getRawPaths(school: SchoolEntry): {
  official: string | null;
  privateEnc: string | null;
  aiEnc: string | null;
  insightsDir: string | null;
  quota: string | null;
} {
  const p = school.paths as Record<string, string | null | undefined>;
  return {
    official: p.warm_official ?? p.official ?? null,
    privateEnc: p.warm_private_enc ?? p.private ?? null,
    aiEnc: p.cold_ai_enc ?? p.ai ?? null,
    insightsDir: p.insights_dir ?? null,
    quota: p.hot_quota ?? p.quota ?? null,
  };
}

function roundBlockMinutes(minutes: number): number {
  if (!Number.isFinite(minutes) || minutes <= 0) return 60;
  if (minutes <= 45) return 30;
  if (minutes <= 75) return 60;
  if (minutes <= 105) return 90;
  return 120;
}

function isTitularRole(role: string | null | undefined): boolean {
  if (!role) return true;
  const r = role.toLowerCase();
  return !r.includes('ayud') && !r.includes('helper') && !r.includes('adjunt');
}

function blocksOverlap(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number
): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/* ── Worker State (in-memory only, never persisted in plaintext) ─────────── */

let activeKid: string | null = null;
const cryptoKeys = new Map<string, CryptoKey>();
let cachedManifest: {
  schools: SchoolEntry[];
  generated_at?: string;
  schema_version?: number;
  npmle_meta?: NpmleMeta | null;
} | null = null;

interface InsightsBucketPayload {
  scoring_by_instructor_id?: Record<string, InstructorScoring>;
  mp_by_instructor_id?: Record<string, MisProfesoresRecord & { tags: Record<string, number> | string[] }>;
  cedulas_by_instructor_id?: Record<string, CedulaRecord[]>;
  ai_by_instructor_id?: Record<string, InstructorAIRecord>;
}

interface LoadedSchoolState {
  slug: SchoolSlug;
  entry: SchoolEntry;
  meta: ExtendedFacultyGridMeta;
  careers: Career[];
  studyPlans: StudyPlan[];
  subjects: Map<string, NormSubject>;
  linkedLabsByTheory: Map<string, string[]>;
  instructors: Map<string, NormInstructor>;
  offerings: Map<string, NormOffering>;
  offeringsBySubject: Map<string, NormOffering[]>;
  offeringsByInstructor: Map<string, NormOffering[]>;
  npmleMeta: NpmleMeta | null;
  scoringByInstructor: Map<string, InstructorScoring>;
  mpByInstructor: Map<string, MisProfesoresRecord & { rawTags?: Record<string, number> | string[] }>;
  cedulasByInstructor: Map<string, CedulaRecord[]>;
  aiByInstructor: Map<string, InstructorAIRecord>;
  insightsDir: string | null;
  loadedBuckets: Set<number>;
  inFlightBuckets: Map<number, Promise<void>>;
  quotaByOffering: Map<string, QuotaRecord>;
  subjectSearch: MiniSearch<{ id: string; subject_code: string; name: string }>;
  instructorSearch: MiniSearch<{ id: string; full_name: string }>;
  groupSearch: MiniSearch<{ id: string; group_code: string; subject_id: string }>;
}

let activeSchool: LoadedSchoolState | null = null;
const inFlightSchoolLoads = new Map<SchoolSlug, Promise<ExtendedFacultyGridMeta>>();
const SEM4_CACHE_ID = 'fingenieria:sem4';
const SEM4_KEY_ID = '__cuadria_sem4__';

interface RestrictedSem4Bundle {
  bundle_id: string;
  school_slug: string;
  restricted_subject_ids: number[];
  subjects: Array<Record<string, unknown>>;
  instructors: Array<Record<string, unknown>>;
  offerings: Array<Record<string, unknown>>;
  scoring_by_instructor_id: Record<string, InstructorScoring>;
  mp_by_instructor_id: Record<string, MisProfesoresRecord>;
  cedulas_by_instructor_id: Record<string, CedulaRecord[]>;
  ai_by_instructor_id: Record<string, unknown>;
}

let restrictedSem4Bundle: RestrictedSem4Bundle | null = null;

// Sliding-window rate limiter for getProfessorProfile (bot throttling)
const PROFILE_WINDOW_MS = 10_000;
const PROFILE_MAX_REQUESTS = 40;
const profileTimestamps: number[] = [];

function checkProfileRateLimit(): void {
  const now = Date.now();
  while (profileTimestamps.length > 0 && now - profileTimestamps[0] > PROFILE_WINDOW_MS) {
    profileTimestamps.shift();
  }
  if (profileTimestamps.length >= PROFILE_MAX_REQUESTS) {
    throw new Error('Demasiadas consultas de perfil en poco tiempo. Espera un momento.');
  }
  profileTimestamps.push(now);
}

/* ── Crypto helpers ─────────────────────────────────────────────────────── */

async function resolveCryptoKey(kid: string): Promise<CryptoKey | undefined> {
  let key = cryptoKeys.get(kid) ?? (activeKid ? cryptoKeys.get(activeKid) : undefined);
  if (!key) {
    const rec = await db.cryptoKeys.get(kid);
    if (rec?.key) {
      cryptoKeys.set(rec.kid, rec.key);
      key = rec.key;
    }
  }
  return key;
}

const sharedTextDecoder = new TextDecoder();

async function decryptBinaryEnvelope<T>(
  kid: string,
  iv: ArrayBuffer | Uint8Array<ArrayBuffer>,
  ct: ArrayBuffer | Uint8Array<ArrayBuffer>
): Promise<T> {
  const key = await resolveCryptoKey(kid);
  if (!key) {
    throw new Error(`No hay llave de descifrado disponible para kid=${kid}`);
  }
  const ivBytes = iv instanceof Uint8Array ? iv : new Uint8Array(iv);
  const ctBytes = ct instanceof Uint8Array ? ct : new Uint8Array(ct);
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: ivBytes },
    key,
    ctBytes
  );
  return JSON.parse(sharedTextDecoder.decode(plaintext)) as T;
}

async function decryptEnvelope<T>(envelope: EncryptedEnvelope): Promise<T> {
  const iv = base64ToUint8Array(envelope.iv);
  const ct = base64ToUint8Array(envelope.ct);
  return decryptBinaryEnvelope<T>(envelope.kid, iv, ct);
}

async function tryReadCachedEncrypted<T>(
  cacheId: string,
  expectedVersion: string,
  allowStaleOffline: boolean
): Promise<T | null> {
  const cached = await db.encBlobs.get(cacheId);
  if (!cached) return null;

  const hasBinary = Boolean(cached.iv && cached.ct);
  const hasLegacy = Boolean(cached.raw);
  if (!hasBinary && !hasLegacy) return null;

  if (!allowStaleOffline && expectedVersion) {
    const versionMatches =
      cached.version === expectedVersion ||
      (!cached.version && cached.updatedAt >= Date.parse(expectedVersion));
    if (!versionMatches) return null;
  }

  try {
    if (hasBinary && cached.iv && cached.ct) {
      return await decryptBinaryEnvelope<T>(cached.kid, cached.iv, cached.ct);
    }
    if (hasLegacy && cached.raw) {
      const parsed = JSON.parse(cached.raw) as EncryptedEnvelope;
      if (isEncryptedEnvelope(parsed)) {
        return await decryptEnvelope<T>(parsed);
      }
    }
  } catch {
    // Delete unreadable/mismatched cached blob so next fetch replaces it cleanly
    try {
      await db.encBlobs.delete(cacheId);
    } catch {
      // Ignore delete errors
    }
  }
  return null;
}

async function fetchJsonOrEncrypted<T>(
  url: string,
  schoolSlug: string,
  bundle: string,
  allowCache: boolean
): Promise<T> {
  const isEnc = url.endsWith('.enc');
  const cacheId = `${schoolSlug}:${bundle}`;
  const expectedVersion = cachedManifest?.generated_at ?? '';

  if (isEnc && allowCache) {
    const hit = await tryReadCachedEncrypted<T>(cacheId, expectedVersion, false);
    if (hit !== null) return hit;
  }

  let res: Response;
  try {
    res = await fetch(url, { cache: 'no-store' });
  } catch (networkErr) {
    // Offline fallback: use cached encrypted blob even if version is older
    if (isEnc && allowCache) {
      const offlineHit = await tryReadCachedEncrypted<T>(cacheId, '', true);
      if (offlineHit !== null) return offlineHit;
    }
    throw networkErr;
  }
  if (!res.ok) {
    throw new Error(`Error al cargar ${url}: HTTP ${res.status}`);
  }
  const json = await res.json();

  if (isEncryptedEnvelope(json)) {
    const iv = base64ToUint8Array(json.iv);
    const ct = base64ToUint8Array(json.ct);
    if (allowCache) {
      try {
        await db.encBlobs.put({
          id: cacheId,
          schoolSlug,
          bundle,
          kid: json.kid,
          version: expectedVersion || undefined,
          updatedAt: Date.now(),
          iv: iv.buffer,
          ct: ct.buffer,
        });
      } catch {
        // Non-fatal if IndexedDB quota is tight
      }
    }
    return await decryptBinaryEnvelope<T>(json.kid, iv, ct);
  }

  return json as T;
}

/* ── Normalization ──────────────────────────────────────────────────────── */

function normalizeOfficial(raw: Record<string, unknown>): {
  careers: Career[];
  study_plans: StudyPlan[];
  subjects: NormSubject[];
  instructors: NormInstructor[];
  offerings: NormOffering[];
} {
  const careersRaw = Array.isArray(raw.careers) ? raw.careers : [];
  const plansRaw = Array.isArray(raw.study_plans) ? raw.study_plans : [];
  const subjectsRaw = Array.isArray(raw.subjects) ? raw.subjects : [];
  const instructorsRaw = Array.isArray(raw.instructors) ? raw.instructors : [];
  const offeringsRaw = Array.isArray(raw.offerings) ? raw.offerings : [];

  const careers: Career[] = careersRaw.map((c) => {
    const o = c as Record<string, unknown>;
    return { ...o, id: String(o.id), name: String(o.name ?? '') };
  });

  const study_plans: StudyPlan[] = plansRaw.map((p) => {
    const o = p as Record<string, unknown>;
    return {
      ...o,
      id: String(o.id),
      career_id: o.career_id != null ? String(o.career_id) : undefined,
      name: String(o.name ?? ''),
    };
  });

  const subjects: NormSubject[] = subjectsRaw.map((s) => {
    const o = s as Record<string, unknown>;
    return {
      id: String(o.id),
      subject_code: String(o.subject_code ?? ''),
      name: String(o.name ?? ''),
      is_lab: Boolean(o.is_lab),
      linked_theory_subject_id:
        o.linked_theory_subject_id != null ? String(o.linked_theory_subject_id) : null,
    };
  });

  const instructors: NormInstructor[] = instructorsRaw.map((i) => {
    const o = i as Record<string, unknown>;
    return {
      id: String(o.id),
      full_name: String(o.full_name ?? ''),
      title_prefix: o.title_prefix != null ? String(o.title_prefix) : null,
    };
  });

  const offerings: NormOffering[] = offeringsRaw.map((off) => {
    const o = off as Record<string, unknown>;
    const offInst = Array.isArray(o.instructors) ? o.instructors : [];
    const blocks = Array.isArray(o.schedule_blocks) ? o.schedule_blocks : [];
    const plansRaw = Array.isArray(o.plans) ? o.plans : [];
    const sqRaw =
      o.static_quota && typeof o.static_quota === 'object'
        ? (o.static_quota as Record<string, unknown>)
        : null;
    const toOptNum = (v: unknown): number | null =>
      typeof v === 'number' && Number.isFinite(v) ? v : null;
    const staticQuota: NormStaticQuota | null = sqRaw
      ? {
          total_seats: toOptNum(sqRaw.total_seats),
          enrolled_seats: toOptNum(sqRaw.enrolled_seats),
          seats_left: toOptNum(sqRaw.seats_left),
        }
      : null;
    return {
      id: String(o.id),
      subject_id: String(o.subject_id),
      group_code: String(o.group_code ?? ''),
      section_code: o.section_code != null ? String(o.section_code) : null,
      offering_type: String(o.offering_type ?? 'theory'),
      modality: o.modality != null ? String(o.modality) : null,
      shift: o.shift != null ? String(o.shift) : null,
      semester_number: typeof o.semester_number === 'number' ? o.semester_number : null,
      is_first_semester_only: Boolean(o.is_first_semester_only),
      instructors: offInst.map((ii) => {
        const x = ii as Record<string, unknown>;
        return {
          instructor_id: String(x.instructor_id),
          role: String(x.role ?? 'titular'),
          raw_role_label: x.raw_role_label != null ? String(x.raw_role_label) : null,
        };
      }),
      plans: plansRaw.map((pl) => {
        const x = (pl && typeof pl === 'object' ? pl : {}) as Record<string, unknown>;
        const sem =
          typeof x.semester_number === 'number' && Number.isFinite(x.semester_number)
            ? x.semester_number
            : null;
        return {
          plan_id: x.plan_id != null ? String(x.plan_id) : null,
          career_id: x.career_id != null ? String(x.career_id) : null,
          semester_number: sem,
        };
      }),
      schedule_blocks: blocks.map((b) => {
        const x = b as Record<string, unknown>;
        const startMin = typeof x.start_minute === 'number' && Number.isFinite(x.start_minute) ? x.start_minute : 0;
        const endMin = typeof x.end_minute === 'number' && Number.isFinite(x.end_minute) ? x.end_minute : 0;
        return {
          instructor_id: x.instructor_id != null ? String(x.instructor_id) : null,
          day_mask: Number(x.day_mask ?? 0),
          start_minute: startMin,
          end_minute: endMin,
          classroom: x.classroom != null ? String(x.classroom) : null,
          block_type: x.block_type != null ? String(x.block_type) : null,
        } satisfies ScheduleBlock;
      }),
      static_quota: staticQuota,
    };
  });

  return { careers, study_plans, subjects, instructors, offerings };
}

function normalizeQuota(raw: Record<string, unknown>): QuotaData {
  const src = (raw.quota_by_offering_id ?? {}) as Record<string, QuotaRecord>;
  const out: Record<string, QuotaRecord> = {};
  for (const [k, v] of Object.entries(src)) {
    out[String(k)] = v;
  }
  return { quota_by_offering_id: out };
}

function requireSchool(): LoadedSchoolState {
  if (!activeSchool) {
    throw new Error('Ninguna facultad está cargada en el worker.');
  }
  return activeSchool;
}

/* ── Offering scoring helper ────────────────────────────────────────────── */

function computeOfferingScore(
  state: LoadedSchoolState,
  offering: NormOffering,
  considerHelpers: boolean
): number | null {
  const titularIds: string[] = [];
  const helperIds: string[] = [];
  for (const oi of offering.instructors) {
    if (isTitularRole(oi.role)) titularIds.push(oi.instructor_id);
    else helperIds.push(oi.instructor_id);
  }

  const getScore = (id: string): number | null => {
    const sc = state.scoringByInstructor.get(id);
    return sc && typeof sc.real_score === 'number' && Number.isFinite(sc.real_score)
      ? sc.real_score
      : null;
  };

  const titularScores = titularIds.map(getScore).filter((x): x is number => x !== null);
  const titularMean =
    titularScores.length > 0
      ? titularScores.reduce((a, b) => a + b, 0) / titularScores.length
      : null;

  if (!considerHelpers || helperIds.length === 0) {
    return titularMean;
  }

  const helperScores = helperIds.map(getScore).filter((x): x is number => x !== null);
  if (helperScores.length === 0) {
    return titularMean;
  }
  const helperMean = helperScores.reduce((a, b) => a + b, 0) / helperScores.length;
  if (titularMean === null) {
    return helperMean;
  }
  return 0.7 * titularMean + 0.3 * helperMean;
}

function hasLiveQuota(state: LoadedSchoolState, offeringId: string): boolean {
  if (!state.meta.hasQuotaData) return true;
  const q = state.quotaByOffering.get(offeringId);
  if (!q) return true;
  if (q.seats_left === null || q.seats_left === undefined) return true;
  return q.seats_left > 0;
}

function buildCanonicalSolverKey(config: SolverConfig): string {
  const sortStr = (arr?: string[]) => (arr ? [...arr].map(String).sort() : []);
  const sortUpper = (arr?: string[]) =>
    arr ? [...arr].map((s) => s.trim().toUpperCase()).sort() : [];
  const manualEntries = Object.entries(config.manualRankings ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => [k, v.map(String)] as const);
  const disabledNorm = (config.disabledRangesByDay ?? [[], [], [], [], [], []]).map((ranges) =>
    [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  );
  const blockedNorm = [...(config.blockedSlots ?? [])].sort(
    (a, b) => a.dayMask - b.dayMask || a.startMinute - b.startMinute || a.endMinute - b.endMinute
  );
  return JSON.stringify({
    schoolSlug: config.schoolSlug,
    subjectIds: sortStr(config.subjectIds),
    subjectPriorityTiers: (config.subjectPriorityTiers ?? []).map((t) => [...t].map(String).sort()),
    whitelistInstructorIds: sortStr(config.whitelistInstructorIds),
    blacklistInstructorIds: sortStr(config.blacklistInstructorIds),
    whitelistGroupCodes: sortUpper(config.whitelistGroupCodes),
    blacklistGroupCodes: sortUpper(config.blacklistGroupCodes),
    disabledRangesByDay: disabledNorm,
    blockedSlots: blockedNorm,
    maxFreeBlocks: config.maxFreeBlocks ?? null,
    minClassesPerDay: config.minClassesPerDay ?? null,
    maxClassesPerDay: config.maxClassesPerDay ?? null,
    considerHelpers: Boolean(config.considerHelpers),
    systemWeight: config.systemWeight ?? 10,
    manualRankings: manualEntries,
    onlyWithQuota: Boolean(config.onlyWithQuota),
  });
}

/* ── Solver cache for pagination (lazy materialization) ─────────────────── */

interface CompactSolution {
  chosen: NormOffering[];
  totalScore: number;
  key: string;
}

interface SolverCacheEntry {
  solutions: CompactSolution[];
  totalGenerated: number;
  candidateCounts: Record<string, number>;
  relaxationSuggestion: RelaxationSuggestion | null;
  rejectionStats: Record<string, number>;
  considerHelpers: boolean;
  schoolSlug: SchoolSlug;
}

let lastSolverKey = '';
let lastSolverCache: SolverCacheEntry | null = null;

const COARSE_ORIGIN_MIN = 420; // 07:00
const COARSE_STEP_MIN = 15; // 15-min buckets -> 64 buckets cover 07:00..23:00
const SCORE_EPS = 1e-9;

function encodeCoarseMask(startMin: number, endMin: number): [number, number] {
  let lo = 0;
  let hi = 0;
  const lastMin = endMin - 1;
  if (startMin < COARSE_ORIGIN_MIN || lastMin >= COARSE_ORIGIN_MIN + 64 * COARSE_STEP_MIN) {
    // Conservative fallback bit for out-of-range times (exact minute check still runs)
    return [0, 0x80000000 | 0];
  }
  const bStart = Math.max(0, Math.floor((startMin - COARSE_ORIGIN_MIN) / COARSE_STEP_MIN));
  const bEnd = Math.min(62, Math.floor((lastMin - COARSE_ORIGIN_MIN) / COARSE_STEP_MIN));
  for (let b = bStart; b <= bEnd; b += 1) {
    if (b < 32) lo |= 1 << b;
    else hi |= 1 << (b - 32);
  }
  return [lo | 0, hi | 0];
}

function compareCompactSolutions(a: CompactSolution, b: CompactSolution): number {
  const diff = b.totalScore - a.totalScore;
  if (Math.abs(diff) > SCORE_EPS) return diff;
  return a.key.localeCompare(b.key);
}

/** Binary min-heap keyed by worst (lowest score, or largest key on tie) at index 0. */
function isBetterSolution(a: CompactSolution, b: CompactSolution): boolean {
  return compareCompactSolutions(a, b) < 0;
}

function isWorseSolution(a: CompactSolution, b: CompactSolution): boolean {
  return compareCompactSolutions(a, b) > 0;
}

function heapSiftUp(heap: CompactSolution[], idx: number): void {
  let i = idx;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    // Keep the WORST solution at heap[0]
    if (isWorseSolution(heap[i], heap[parent])) {
      const tmp = heap[i];
      heap[i] = heap[parent];
      heap[parent] = tmp;
      i = parent;
    } else {
      break;
    }
  }
}

function heapSiftDown(heap: CompactSolution[], idx: number): void {
  let i = idx;
  const n = heap.length;
  while (true) {
    const left = (i << 1) + 1;
    const right = left + 1;
    let worst = i;
    if (left < n && isWorseSolution(heap[left], heap[worst])) worst = left;
    if (right < n && isWorseSolution(heap[right], heap[worst])) worst = right;
    if (worst !== i) {
      const tmp = heap[i];
      heap[i] = heap[worst];
      heap[worst] = tmp;
      i = worst;
    } else {
      break;
    }
  }
}

const POWER_MEAN_P = 0.5; // Concave Generalized Mean M_0.5 (strictly favors balance, preserves exact Branch-and-Bound)

function materializeSchedule(
  state: LoadedSchoolState,
  sol: CompactSolution,
  rankIndex: number,
  considerHelpers: boolean
): ScheduleResult {
  const blocks: ScheduleBlockView[] = [];
  let scoreSum = 0;
  let scoreCount = 0;

  const orderedChosen = [...sol.chosen].sort(
    (a, b) => a.subject_id.localeCompare(b.subject_id) || a.id.localeCompare(b.id)
  );

  orderedChosen.forEach((off, oIdx) => {
    const subj = state.subjects.get(off.subject_id);
    const colorIndex = oIdx % 10;
    const sc = computeOfferingScore(state, off, considerHelpers);
    if (sc !== null) {
      scoreSum += sc;
      scoreCount += 1;
    }
    const quota = state.quotaByOffering.get(off.id);

    for (const b of off.schedule_blocks) {
      if (b.end_minute <= b.start_minute) continue;
      const instId = b.instructor_id ?? off.instructors[0]?.instructor_id ?? null;
      const instName = instId ? state.instructors.get(instId)?.full_name ?? 'Sin asignar' : 'Sin asignar';
      for (const day of dayMaskToDays(b.day_mask)) {
        blocks.push({
          offeringId: off.id,
          subjectId: off.subject_id,
          subjectCode: subj?.subject_code ?? '',
          subjectName: subj?.name ?? '',
          groupCode: off.group_code,
          sectionCode: off.section_code,
          instructorId: instId,
          instructorName: instName,
          classroom: b.classroom,
          blockType: b.block_type,
          day,
          startMinute: b.start_minute,
          endMinute: b.end_minute,
          colorIndex,
          realScore: sc,
          seatsLeft: quota?.seats_left ?? null,
          totalSeats: quota?.total_seats ?? null,
          quotaIsLive: quota?.quota_is_live ?? false,
        });
      }
    }
  });

  const { gapMinutes, daysUsed } = computeScheduleMetrics(blocks);
  const powerMeanScore = Math.pow(Math.max(0, sol.totalScore), 1 / POWER_MEAN_P);
  return {
    id: `sched-${rankIndex + 1}-${orderedChosen.map((o) => o.id).join('_')}`,
    offeringIds: orderedChosen.map((o) => o.id),
    blocks,
    totalScore: Number(powerMeanScore.toFixed(2)),
    avgRealScore: scoreCount > 0 ? Number((scoreSum / scoreCount).toFixed(2)) : null,
    gapMinutes,
    daysUsed,
    hasConflict: false,
  };
}

function computeScheduleMetrics(
  blocks: ScheduleBlockView[]
): { gapMinutes: number; daysUsed: number } {
  const byDay = new Map<number, ScheduleBlockView[]>();
  for (const b of blocks) {
    let arr = byDay.get(b.day);
    if (!arr) {
      arr = [];
      byDay.set(b.day, arr);
    }
    arr.push(b);
  }
  let gapMinutes = 0;
  for (const arr of byDay.values()) {
    arr.sort((a, b) => a.startMinute - b.startMinute);
    for (let i = 1; i < arr.length; i += 1) {
      const gap = arr[i].startMinute - arr[i - 1].endMinute;
      if (gap > 0) gapMinutes += gap;
    }
  }
  return { gapMinutes, daysUsed: byDay.size };
}

/* ── Exposed Comlink API ────────────────────────────────────────────────── */

const vaultApi = {
  async setUnlockKey(kid: string, keyB64: string): Promise<boolean> {
    const raw = base64ToUint8Array(keyB64);
    try {
      const key = await crypto.subtle.importKey(
        'raw',
        raw,
        { name: 'AES-GCM', length: 256 },
        false, // non-extractable
        ['decrypt']
      );
      cryptoKeys.set(kid, key);
      activeKid = kid;
      await db.cryptoKeys.put({
        kid,
        key,
        alg: 'AES-GCM',
        createdAt: Date.now(),
      });
      return true;
    } finally {
      raw.fill(0);
    }
  },

  async hasValidKey(kid: string): Promise<boolean> {
    if (cryptoKeys.has(kid)) return true;
    const rec = await db.cryptoKeys.get(kid);
    if (rec?.key) {
      cryptoKeys.set(rec.kid, rec.key);
      activeKid = rec.kid;
      return true;
    }
    return false;
  },

  async restoreKeyFromDb(kid: string): Promise<boolean> {
    if (cryptoKeys.has(kid)) {
      activeKid = kid;
      return true;
    }
    const rec = await db.cryptoKeys.get(kid);
    if (rec?.key) {
      cryptoKeys.set(rec.kid, rec.key);
      activeKid = rec.kid;
      return true;
    }
    return false;
  },

  async restoreLatestKeyFromDb(): Promise<boolean> {
    if (cryptoKeys.size > 0 && activeKid && activeKid !== SEM4_KEY_ID) return true;
    const all = (await db.cryptoKeys.toArray()).filter((r) => r.kid !== SEM4_KEY_ID);
    if (!all.length) return false;
    all.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
    const latest = all[0];
    if (latest?.key && latest.kid) {
      cryptoKeys.set(latest.kid, latest.key);
      activeKid = latest.kid;
      return true;
    }
    return false;
  },

  isSchoolLoaded(slug?: SchoolSlug): boolean {
    if (!activeSchool) return false;
    if (!slug) return true;
    return activeSchool.slug === slug;
  },

  async fetchSchoolsManifest(): Promise<SchoolEntry[]> {
    const res = await fetch('/data/schools.json', { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`Error al cargar /data/schools.json: HTTP ${res.status}`);
    }
    const data = await res.json();
    const rawSchools = Array.isArray(data?.schools) ? (data.schools as SchoolEntry[]) : [];
    const allowedSet = new Set<string>(ALLOWED_SCHOOL_SLUGS);
    const filteredSchools = rawSchools.filter(
      (s) => s && typeof s.slug === 'string' && s.slug !== 'fes_zaragoza' && allowedSet.has(s.slug)
    );
    const sorted = sortSchools(filteredSchools);
    const exportedAt: string | undefined = data?.exported_at ?? data?.generated_at;

    // Automatically invalidate cached encrypted blobs when a newer export is detected
    // (preserve server-gated sem4 encrypted bundle so whitelisted users never lose it)
    if (exportedAt) {
      try {
        const prevMeta = await db.userState.get('manifest_exported_at');
        if (prevMeta?.value !== exportedAt) {
          const allKeys = await db.encBlobs.toCollection().primaryKeys();
          const staleKeys = allKeys.filter((k) => k !== SEM4_CACHE_ID);
          if (staleKeys.length > 0) {
            await db.encBlobs.bulkDelete(staleKeys);
          }
          await db.userState.put({
            id: 'manifest_exported_at',
            value: exportedAt,
            updatedAt: Date.now(),
          });
        }
      } catch {
        // Non-fatal if IndexedDB write fails
      }
    }

    cachedManifest = {
      schema_version: data?.schema_version,
      generated_at: exportedAt,
      schools: sorted,
    };
    return sorted;
  },

  async setRestrictedSem4Bundle(
    keyB64: string,
    envelope: { iv: string; ct: string }
  ): Promise<boolean> {
    const rawKey = base64ToUint8Array(keyB64);
    try {
      const cryptoKey = await crypto.subtle.importKey(
        'raw',
        rawKey,
        { name: 'AES-GCM', length: 256 },
        false, // non-extractable
        ['decrypt']
      );
      const iv = base64ToUint8Array(envelope.iv);
      const ct = base64ToUint8Array(envelope.ct);
      const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, cryptoKey, ct);
      const decoded = JSON.parse(sharedTextDecoder.decode(plaintext)) as RestrictedSem4Bundle;
      if (decoded && decoded.bundle_id === 'fi_comp_2023_sem4') {
        restrictedSem4Bundle = decoded;
        // Persist encrypted binary blob + non-extractable key so resume works even when Google token expires
        try {
          await db.cryptoKeys.put({
            kid: SEM4_KEY_ID,
            key: cryptoKey,
            alg: 'AES-GCM',
            createdAt: Date.now(),
          });
          await db.encBlobs.put({
            id: SEM4_CACHE_ID,
            schoolSlug: 'fingenieria',
            bundle: 'sem4',
            kid: SEM4_KEY_ID,
            updatedAt: Date.now(),
            iv: iv.buffer,
            ct: ct.buffer,
          });
        } catch {
          // Non-fatal if IndexedDB write fails
        }
        // If fingenieria is already loaded in memory, hot-reload so sem4 appears immediately
        if (activeSchool?.slug === 'fingenieria') {
          await vaultApi.loadSchool('fingenieria');
        }
        return true;
      }
      return false;
    } finally {
      rawKey.fill(0);
    }
  },

  async restoreRestrictedSem4FromDb(): Promise<boolean> {
    if (restrictedSem4Bundle) return true;
    try {
      const keyRec = await db.cryptoKeys.get(SEM4_KEY_ID);
      const blob = await db.encBlobs.get(SEM4_CACHE_ID);
      if (!keyRec?.key || !blob?.iv || !blob?.ct) return false;
      const plaintext = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: new Uint8Array(blob.iv) },
        keyRec.key,
        new Uint8Array(blob.ct)
      );
      const decoded = JSON.parse(sharedTextDecoder.decode(plaintext)) as RestrictedSem4Bundle;
      if (decoded && decoded.bundle_id === 'fi_comp_2023_sem4') {
        restrictedSem4Bundle = decoded;
        if (activeSchool?.slug === 'fingenieria') {
          await vaultApi.loadSchool('fingenieria');
        }
        return true;
      }
    } catch {
      await vaultApi.clearRestrictedSem4Bundle();
    }
    return false;
  },

  async clearRestrictedSem4Bundle(): Promise<void> {
    restrictedSem4Bundle = null;
    try {
      await db.encBlobs.delete(SEM4_CACHE_ID);
      await db.cryptoKeys.delete(SEM4_KEY_ID);
    } catch {
      // Ignore cleanup errors
    }
  },

  async loadSchool(slug: SchoolSlug): Promise<ExtendedFacultyGridMeta> {
    const existing = inFlightSchoolLoads.get(slug);
    if (existing) return existing;

    const promise = (async (): Promise<ExtendedFacultyGridMeta> => {
      if (cryptoKeys.size === 0) {
        await vaultApi.restoreLatestKeyFromDb();
      }
      if (!cachedManifest) {
        await vaultApi.fetchSchoolsManifest();
      }
      const entry = cachedManifest?.schools.find((s) => s.slug === slug);
      if (!entry) {
        throw new Error(`Facultad no encontrada: ${slug}`);
      }
      const paths = getRawPaths(entry);
      if (!paths.official) {
        throw new Error(`No hay ruta de datos oficiales para ${slug}`);
      }

      const [rawOfficial, rawPrivate, rawAi, rawQuota] = await Promise.all([
        fetchJsonOrEncrypted<Record<string, unknown>>(paths.official, slug, 'official', true),
        !paths.insightsDir && paths.privateEnc
          ? fetchJsonOrEncrypted<PrivateData>(paths.privateEnc, slug, 'private', true)
          : Promise.resolve(null),
        !paths.insightsDir && paths.aiEnc
          ? fetchJsonOrEncrypted<AIData>(paths.aiEnc, slug, 'ai', true)
          : Promise.resolve(null),
        entry.quota_realtime_supported && paths.quota
          ? fetchJsonOrEncrypted<Record<string, unknown>>(paths.quota, slug, 'quota', false).catch(() => null)
          : Promise.resolve(null),
      ]);

    // Merge server-gated FI Comp 2023 Sem 4 bundle ONLY when unlocked for a whitelisted user
    if (slug === 'fingenieria' && restrictedSem4Bundle) {
      const mergeById = (
        base: unknown[],
        extra: Array<Record<string, unknown>>
      ): unknown[] => {
        const seen = new Set(
          base.map((item) => String((item as Record<string, unknown>)?.id))
        );
        const out = [...base];
        for (const item of extra) {
          const id = String(item?.id);
          if (!seen.has(id)) {
            seen.add(id);
            out.push(item);
          }
        }
        return out;
      };
      if (Array.isArray(rawOfficial.subjects)) {
        rawOfficial.subjects = mergeById(rawOfficial.subjects, restrictedSem4Bundle.subjects);
      }
      if (Array.isArray(rawOfficial.instructors)) {
        rawOfficial.instructors = mergeById(
          rawOfficial.instructors,
          restrictedSem4Bundle.instructors
        );
      }
      if (Array.isArray(rawOfficial.offerings)) {
        rawOfficial.offerings = mergeById(
          rawOfficial.offerings,
          restrictedSem4Bundle.offerings
        );
      }
      if (rawPrivate) {
        Object.assign(
          rawPrivate.scoring_by_instructor_id,
          restrictedSem4Bundle.scoring_by_instructor_id
        );
        Object.assign(
          rawPrivate.mp_by_instructor_id,
          restrictedSem4Bundle.mp_by_instructor_id
        );
        Object.assign(
          rawPrivate.cedulas_by_instructor_id,
          restrictedSem4Bundle.cedulas_by_instructor_id
        );
      }
      if (rawAi) {
        Object.assign(rawAi.ai_by_instructor_id, restrictedSem4Bundle.ai_by_instructor_id);
      }
    }

    const official = normalizeOfficial(rawOfficial);

    const subjects = new Map<string, NormSubject>();
    const linkedLabsByTheory = new Map<string, string[]>();
    for (const s of official.subjects) {
      subjects.set(s.id, s);
      if (s.is_lab && s.linked_theory_subject_id) {
        const list = linkedLabsByTheory.get(s.linked_theory_subject_id) ?? [];
        list.push(s.id);
        linkedLabsByTheory.set(s.linked_theory_subject_id, list);
      }
    }

    const instructors = new Map<string, NormInstructor>();
    for (const i of official.instructors) {
      instructors.set(i.id, i);
    }

    const offerings = new Map<string, NormOffering>();
    const offeringsBySubject = new Map<string, NormOffering[]>();
    const offeringsByInstructor = new Map<string, NormOffering[]>();

    let minMinute = 24 * 60;
    let maxMinute = 0;
    let hasHelpers = false;
    let hasStaticQuotaData = false;
    const durationCounts = new Map<number, number>();
    const daySet = new Set<number>();
    const semesterSet = new Set<number>();

    for (const off of official.offerings) {
      offerings.set(off.id, off);
      const sList = offeringsBySubject.get(off.subject_id) ?? [];
      sList.push(off);
      offeringsBySubject.set(off.subject_id, sList);

      if (typeof off.semester_number === 'number' && Number.isFinite(off.semester_number) && off.semester_number > 0) {
        semesterSet.add(off.semester_number);
      }

      if (
        off.static_quota &&
        (off.static_quota.total_seats !== null || off.static_quota.seats_left !== null)
      ) {
        hasStaticQuotaData = true;
      }

      for (const oi of off.instructors) {
        if (!isTitularRole(oi.role)) hasHelpers = true;
        const iList = offeringsByInstructor.get(oi.instructor_id) ?? [];
        if (!iList.includes(off)) iList.push(off);
        offeringsByInstructor.set(oi.instructor_id, iList);
      }

      for (const b of off.schedule_blocks) {
        if (b.end_minute <= b.start_minute) continue;
        if (b.start_minute > 0 && b.start_minute < minMinute) minMinute = b.start_minute;
        if (b.end_minute > maxMinute) maxMinute = b.end_minute;
        const dur = b.end_minute - b.start_minute;
        if (dur > 0) {
          durationCounts.set(dur, (durationCounts.get(dur) ?? 0) + 1);
        }
        for (const d of dayMaskToDays(b.day_mask)) {
          daySet.add(d);
        }
      }
    }

    let modeDuration = 60;
    let modeCount = 0;
    for (const [dur, count] of durationCounts.entries()) {
      if (count > modeCount) {
        modeCount = count;
        modeDuration = dur;
      }
    }

    const scoringByInstructor = new Map<string, InstructorScoring>();
    if (rawPrivate?.scoring_by_instructor_id) {
      for (const [k, v] of Object.entries(rawPrivate.scoring_by_instructor_id)) {
        scoringByInstructor.set(String(k), v);
      }
    }

    const mpByInstructor = new Map<
      string,
      MisProfesoresRecord & { rawTags?: Record<string, number> | string[] }
    >();
    if (rawPrivate?.mp_by_instructor_id) {
      for (const [k, v] of Object.entries(rawPrivate.mp_by_instructor_id)) {
        const rec = v as MisProfesoresRecord & { tags: Record<string, number> | string[] };
        mpByInstructor.set(String(k), { ...rec, rawTags: rec.tags });
      }
    }

    const cedulasByInstructor = new Map<string, CedulaRecord[]>();
    if (rawPrivate?.cedulas_by_instructor_id) {
      for (const [k, v] of Object.entries(rawPrivate.cedulas_by_instructor_id)) {
        cedulasByInstructor.set(String(k), Array.isArray(v) ? v : []);
      }
    }

    const aiByInstructor = new Map<string, InstructorAIRecord>();
    if (rawAi?.ai_by_instructor_id) {
      for (const [k, v] of Object.entries(rawAi.ai_by_instructor_id)) {
        aiByInstructor.set(String(k), v);
      }
    }

    if (slug === 'fingenieria' && restrictedSem4Bundle) {
      for (const [k, v] of Object.entries(restrictedSem4Bundle.scoring_by_instructor_id ?? {})) {
        scoringByInstructor.set(String(k), v);
      }
      for (const [k, v] of Object.entries(restrictedSem4Bundle.mp_by_instructor_id ?? {})) {
        const rec = v as MisProfesoresRecord & { tags: Record<string, number> | string[] };
        mpByInstructor.set(String(k), { ...rec, rawTags: rec.tags });
      }
      for (const [k, v] of Object.entries(restrictedSem4Bundle.cedulas_by_instructor_id ?? {})) {
        cedulasByInstructor.set(String(k), Array.isArray(v) ? v : []);
      }
      for (const [k, v] of Object.entries(restrictedSem4Bundle.ai_by_instructor_id ?? {})) {
        aiByInstructor.set(String(k), v as InstructorAIRecord);
      }
    }

    const quotaByOffering = new Map<string, QuotaRecord>();
    if (rawQuota) {
      const normalized = normalizeQuota(rawQuota);
      for (const [k, v] of Object.entries(normalized.quota_by_offering_id)) {
        quotaByOffering.set(k, v);
      }
    }
    // Merge static_quota from offerings when live quota isn't present for that offering
    for (const off of official.offerings) {
      const sq = off.static_quota;
      if (!sq || (sq.total_seats === null && sq.seats_left === null)) continue;
      if (!quotaByOffering.has(off.id)) {
        quotaByOffering.set(off.id, {
          total_seats: sq.total_seats ?? null,
          enrolled_seats: sq.enrolled_seats ?? null,
          seats_left: sq.seats_left ?? null,
          quota_is_live: false,
          quota_updated_at: null,
        });
      }
    }

    // Build MiniSearch indexes
    const subjectSearch = new MiniSearch<{ id: string; subject_code: string; name: string }>({
      fields: ['name', 'subject_code'],
      storeFields: ['id', 'subject_code', 'name'],
      searchOptions: { fuzzy: 0.2, prefix: true, boost: { subject_code: 2, name: 1 } },
    });
    subjectSearch.addAll(
      official.subjects.map((s) => ({
        id: s.id,
        subject_code: s.subject_code,
        name: s.name,
      }))
    );

    const instructorSearch = new MiniSearch<{ id: string; full_name: string }>({
      fields: ['full_name'],
      storeFields: ['id', 'full_name'],
      searchOptions: { fuzzy: 0.2, prefix: true },
    });
    instructorSearch.addAll(
      official.instructors.map((i) => ({
        id: i.id,
        full_name: i.full_name,
      }))
    );

    const groupSearch = new MiniSearch<{ id: string; group_code: string; subject_id: string }>({
      fields: ['group_code'],
      storeFields: ['id', 'group_code', 'subject_id'],
      searchOptions: { fuzzy: 0.1, prefix: true },
    });
    groupSearch.addAll(
      official.offerings.map((o) => ({
        id: o.id,
        group_code: o.group_code,
        subject_id: o.subject_id,
      }))
    );

    const availableSemesters = Array.from(semesterSet).sort((a, b) => a - b);
    const hasQuotaData = Boolean(entry.quota_realtime_supported) || hasStaticQuotaData;

    const meta: ExtendedFacultyGridMeta = {
      slug,
      shortName: getSchoolShortName(slug),
      name: entry.name,
      campus: entry.campus,
      subjectCount: official.subjects.length,
      instructorCount: official.instructors.length,
      offeringCount: official.offerings.length,
      quotaRealtimeSupported: Boolean(entry.quota_realtime_supported),
      currentTerm: entry.current_term,
      isAvailable: entry.portal_status !== 'unavailable',
      minMinute: minMinute < maxMinute ? Math.floor(minMinute / 60) * 60 : 7 * 60,
      maxMinute: minMinute < maxMinute ? Math.ceil(maxMinute / 60) * 60 : 22 * 60,
      blockMinutes: roundBlockMinutes(modeDuration),
      hasHelpers,
      hasQuotaData,
      hasCareers: official.careers.length > 0,
      hasStudyPlans: official.study_plans.length > 0,
      hasSemesters: availableSemesters.length > 0,
      availableSemesters,
      scheduleModel: entry.schedule_model ?? 'subject_based',
      availableDays: daySet.size > 0 ? Array.from(daySet).sort((a, b) => a - b) : [0, 1, 2, 3, 4],
    };

    activeSchool = {
      slug,
      entry,
      meta,
      careers: official.careers,
      studyPlans: official.study_plans,
      subjects,
      linkedLabsByTheory,
      instructors,
      offerings,
      offeringsBySubject,
      offeringsByInstructor,
      npmleMeta: rawPrivate?.npmle_meta ?? cachedManifest?.npmle_meta ?? null,
      scoringByInstructor,
      mpByInstructor,
      cedulasByInstructor,
      aiByInstructor,
      insightsDir: paths.insightsDir,
      loadedBuckets: new Set<number>(),
      inFlightBuckets: new Map<number, Promise<void>>(),
      quotaByOffering,
      subjectSearch,
      instructorSearch,
      groupSearch,
    };

      lastSolverKey = '';
      lastSolverCache = null;

      return meta;
    })();

    inFlightSchoolLoads.set(slug, promise);
    try {
      return await promise;
    } finally {
      inFlightSchoolLoads.delete(slug);
    }
  },

  async refreshQuotas(slug: SchoolSlug): Promise<QuotaRefreshResult> {
    const state = requireSchool();
    if (state.slug !== slug || !state.entry.quota_realtime_supported) {
      return { changedCount: 0, newlyZeroSeatLabels: [], lastUpdated: Date.now() };
    }
    const paths = getRawPaths(state.entry);
    if (!paths.quota) {
      return { changedCount: 0, newlyZeroSeatLabels: [], lastUpdated: Date.now() };
    }
    const raw = await fetchJsonOrEncrypted<Record<string, unknown>>(paths.quota, slug, 'quota', false);
    const normalized = normalizeQuota(raw);
    let changedCount = 0;
    const newlyZeroSeatLabels: string[] = [];

    for (const [id, next] of Object.entries(normalized.quota_by_offering_id)) {
      const prev = state.quotaByOffering.get(id);
      if (
        !prev ||
        prev.seats_left !== next.seats_left ||
        prev.enrolled_seats !== next.enrolled_seats
      ) {
        changedCount += 1;
        if (
          prev &&
          (prev.seats_left ?? 0) > 0 &&
          next.seats_left !== null &&
          next.seats_left <= 0
        ) {
          const off = state.offerings.get(id);
          const subj = off ? state.subjects.get(off.subject_id) : undefined;
          newlyZeroSeatLabels.push(
            subj ? `${subj.subject_code} · Gpo ${off?.group_code ?? ''}` : id
          );
        }
      }
      state.quotaByOffering.set(id, next);
    }

    lastSolverKey = '';
    lastSolverCache = null;

    return { changedCount, newlyZeroSeatLabels, lastUpdated: Date.now() };
  },

  searchSubjects(query: string, limit = 15): SubjectWithLinks[] {
    const state = requireSchool();
    const trimmed = query.trim();
    const hits = trimmed
      ? state.subjectSearch.search(trimmed).slice(0, limit).map((r) => String(r.id))
      : Array.from(state.subjects.keys()).slice(0, limit);
    return vaultApi.getSubjectsByIds(hits);
  },

  getSubjectsByIds(ids: string[]): SubjectWithLinks[] {
    const state = requireSchool();
    const out: SubjectWithLinks[] = [];
    for (const id of ids) {
      const s = state.subjects.get(String(id));
      if (!s) continue;
      out.push({
        ...s,
        linkedLabIds: state.linkedLabsByTheory.get(s.id) ?? [],
        linkedTheoryId: s.linked_theory_subject_id,
        offeringCount: (state.offeringsBySubject.get(s.id) ?? []).length,
      });
    }
    return out;
  },

  getCareersAndPlans(): { careers: Career[]; studyPlans: StudyPlan[] } {
    const state = requireSchool();
    return { careers: state.careers, studyPlans: state.studyPlans };
  },

  getSubjectsByAcademicSelection(params: {
    careerId?: string | null;
    planId?: string | null;
    semester?: number | null;
  }): SubjectWithLinks[] {
    const state = requireSchool();
    const careerId = params.careerId != null && String(params.careerId).trim() !== '' ? String(params.careerId) : null;
    const planId = params.planId != null && String(params.planId).trim() !== '' ? String(params.planId) : null;
    const semester =
      typeof params.semester === 'number' && Number.isFinite(params.semester) && params.semester > 0
        ? params.semester
        : null;

    if (!careerId && !planId && !semester) {
      return [];
    }

    const matchedIds = new Set<string>();
    for (const off of state.offerings.values()) {
      const hasPerPlanSem = off.plans.some((pl) => pl.semester_number !== null);

      const matches = off.plans.some((pl) => {
        if (careerId && (pl.career_id === null || String(pl.career_id) !== careerId)) {
          return false;
        }
        if (planId && (pl.plan_id === null || String(pl.plan_id) !== planId)) {
          return false;
        }
        if (semester !== null) {
          // Prefer exact per-(plan, career) semester_number when available on this offering
          const effectiveSem =
            pl.semester_number !== null
              ? pl.semester_number
              : hasPerPlanSem
                ? null
                : off.semester_number;
          if (effectiveSem !== semester) return false;
        }
        return true;
      });

      if (!matches) continue;

      matchedIds.add(off.subject_id);
      const linkedLabs = state.linkedLabsByTheory.get(off.subject_id);
      if (linkedLabs) {
        for (const labId of linkedLabs) {
          // Only auto-attach linked lab if it isn't explicitly placed in a different semester of this plan
          const labOffs = state.offeringsBySubject.get(labId) ?? [];
          const labHasPlans = labOffs.some((lo) => lo.plans.length > 0);
          if (!labHasPlans || (!careerId && !planId && semester === null)) {
            matchedIds.add(labId);
          }
        }
      }
    }

    return vaultApi
      .getSubjectsByIds(Array.from(matchedIds))
      .sort((a, b) => a.name.localeCompare(b.name, 'es-MX'));
  },

  getDivergentSemestersForPlans(
    basePlanId: string,
    fieldPlanIds: string[]
  ): number[] {
    const state = requireSchool();
    if (!basePlanId || fieldPlanIds.length === 0) return [];
    const tracked = new Set<string>([String(basePlanId), ...fieldPlanIds.map(String)]);
    const byPlanSem = new Map<string, Set<string>>();

    for (const off of state.offerings.values()) {
      for (const pl of off.plans) {
        if (pl.plan_id === null) continue;
        const pid = String(pl.plan_id);
        if (!tracked.has(pid)) continue;
        const sem = pl.semester_number ?? off.semester_number;
        if (sem === null || sem === undefined) continue;
        const key = `${pid}:${sem}`;
        let set = byPlanSem.get(key);
        if (!set) {
          set = new Set<string>();
          byPlanSem.set(key, set);
        }
        set.add(off.subject_id);
      }
    }

    const divergent: number[] = [];
    for (let sem = 1; sem <= 14; sem += 1) {
      const baseSet = byPlanSem.get(`${basePlanId}:${sem}`);
      const baseSize = baseSet?.size ?? 0;
      let differs = false;
      for (const fid of fieldPlanIds) {
        const fSet = byPlanSem.get(`${fid}:${sem}`);
        const fSize = fSet?.size ?? 0;
        if (fSize !== baseSize) {
          differs = true;
          break;
        }
        if (fSet && baseSet) {
          for (const sid of fSet) {
            if (!baseSet.has(sid)) {
              differs = true;
              break;
            }
          }
          if (differs) break;
        }
      }
      if (differs) divergent.push(sem);
    }
    return divergent;
  },

  getOfferingsForSubjects(subjectIds: string[]): OfferingSummaryRow[] {
    const state = requireSchool();
    if (!subjectIds || subjectIds.length === 0) return [];
    const seen = new Set<string>();
    const rows: OfferingSummaryRow[] = [];

    for (const rawSid of subjectIds) {
      const sid = String(rawSid);
      const offs = state.offeringsBySubject.get(sid) ?? [];
      const subj = state.subjects.get(sid);
      for (const off of offs) {
        if (seen.has(off.id)) continue;
        seen.add(off.id);

        const instructorIds = off.instructors.map((i) => i.instructor_id);
        const instructorNames = instructorIds.map(
          (id) => state.instructors.get(id)?.full_name ?? 'Sin asignar'
        );
        const primaryTitular = off.instructors.find((i) => isTitularRole(i.role));
        const primaryId = primaryTitular?.instructor_id ?? instructorIds[0] ?? null;
        const primaryInstructorName = primaryId
          ? state.instructors.get(primaryId)?.full_name ?? null
          : null;

        const q = state.quotaByOffering.get(off.id);
        const hasQuota = Boolean(q && (q.total_seats !== null || q.seats_left !== null));

        rows.push({
          offeringId: off.id,
          subjectId: off.subject_id,
          subjectCode: subj?.subject_code ?? '',
          subjectName: subj?.name ?? '',
          groupCode: off.group_code,
          sectionCode: off.section_code,
          instructorIds,
          instructorNames,
          primaryInstructorName,
          seatsLeft: q?.seats_left ?? null,
          totalSeats: q?.total_seats ?? null,
          quotaIsLive: q?.quota_is_live ?? false,
          hasQuota,
        });
      }
    }

    rows.sort((a, b) => {
      const gc = a.groupCode.localeCompare(b.groupCode, 'es-MX', { numeric: true });
      if (gc !== 0) return gc;
      const sc = (a.sectionCode ?? '').localeCompare(b.sectionCode ?? '', 'es-MX', { numeric: true });
      if (sc !== 0) return sc;
      return a.subjectCode.localeCompare(b.subjectCode, 'es-MX', { numeric: true });
    });

    return rows;
  },

  async ensureInsightsForInstructors(
    instructorIds: string[]
  ): Promise<{ newlyLoaded: number; totalBuckets: number }> {
    const state = requireSchool();
    if (!state.insightsDir || instructorIds.length === 0) {
      return { newlyLoaded: 0, totalBuckets: state.loadedBuckets.size };
    }

    const neededBuckets = new Set<number>();
    for (const rawId of instructorIds) {
      const idx = insightBucketIndex(String(rawId));
      if (!state.loadedBuckets.has(idx)) {
        neededBuckets.add(idx);
      }
    }
    if (neededBuckets.size === 0) {
      return { newlyLoaded: 0, totalBuckets: state.loadedBuckets.size };
    }

    let newlyLoaded = 0;
    const tasks = Array.from(neededBuckets).map(async (bucketIdx) => {
      const existing = state.inFlightBuckets.get(bucketIdx);
      if (existing) {
        await existing;
        return;
      }
      const p = (async () => {
        const fname = await insightBucketFilename(state.slug, bucketIdx);
        const url = `${state.insightsDir}/${fname}`;
        const payload = await fetchJsonOrEncrypted<InsightsBucketPayload>(
          url,
          state.slug,
          `insight:${bucketIdx}`,
          true
        );
        if (payload.scoring_by_instructor_id) {
          for (const [k, v] of Object.entries(payload.scoring_by_instructor_id)) {
            state.scoringByInstructor.set(String(k), v);
          }
        }
        if (payload.mp_by_instructor_id) {
          for (const [k, v] of Object.entries(payload.mp_by_instructor_id)) {
            state.mpByInstructor.set(String(k), { ...v, rawTags: v.tags });
          }
        }
        if (payload.cedulas_by_instructor_id) {
          for (const [k, v] of Object.entries(payload.cedulas_by_instructor_id)) {
            state.cedulasByInstructor.set(String(k), Array.isArray(v) ? v : []);
          }
        }
        if (payload.ai_by_instructor_id) {
          for (const [k, v] of Object.entries(payload.ai_by_instructor_id)) {
            state.aiByInstructor.set(String(k), v);
          }
        }
        state.loadedBuckets.add(bucketIdx);
        newlyLoaded += 1;
      })();
      state.inFlightBuckets.set(bucketIdx, p);
      try {
        await p;
      } finally {
        state.inFlightBuckets.delete(bucketIdx);
      }
    });

    await Promise.all(tasks);
    if (newlyLoaded > 0) {
      lastSolverKey = '';
      lastSolverCache = null;
    }
    return { newlyLoaded, totalBuckets: state.loadedBuckets.size };
  },

  async ensureInsightsForSubjects(
    subjectIds: string[]
  ): Promise<{ newlyLoaded: number; totalBuckets: number }> {
    const state = requireSchool();
    if (!state.insightsDir || subjectIds.length === 0) {
      return { newlyLoaded: 0, totalBuckets: state.loadedBuckets.size };
    }
    const instIds = new Set<string>();
    const expanded = new Set<string>(subjectIds.map(String));
    for (const sid of subjectIds) {
      const labs = state.linkedLabsByTheory.get(String(sid));
      if (labs) {
        for (const lid of labs) expanded.add(lid);
      }
    }
    for (const sid of expanded) {
      const offs = state.offeringsBySubject.get(sid) ?? [];
      for (const off of offs) {
        for (const oi of off.instructors) {
          instIds.add(String(oi.instructor_id));
        }
      }
    }
    return vaultApi.ensureInsightsForInstructors(Array.from(instIds));
  },

  async getProfessorsForSubjectsWorstToBest(subjectIds: string[]): Promise<ProfessorSummaryRow[]> {
    if (!subjectIds || subjectIds.length === 0) return [];
    return vaultApi.getProfessorsForSubjects(subjectIds, {
      sortBy: 'real_score',
      sortDir: 'asc',
    });
  },

  searchInstructors(query: string, limit = 15): Instructor[] {
    const state = requireSchool();
    const trimmed = query.trim();
    const hits = trimmed
      ? state.instructorSearch.search(trimmed).slice(0, limit).map((r) => String(r.id))
      : Array.from(state.instructors.keys()).slice(0, limit);
    const out: Instructor[] = [];
    for (const id of hits) {
      const inst = state.instructors.get(id);
      if (inst) out.push(inst);
    }
    return out;
  },

  searchGroups(
    query: string,
    subjectIds?: string[],
    limit = 15
  ): Array<{ offeringId: string; groupCode: string; subjectId: string; subjectName: string }> {
    const state = requireSchool();
    const allowedSubjects = subjectIds && subjectIds.length > 0 ? new Set(subjectIds) : null;
    const trimmed = query.trim();
    const out: Array<{
      offeringId: string;
      groupCode: string;
      subjectId: string;
      subjectName: string;
    }> = [];
    const seen = new Set<string>();

    const candidates = trimmed
      ? state.groupSearch.search(trimmed).map((r) => String(r.id))
      : Array.from(state.offerings.keys());

    for (const id of candidates) {
      if (out.length >= limit) break;
      const off = state.offerings.get(id);
      if (!off) continue;
      if (allowedSubjects && !allowedSubjects.has(off.subject_id)) continue;
      const key = `${off.subject_id}:${off.group_code}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        offeringId: off.id,
        groupCode: off.group_code,
        subjectId: off.subject_id,
        subjectName: state.subjects.get(off.subject_id)?.name ?? '',
      });
    }
    return out;
  },

  async getProfessorsForSubjects(
    subjectIds: string[],
    filters?: ExtendedCatalogFilters
  ): Promise<ProfessorSummaryRow[]> {
    const state = requireSchool();
    if (subjectIds.length > 0 && state.insightsDir) {
      await vaultApi.ensureInsightsForSubjects(subjectIds);
    }
    const subjectSet = subjectIds.length > 0 ? new Set(subjectIds.map(String)) : null;

    const instMap = new Map<
      string,
      { subjectIds: Set<string>; groupCodes: Set<string>; isHelper: boolean; hasQuota: boolean }
    >();

    const targetOfferings: NormOffering[] = [];
    if (subjectSet) {
      for (const sid of subjectSet) {
        const list = state.offeringsBySubject.get(sid);
        if (list) targetOfferings.push(...list);
      }
    } else {
      for (const off of state.offerings.values()) {
        targetOfferings.push(off);
      }
    }

    for (const off of targetOfferings) {
      const offHasQuota = hasLiveQuota(state, off.id);
      for (const oi of off.instructors) {
        let entry = instMap.get(oi.instructor_id);
        if (!entry) {
          entry = {
            subjectIds: new Set(),
            groupCodes: new Set(),
            isHelper: true,
            hasQuota: false,
          };
          instMap.set(oi.instructor_id, entry);
        }
        entry.subjectIds.add(off.subject_id);
        if (off.group_code) entry.groupCodes.add(off.group_code);
        if (isTitularRole(oi.role)) entry.isHelper = false;
        if (offHasQuota) entry.hasQuota = true;
      }
    }

    const qLower = filters?.query?.trim().toLowerCase() ?? '';
    const rows: ProfessorSummaryRow[] = [];

    for (const [instId, meta] of instMap.entries()) {
      const inst = state.instructors.get(instId);
      if (!inst) continue;

      if (qLower && !inst.full_name.toLowerCase().includes(qLower)) continue;
      if (filters?.excludeHelpers && meta.isHelper) continue;
      if (filters?.onlyWithQuota && !meta.hasQuota) continue;

      const scoring = state.scoringByInstructor.get(instId);
      const mp = state.mpByInstructor.get(instId);
      const cedulas = state.cedulasByInstructor.get(instId) ?? [];
      const ai = state.aiByInstructor.get(instId);

      const primaryCedula = cedulas.find((c) => c.is_primary) ?? cedulas[0] ?? null;

      const realScore = scoring?.real_score ?? null;
      const ratingCount = scoring?.rating_count ?? mp?.total_ratings ?? 0;
      const mpScore = mp?.global_score ?? null;
      const mpRecommendationPct = mp?.recommendation_percentage ?? null;
      const aiGlobalScore = ai?.global_score ?? null;
      const aiProfessorScore = ai?.professor_score ?? null;
      const aiDifficultyScore = ai?.difficulty_score ?? null;
      const mandatoryAttendanceScore = ai?.mandatory_attendance_score ?? null;

      if (filters?.onlyRated && (realScore === null || ratingCount <= 0)) continue;
      if (filters?.onlyWithCedula && cedulas.length === 0) continue;
      if (filters?.minRealScore != null && (realScore === null || realScore < filters.minRealScore)) {
        continue;
      }
      if (filters?.minMpScore != null && (mpScore === null || mpScore < filters.minMpScore)) {
        continue;
      }
      const minGlobalAi = filters?.minGlobalAiScore ?? filters?.minAiGlobalScore ?? null;
      if (
        minGlobalAi != null &&
        (aiGlobalScore === null || aiGlobalScore < minGlobalAi)
      ) {
        continue;
      }
      if (
        filters?.minQualityAiScore != null &&
        (aiProfessorScore === null || aiProfessorScore < filters.minQualityAiScore)
      ) {
        continue;
      }
      if (
        filters?.minDifficultyAiScore != null &&
        (aiDifficultyScore === null || aiDifficultyScore < filters.minDifficultyAiScore)
      ) {
        continue;
      }
      if (
        filters?.minAttendanceAiScore != null &&
        (mandatoryAttendanceScore === null || mandatoryAttendanceScore < filters.minAttendanceAiScore)
      ) {
        continue;
      }
      if (
        filters?.maxDifficulty != null &&
        aiDifficultyScore !== null &&
        aiDifficultyScore > filters.maxDifficulty
      ) {
        continue;
      }
      if (
        filters?.maxAttendance != null &&
        mandatoryAttendanceScore !== null &&
        mandatoryAttendanceScore > filters.maxAttendance
      ) {
        continue;
      }

      rows.push({
        instructorId: inst.id,
        fullName: inst.full_name,
        titlePrefix: inst.title_prefix,
        subjectIds: Array.from(meta.subjectIds),
        realScore,
        ratingCount,
        mpScore,
        mpRecommendationPct,
        aiGlobalScore,
        aiProfessorScore,
        aiDifficultyScore,
        mandatoryAttendanceScore,
        cedulaYear: primaryCedula?.year_issued ?? null,
        cedulaProfession: primaryCedula?.profession ?? primaryCedula?.raw_profession ?? null,
        cedulaInstitution: primaryCedula?.institution ?? null,
        top3Pros: (ai?.advantages ?? []).slice(0, 3),
        top3Cons: (ai?.disadvantages ?? []).slice(0, 3),
        groupCodes: Array.from(meta.groupCodes),
        isHelper: meta.isHelper,
        hasQuota: meta.hasQuota,
      });
    }

    const sortBy: ExtendedCatalogSortKey = filters?.sortBy ?? 'real_score';
    const dir = filters?.sortDir === 'asc' ? 1 : -1;

    rows.sort((a, b) => {
      if (sortBy === 'name') {
        return a.fullName.localeCompare(b.fullName, 'es-MX') * dir;
      }
      const getVal = (r: ProfessorSummaryRow): number | null => {
        switch (sortBy) {
          case 'real_score':
            return r.realScore;
          case 'mp_score':
            return r.mpScore;
          case 'mp_recommendation_pct':
            return r.mpRecommendationPct;
          case 'ai_global_score':
            return r.aiGlobalScore;
          case 'ai_professor_score':
            return r.aiProfessorScore;
          case 'ai_difficulty_score':
            return r.aiDifficultyScore;
          case 'mandatory_attendance_score':
            return r.mandatoryAttendanceScore;
          case 'rating_count':
            return r.ratingCount;
          case 'cedula_year':
            return r.cedulaYear;
          default:
            return r.realScore;
        }
      };
      const av = getVal(a);
      const bv = getVal(b);
      if (av === null && bv === null) return a.fullName.localeCompare(b.fullName, 'es-MX');
      if (av === null) return 1;
      if (bv === null) return -1;
      if (av === bv) return a.fullName.localeCompare(b.fullName, 'es-MX');
      return (av - bv) * dir;
    });

    return rows;
  },

  async getProfessorProfile(instructorId: string): Promise<ProfessorFullProfile | null> {
    checkProfileRateLimit();
    const state = requireSchool();
    const id = String(instructorId);
    const instructor = state.instructors.get(id);
    if (!instructor) return null;
    if (state.insightsDir) {
      await vaultApi.ensureInsightsForInstructors([id]);
    }

    const offerings = state.offeringsByInstructor.get(id) ?? [];
    const subjectIds = new Set<string>();
    const groupCodes = new Set<string>();
    let isHelper = true;
    for (const off of offerings) {
      subjectIds.add(off.subject_id);
      if (off.group_code) groupCodes.add(off.group_code);
      for (const oi of off.instructors) {
        if (oi.instructor_id === id && isTitularRole(oi.role)) {
          isHelper = false;
        }
      }
    }

    const mpRaw = state.mpByInstructor.get(id) ?? null;
    const aiRaw = state.aiByInstructor.get(id) ?? null;

    return {
      instructor,
      scoring: state.scoringByInstructor.get(id) ?? null,
      mp: mpRaw ? { ...mpRaw, tags: mpRaw.rawTags ?? mpRaw.tags } : null,
      cedulas: state.cedulasByInstructor.get(id) ?? [],
      ai: aiRaw
        ? { ...aiRaw, expected_evaluation: aiRaw.expected_evaluation ?? null }
        : null,
      subjectIds: Array.from(subjectIds),
      groupCodes: Array.from(groupCodes),
      isHelper,
      offerings,
    };
  },

  async solveScheduleBatch(
    config: SolverConfig,
    offset = 0,
    batchSize = 8
  ): Promise<SolveBatchResult> {
    const state = requireSchool();
    if (state.insightsDir && config.subjectIds.length > 0) {
      await vaultApi.ensureInsightsForSubjects(config.subjectIds);
    }
    const solverKey = buildCanonicalSolverKey(config);

    const applySubjectColors = (list: ScheduleResult[]): ScheduleResult[] => {
      if (!config.subjectColors) return list;
      return list.map((sched) => ({
        ...sched,
        blocks: sched.blocks.map((b) => ({
          ...b,
          colorIndex: config.subjectColors?.[b.subjectId] ?? b.colorIndex,
        })),
      }));
    };

    if (
      solverKey === lastSolverKey &&
      lastSolverCache &&
      lastSolverCache.schoolSlug === state.meta.slug
    ) {
      const safeOffset = Math.max(0, offset);
      const slice = lastSolverCache.solutions.slice(safeOffset, safeOffset + batchSize);
      const materialized = slice.map((sol, i) =>
        materializeSchedule(state, sol, safeOffset + i, lastSolverCache!.considerHelpers)
      );
      return {
        schedules: applySubjectColors(materialized),
        totalGenerated: lastSolverCache.totalGenerated,
        hasMore: safeOffset + batchSize < lastSolverCache.solutions.length,
        candidateCounts: lastSolverCache.candidateCounts,
        relaxationSuggestion: lastSolverCache.relaxationSuggestion,
        rejectionStats: lastSolverCache.rejectionStats,
      };
    }

    const subjectIds = Array.from(new Set(config.subjectIds.map(String))).sort((a, b) =>
      a.localeCompare(b)
    );
    if (subjectIds.length === 0) {
      return {
        schedules: [],
        totalGenerated: 0,
        hasMore: false,
        candidateCounts: {},
        relaxationSuggestion: null,
        rejectionStats: {},
      };
    }

    // Priority tier weights: w(L) = 1 / 1.35^(L-1), normalized to sum 1
    const rawWeights = new Map<string, number>();
    const tiers = config.subjectPriorityTiers.length > 0 ? config.subjectPriorityTiers : [subjectIds];
    let weightSum = 0;
    tiers.forEach((tier, idx) => {
      const w = 1 / Math.pow(1.35, idx);
      for (const sid of tier) {
        if (!rawWeights.has(sid)) {
          rawWeights.set(sid, w);
          weightSum += w;
        }
      }
    });
    for (const sid of subjectIds) {
      if (!rawWeights.has(sid)) {
        rawWeights.set(sid, 1);
        weightSum += 1;
      }
    }
    const normWeights = new Map<string, number>();
    for (const [sid, w] of rawWeights.entries()) {
      normWeights.set(sid, weightSum > 0 ? w / weightSum : 1 / subjectIds.length);
    }

    const whitelistInst = new Set((config.whitelistInstructorIds ?? []).map(String));
    const blacklistInst = new Set((config.blacklistInstructorIds ?? []).map(String));
    const whitelistGroups = new Set((config.whitelistGroupCodes ?? []).map((g) => g.trim().toUpperCase()));
    const blacklistGroups = new Set((config.blacklistGroupCodes ?? []).map((g) => g.trim().toUpperCase()));

    // Normalize disabled ranges per day (0..5)
    const disabledByDay: Array<Array<[number, number]>> = [[], [], [], [], [], []];
    if (config.disabledRangesByDay) {
      for (let d = 0; d < 6; d += 1) {
        disabledByDay[d] = [...(config.disabledRangesByDay[d] ?? [])];
      }
    }
    if (config.blockedSlots) {
      for (const slot of config.blockedSlots) {
        for (const d of dayMaskToDays(slot.dayMask)) {
          disabledByDay[d].push([slot.startMinute, slot.endMinute]);
        }
      }
    }

    const enforceQuota = Boolean(config.onlyWithQuota) && state.meta.hasQuotaData;
    const considerHelpers = Boolean(config.considerHelpers) && state.meta.hasHelpers;
    const systemWeight = config.systemWeight ?? 10; // 0..10 (10 = 100% Cuadrix/system, 0 = 100% manual)
    const sysRatio = Math.max(0, Math.min(1, systemWeight / 10));
    const manRatio = 1 - sysRatio;
    const rejectionStats: Record<string, number> = {
      quota: 0,
      blacklistInstructor: 0,
      whitelistInstructor: 0,
      blacklistGroup: 0,
      whitelistGroup: 0,
      disabledTime: 0,
      overlap: 0,
      dailyLimits: 0,
      maxFreeBlocks: 0,
    };

    interface PrecompCand {
      off: NormOffering;
      score: number;
      groupNorm: string;
      /** 6-bit mask of active days */
      activeDayMask: number;
      /** Precomputed 15-min coarse bitmasks per day (lo/hi) */
      maskLo: Int32Array;
      maskHi: Int32Array;
      /** Precomputed exact [start, end] minute intervals per day (sorted, merged) */
      rangesByDay: Array<Array<[number, number]>>;
      /** Flat list of days present for fast loops */
      days: number[];
    }

    const candidateCounts: Record<string, number> = {};
    const candidatesBySubject: Array<{ subjectId: string; offerings: PrecompCand[] }> = [];

    for (const sid of subjectIds) {
      const allOffs = state.offeringsBySubject.get(sid) ?? [];
      const manualOrder = config.manualRankings?.[sid] ?? [];
      const valid: PrecompCand[] = [];

      for (const off of allOffs) {
        if (enforceQuota && !hasLiveQuota(state, off.id)) {
          rejectionStats.quota += 1;
          continue;
        }
        const gUpper = (off.group_code ?? '').trim().toUpperCase();
        const gKey = `${sid}:${gUpper}`;
        if (blacklistGroups.has(gKey) || blacklistGroups.has(gUpper)) {
          rejectionStats.blacklistGroup += 1;
          continue;
        }
        // Scope whitelistGroups per-subject when entries use `subjectId:groupCode` format.
        const subjectWhitelist = [...whitelistGroups].filter(
          (w) => w.startsWith(`${sid}:`) || !w.includes(':')
        );
        if (
          subjectWhitelist.length > 0 &&
          !whitelistGroups.has(gKey) &&
          !whitelistGroups.has(gUpper)
        ) {
          rejectionStats.whitelistGroup += 1;
          continue;
        }
        const instIds = off.instructors.map((i) => i.instructor_id);
        if (instIds.some((id) => blacklistInst.has(id))) {
          rejectionStats.blacklistInstructor += 1;
          continue;
        }
        if (whitelistInst.size > 0 && !instIds.some((id) => whitelistInst.has(id))) {
          rejectionStats.whitelistInstructor += 1;
          continue;
        }

        // Precompute per-day exact intervals & coarse 15-min bitmasks
        const rangesByDay: Array<Array<[number, number]>> = [[], [], [], [], [], []];
        let hitsDisabled = false;
        for (const b of off.schedule_blocks) {
          if (b.end_minute <= b.start_minute) continue;
          const dm = b.day_mask;
          for (let d = 0; d < 6; d += 1) {
            if ((dm & (1 << d)) === 0) continue;
            if (
              disabledByDay[d].some(([ds, de]) =>
                blocksOverlap(b.start_minute, b.end_minute, ds, de)
              )
            ) {
              hitsDisabled = true;
              break;
            }
            rangesByDay[d].push([b.start_minute, b.end_minute]);
          }
          if (hitsDisabled) break;
        }
        if (hitsDisabled) {
          rejectionStats.disabledTime += 1;
          continue;
        }

        // Sort & merge overlapping/adjacent intervals within each day for this offering
        const maskLo = new Int32Array(6);
        const maskHi = new Int32Array(6);
        const days: number[] = [];
        let activeDayMask = 0;
        for (let d = 0; d < 6; d += 1) {
          const arr = rangesByDay[d];
          if (arr.length === 0) continue;
          arr.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
          const merged: Array<[number, number]> = [arr[0]];
          for (let i = 1; i < arr.length; i += 1) {
            const prev = merged[merged.length - 1];
            if (arr[i][0] <= prev[1]) {
              if (arr[i][1] > prev[1]) prev[1] = arr[i][1];
            } else {
              merged.push(arr[i]);
            }
          }
          rangesByDay[d] = merged;
          let lo = 0;
          let hi = 0;
          for (const [sm, em] of merged) {
            const [mlo, mhi] = encodeCoarseMask(sm, em);
            lo |= mlo;
            hi |= mhi;
          }
          maskLo[d] = lo;
          maskHi[d] = hi;
          activeDayMask |= 1 << d;
          days.push(d);
        }

        const rawSys = computeOfferingScore(state, off, considerHelpers);
        const sysScore = rawSys ?? 5.0; // neutral prior when unrated

        let manScore = sysScore;
        if (manualOrder.length > 0) {
          const idx = instIds.reduce((best, id) => {
            const p = manualOrder.indexOf(id);
            if (p === -1) return best;
            return best === -1 ? p : Math.min(best, p);
          }, -1);
          if (idx !== -1) {
            // Ranked professors strictly in (5, 10]
            manScore = 10 - (idx / Math.max(1, manualOrder.length)) * 5;
          } else {
            // Unranked professors strictly below ranked ones (< 5)
            manScore = Math.min(4.9, sysScore * 0.49);
          }
        }

        const blended = Math.max(0, Math.min(10, sysScore * sysRatio + manScore * manRatio));
        const combined = Math.pow(blended, POWER_MEAN_P) * (normWeights.get(sid) ?? 1);
        valid.push({
          off,
          score: combined,
          groupNorm: gUpper,
          activeDayMask,
          maskLo,
          maskHi,
          rangesByDay,
          days,
        });
      }

      // Deterministic ordering: score desc, then group_code asc, then offering id asc
      valid.sort((a, b) => {
        const diff = b.score - a.score;
        if (Math.abs(diff) > SCORE_EPS) return diff;
        const gc = a.off.group_code.localeCompare(b.off.group_code, 'es-MX', { numeric: true });
        if (gc !== 0) return gc;
        return a.off.id.localeCompare(b.off.id);
      });
      candidateCounts[sid] = valid.length;
      candidatesBySubject.push({ subjectId: sid, offerings: valid });
    }

    // MRV ordering (smallest candidate list first) — maximizes early pruning
    candidatesBySubject.sort((a, b) => {
      if (a.offerings.length !== b.offerings.length) return a.offerings.length - b.offerings.length;
      return a.subjectId.localeCompare(b.subjectId);
    });

    const numSubjects = candidatesBySubject.length;
    const suffixMaxScore = new Float64Array(numSubjects + 1);
    for (let i = numSubjects - 1; i >= 0; i -= 1) {
      const topScore = candidatesBySubject[i].offerings[0]?.score ?? 0;
      suffixMaxScore[i] = suffixMaxScore[i + 1] + topScore;
    }

    const MAX_STORED_RESULTS = 20_000; // exact top-K via min-heap + branch-and-bound
    const MAX_NODES = 12_000_000;
    const heap: CompactSolution[] = [];
    let nodesVisited = 0;
    const isGroupBased = state.meta.scheduleModel === 'group_based';

    const maxFree = config.maxFreeBlocks;
    const minC = config.minClassesPerDay;
    const maxC = config.maxClassesPerDay;
    const blockMin = state.meta.blockMinutes || 60;

    // Flat mutable DFS state (zero allocations per node)
    const occLo = new Int32Array(6);
    const occHi = new Int32Array(6);
    const dayClassCount = new Int32Array(6);
    const dayOccupied: Array<Array<[number, number]>> = [[], [], [], [], [], []];
    const chosen: NormOffering[] = new Array(numSubjects);

    function hasExactOverlap(d: number, candRanges: Array<[number, number]>): boolean {
      const occ = dayOccupied[d];
      for (let i = 0; i < candRanges.length; i += 1) {
        const cs = candRanges[i][0];
        const ce = candRanges[i][1];
        for (let j = 0; j < occ.length; j += 1) {
          if (cs < occ[j][1] && occ[j][0] < ce) return true;
        }
      }
      return false;
    }

    function dfs(idx: number, accScore: number, forcedGroup: string | null): void {
      if (nodesVisited >= MAX_NODES) return;
      nodesVisited += 1;

      // Exact Branch-and-Bound: if heap is full and even the best possible completion cannot beat heap[0], prune!
      if (
        heap.length >= MAX_STORED_RESULTS &&
        accScore + suffixMaxScore[idx] < heap[0].totalScore - SCORE_EPS
      ) {
        return;
      }

      if (idx === numSubjects) {
        for (let d = 0; d < 6; d += 1) {
          const classCount = dayClassCount[d];
          if (classCount === 0) continue; // exempt empty/disabled days
          if (minC != null && classCount < minC) {
            rejectionStats.dailyLimits += 1;
            return;
          }
          if (maxC != null && classCount > maxC) {
            rejectionStats.dailyLimits += 1;
            return;
          }
          if (maxFree != null) {
            const slots = dayOccupied[d];
            if (slots.length > 1) {
              const sorted = [...slots].sort((a, b) => a[0] - b[0]);
              let prevEnd = sorted[0][1];
              let gapMin = 0;
              for (let i = 1; i < sorted.length; i += 1) {
                const g = sorted[i][0] - prevEnd;
                if (g > 0) gapMin += g;
                if (sorted[i][1] > prevEnd) prevEnd = sorted[i][1];
              }
              if (Math.ceil(gapMin / blockMin) > maxFree) {
                rejectionStats.maxFreeBlocks += 1;
                return;
              }
            }
          }
        }

        const key = chosen.map((o) => o.id).sort().join('|');
        const sol: CompactSolution = { chosen: [...chosen], totalScore: accScore, key };
        if (heap.length < MAX_STORED_RESULTS) {
          heap.push(sol);
          heapSiftUp(heap, heap.length - 1);
        } else if (isBetterSolution(sol, heap[0])) {
          heap[0] = sol;
          heapSiftDown(heap, 0);
        }
        return;
      }

      const bucket = candidatesBySubject[idx].offerings;
      const nextSuffix = suffixMaxScore[idx + 1];

      for (let ci = 0; ci < bucket.length; ci += 1) {
        const cand = bucket[ci];

        // Since bucket is sorted by score desc, once accScore + cand.score + nextSuffix cannot beat heap[0], break early!
        if (
          heap.length >= MAX_STORED_RESULTS &&
          accScore + cand.score + nextSuffix < heap[0].totalScore - SCORE_EPS
        ) {
          break;
        }

        if (isGroupBased && forcedGroup && cand.groupNorm !== forcedGroup) {
          continue;
        }

        // Fast per-day maxClassesPerDay pruning & coarse+exact overlap check
        let conflict = false;
        const days = cand.days;
        for (let k = 0; k < days.length; k += 1) {
          const d = days[k];
          if (maxC != null && dayClassCount[d] + 1 > maxC) {
            rejectionStats.dailyLimits += 1;
            conflict = true;
            break;
          }
          // Fast 15-min coarse bitmask check (skips exact loop >95% of the time)
          if ((occLo[d] & cand.maskLo[d]) !== 0 || (occHi[d] & cand.maskHi[d]) !== 0) {
            if (hasExactOverlap(d, cand.rangesByDay[d])) {
              rejectionStats.overlap += 1;
              conflict = true;
              break;
            }
          }
        }
        if (conflict) continue;

        // Apply candidate (save previous masks to restore cleanly on backtrack)
        const prevLo: number[] = [];
        const prevHi: number[] = [];
        for (let k = 0; k < days.length; k += 1) {
          const d = days[k];
          prevLo.push(occLo[d]);
          prevHi.push(occHi[d]);
          occLo[d] |= cand.maskLo[d];
          occHi[d] |= cand.maskHi[d];
          dayClassCount[d] += 1;
          const ranges = cand.rangesByDay[d];
          for (let r = 0; r < ranges.length; r += 1) {
            dayOccupied[d].push(ranges[r]);
          }
        }
        chosen[idx] = cand.off;

        dfs(
          idx + 1,
          accScore + cand.score,
          isGroupBased ? forcedGroup ?? cand.groupNorm : null
        );

        // Restore cleanly on backtrack
        for (let k = days.length - 1; k >= 0; k -= 1) {
          const d = days[k];
          occLo[d] = prevLo[k];
          occHi[d] = prevHi[k];
          dayClassCount[d] -= 1;
          const ranges = cand.rangesByDay[d];
          dayOccupied[d].length -= ranges.length;
        }

        if (nodesVisited >= MAX_NODES) return;
      }
    }

    if (candidatesBySubject.every((c) => c.offerings.length > 0)) {
      dfs(0, 0, null);
    }

    heap.sort(compareCompactSolutions);

    let relaxationSuggestion: RelaxationSuggestion | null = null;
    if (heap.length === 0) {
      const emptySubj = candidatesBySubject.find((c) => c.offerings.length === 0);
      if (rejectionStats.quota > 0 && enforceQuota && emptySubj) {
        relaxationSuggestion = {
          id: 'relax-quota',
          type: 'allow_closed',
          label: 'Incluir grupos sin cupo',
          description: `${rejectionStats.quota} grupos fueron descartados por cupo agotado.`,
        };
      } else if (rejectionStats.disabledTime > 0 && emptySubj) {
        relaxationSuggestion = {
          id: 'relax-time',
          type: 'unblock_slot',
          label: 'Liberar bloques horarios',
          description: `${rejectionStats.disabledTime} grupos chocaron con tus horarios bloqueados.`,
        };
      } else if (rejectionStats.maxFreeBlocks > 0) {
        relaxationSuggestion = {
          id: 'relax-gaps',
          type: 'unblock_slot',
          label: 'Aumentar huecos permitidos',
          description: `${rejectionStats.maxFreeBlocks} horarios excedieron el máximo de bloques libres.`,
        };
      } else if (rejectionStats.dailyLimits > 0) {
        relaxationSuggestion = {
          id: 'relax-daily',
          type: 'unblock_slot',
          label: 'Ajustar límites diarios de clases',
          description: `${rejectionStats.dailyLimits} combinaciones no cumplieron el mínimo/máximo de materias por día.`,
        };
      } else if (emptySubj) {
        const s = state.subjects.get(emptySubj.subjectId);
        relaxationSuggestion = {
          id: `relax-drop-${emptySubj.subjectId}`,
          type: 'drop_subject',
          label: `Quitar ${s?.name ?? 'materia'}`,
          description: 'Esta materia no tiene grupos disponibles con los filtros actuales.',
          targetId: emptySubj.subjectId,
        };
      } else if (rejectionStats.quota > 0 && enforceQuota) {
        relaxationSuggestion = {
          id: 'relax-quota',
          type: 'allow_closed',
          label: 'Incluir grupos sin cupo',
          description: `${rejectionStats.quota} grupos fueron descartados por cupo agotado.`,
        };
      } else if (rejectionStats.disabledTime > 0) {
        relaxationSuggestion = {
          id: 'relax-time',
          type: 'unblock_slot',
          label: 'Liberar bloques horarios',
          description: `${rejectionStats.disabledTime} grupos chocaron con tus horarios bloqueados.`,
        };
      }
    }

    lastSolverKey = solverKey;
    lastSolverCache = {
      solutions: heap,
      totalGenerated: heap.length,
      candidateCounts,
      relaxationSuggestion,
      rejectionStats,
      considerHelpers,
      schoolSlug: state.meta.slug,
    };

    const safeOffset = Math.max(0, offset);
    const slice = heap.slice(safeOffset, safeOffset + batchSize);
    const materialized = slice.map((sol, i) =>
      materializeSchedule(state, sol, safeOffset + i, considerHelpers)
    );

    return {
      schedules: applySubjectColors(materialized),
      totalGenerated: heap.length,
      hasMore: safeOffset + batchSize < heap.length,
      candidateCounts,
      relaxationSuggestion,
      rejectionStats,
    };
  },

  async solveScheduleAtOption(config: SolverConfig, optionIndex: number): Promise<SolveAtOptionResult> {
    const safeIdx = Math.max(1, Math.floor(optionIndex));
    const batch = await vaultApi.solveScheduleBatch(config, safeIdx - 1, 1);
    return {
      schedule: batch.schedules[0] ?? null,
      totalGenerated: batch.totalGenerated,
      hasMore: safeIdx < batch.totalGenerated,
      relaxationSuggestion: batch.relaxationSuggestion,
    };
  },
};

export type VaultWorkerApi = typeof vaultApi;

Comlink.expose(vaultApi);
