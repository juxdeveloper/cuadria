/* ───────────────────────────────────────────────────────────────────────────
 * Cuadria TypeScript Schema (matches real exported schema_version: 3 JSON)
 * ─────────────────────────────────────────────────────────────────────────── */

export type SchoolSlug = 'fingenieria' | 'fciencias' | 'fsocial' | (string & {});

export interface SchoolCounts {
  careers?: number;
  study_plans?: number;
  subjects?: number;
  instructors?: number;
  offerings?: number;
  rated_instructors?: number;
  mp_profiles?: number;
  ai_insights?: number;
  [key: string]: number | undefined;
}

export interface SchoolPaths {
  hot_quota: string | null;
  warm_official: string;
  warm_private_enc: string;
  cold_ai_enc: string;
  [key: string]: string | null;
}

export interface SchoolSizesBytes {
  warm_official?: number;
  warm_private_enc?: number;
  cold_ai_enc?: number;
  hot_quota?: number;
  [key: string]: number | undefined;
}

export interface SchoolEntry {
  slug: SchoolSlug;
  name: string;
  campus: string;
  schedule_model: string;
  portal_status: string;
  quota_realtime_supported: boolean;
  current_term: string;
  counts: SchoolCounts;
  paths: SchoolPaths;
  sizes_bytes: SchoolSizesBytes;
}

export interface SchoolsManifest {
  schema_version: number;
  generated_at?: string;
  exported_at?: string;
  encryption?: {
    alg: string;
    kid: string;
    encrypted_tiers: string[];
    public_tiers: string[];
  };
  npmle_meta?: NpmleMeta;
  schools: SchoolEntry[];
}

export interface EncryptedEnvelope {
  v: number;
  alg: string;
  kid: string;
  iv: string;
  ct: string;
}

/* ── Official Catalog Data ──────────────────────────────────────────────── */

export interface Career {
  id: string;
  name: string;
  code?: string;
  [key: string]: unknown;
}

export interface StudyPlan {
  id: string;
  career_id?: string;
  name: string;
  code?: string;
  [key: string]: unknown;
}

export interface Subject {
  id: string | number;
  subject_code: string;
  name: string;
  is_lab: boolean;
  linked_theory_subject_id: string | number | null;
}

export interface Instructor {
  id: string | number;
  full_name: string;
  title_prefix: string | null;
}

export interface OfferingInstructor {
  instructor_id: string | number;
  role: string;
  raw_role_label: string | null;
}

export interface ScheduleBlock {
  instructor_id: string | number | null;
  day_mask: number;
  start_minute: number;
  end_minute: number;
  classroom: string | null;
  block_type: string | null;
}

export interface Offering {
  id: string | number;
  subject_id: string | number;
  group_code: string;
  section_code: string | null;
  offering_type: string;
  modality: string | null;
  shift: string | null;
  semester_number: number | null;
  is_first_semester_only: boolean;
  instructors: OfferingInstructor[];
  plans: unknown[];
  schedule_blocks: ScheduleBlock[];
  static_quota?: {
    total_seats: number | null;
    enrolled_seats: number | null;
    seats_left: number | null;
  } | null;
}

export interface OfficialData {
  schema_version?: number;
  school_slug?: string;
  term?: string;
  careers: Career[];
  study_plans: StudyPlan[];
  subjects: Subject[];
  instructors: Instructor[];
  offerings: Offering[];
}

/* ── Private Scoring, MisProfesores & SEP Cédulas ───────────────────────── */

export interface NpmleMeta {
  [key: string]: unknown;
}

export interface InstructorScoring {
  real_score: number | null;
  rating_count: number;
  rating_mean: number | null;
  is_rated: boolean;
}

export interface MisProfesoresRecord {
  source_mp_ids: string[];
  source_slugs: string[];
  source_urls: string[];
  global_score: number | null;
  recommendation_percentage: number | null;
  difficulty_level: number | null;
  tags: Record<string, number>;
  total_ratings: number;
  reviews_count: number;
  merged_at: string | null;
}

export interface CedulaRecord {
  cedula_number: string;
  institution: string | null;
  raw_profession: string | null;
  degree_level: string | null;
  profession: string | null;
  is_undergraduate: boolean;
  year_issued: number | null;
  tipo: string | null;
  is_primary: boolean;
  is_ambiguous: boolean;
}

export interface PrivateData {
  schema_version?: number;
  npmle_meta: NpmleMeta | null;
  scoring_by_instructor_id: Record<string, InstructorScoring>;
  mp_by_instructor_id: Record<string, MisProfesoresRecord>;
  cedulas_by_instructor_id: Record<string, CedulaRecord[]>;
}

/* ── AI Summaries ───────────────────────────────────────────────────────── */

export interface InstructorAIRecord {
  model_name: string;
  prompt_version: string;
  source_reviews_count: number;
  advantages: string[];
  disadvantages: string[];
  explanation_clarity_score: number | null;
  explanation_clarity_reason: string | null;
  evaluation_fairness_score: number | null;
  evaluation_fairness_reason: string | null;
  student_support_score: number | null;
  student_support_reason: string | null;
  kindness_env_score: number | null;
  kindness_env_reason: string | null;
  exams_score: number | null;
  exams_reason: string | null;
  homework_projects_score: number | null;
  homework_projects_reason: string | null;
  classwork_score: number | null;
  classwork_reason: string | null;
  mandatory_attendance_score: number | null;
  mandatory_attendance_reason: string | null;
  expected_evaluation?: string | null;
  professor_score: number | null;
  difficulty_score: number | null;
  global_score: number | null;
  generated_at: string | null;
}

export interface AIData {
  schema_version?: number;
  ai_by_instructor_id: Record<string, InstructorAIRecord>;
}

/* ── Live Quota Data ────────────────────────────────────────────────────── */

export interface QuotaRecord {
  total_seats: number | null;
  enrolled_seats: number | null;
  seats_left: number | null;
  quota_is_live: boolean;
  quota_updated_at: string | null;
}

export interface QuotaData {
  schema_version?: number;
  quota_by_offering_id: Record<string, QuotaRecord>;
}

/* ── Frontend Domain Types ──────────────────────────────────────────────── */

export interface FacultyGridMeta {
  slug: SchoolSlug;
  shortName: string;
  name: string;
  campus: string;
  subjectCount: number;
  instructorCount: number;
  offeringCount: number;
  quotaRealtimeSupported: boolean;
  currentTerm: string;
  isAvailable: boolean;
}

export type ProfessorSortKey =
  | 'real_score'
  | 'global_score'
  | 'difficulty_score'
  | 'professor_score'
  | 'rating_count'
  | 'name';

export interface ProfessorFilters {
  query: string;
  subjectId: string | null;
  minRealScore: number | null;
  minGlobalScore: number | null;
  minAccessibilityScore: number | null;
  onlyRated: boolean;
  onlyWithCedula: boolean;
  onlyWithQuota: boolean;
  sortBy: ProfessorSortKey;
  sortDir: 'asc' | 'desc';
}

export interface GeneratorConfig {
  schoolSlug: SchoolSlug;
  subjectIds: string[];
  subjectPriorityTiers: string[][];
  includeLabs: boolean;
  onlyWithQuota: boolean;
  allowedShifts: string[];
  allowedModalities: string[];
  blockedSlots: { dayMask: number; startMinute: number; endMinute: number }[];
  preferredMinScore: number | null;
  maxResults: number;
}

export interface ScheduleBlockView {
  offeringId: string;
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  groupCode: string;
  sectionCode: string | null;
  instructorId: string | null;
  instructorName: string;
  classroom: string | null;
  blockType: string | null;
  day: number; // 0 = Mon .. 5 = Sat
  startMinute: number;
  endMinute: number;
  colorIndex: number;
  realScore: number | null;
  seatsLeft: number | null;
  totalSeats: number | null;
  quotaIsLive: boolean;
}

export interface ScheduleResult {
  id: string;
  offeringIds: string[];
  blocks: ScheduleBlockView[];
  totalScore: number;
  avgRealScore: number | null;
  gapMinutes: number;
  daysUsed: number;
  hasConflict: boolean;
}

export interface RelaxationSuggestion {
  id: string;
  type: 'allow_closed' | 'drop_subject' | 'expand_shift' | 'lower_score' | 'unblock_slot';
  label: string;
  description: string;
  targetId?: string;
}

export interface SavedList {
  id: string;
  name: string;
  schoolSlug: SchoolSlug;
  offeringIds: string[];
  createdAt: number;
  updatedAt: number;
}

export interface SavedPreset {
  id: string;
  name: string;
  schoolSlug: SchoolSlug;
  config: GeneratorConfig;
  createdAt: number;
  updatedAt: number;
}

export interface HistoryEntry {
  id: string;
  schoolSlug: SchoolSlug;
  type: 'schedule' | 'professor' | 'preset';
  refId: string;
  label: string;
  timestamp: number;
}

export interface CompactUserDoc {
  v: number;
  activeSchoolSlug: SchoolSlug | null;
  activeCareerId: string | null;
  activeSemester: number | null;
  firstOpenCompleted: boolean;
  savedLists: SavedList[];
  savedPresets: SavedPreset[];
  pinnedOfferingIds: string[];
  favoriteInstructorIds: string[];
  history: HistoryEntry[];
  updatedAt: number;
}

export interface CuadrixContext {
  route: string;
  schoolSlug: SchoolSlug | null;
  subjectId?: string | null;
  instructorId?: string | null;
  offeringIds?: string[];
  screenSnapshot?: Record<string, unknown>;
}

export interface CuadriaReview {
  id: string;
  instructorId: string;
  schoolSlug: SchoolSlug;
  subjectCode: string | null;
  overallScore: number;
  accessibilityScore: number;
  clarityScore: number | null;
  fairnessScore: number | null;
  comment: string;
  term: string | null;
  createdAt: number;
}

/* ── Sync, Profile Widgets, Generator Phases, Saved Folders & Cuadrix ───── */

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'offline';

export type ProfileWidgetId =
  | 'summary'
  | 'top10'
  | 'evaluation'
  | 'attendance'
  | 'cedula'
  | 'ai_quality'
  | 'ai_difficulty'
  | 'reviews';

export const DEFAULT_PROFILE_WIDGET_ORDER: ProfileWidgetId[] = [
  'summary',
  'top10',
  'evaluation',
  'attendance',
  'ai_quality',
  'ai_difficulty',
  'cedula',
];

export type GeneratorPhase =
  | 'facultad'
  | 'academico'
  | 'materias'
  | 'opciones'
  | 'resultados';

export interface ScheduleFolderList {
  id: string;
  name: string;
  createdAt: number;
}

export interface SavedScheduleEntry {
  id: string;
  listId: string;
  name: string;
  schoolSlug: SchoolSlug;
  /** 1-based schedule option index at the time it was saved */
  optionIndex: number;
  offeringIds: string[];
  configSnapshot: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface HistorySettingsEntry {
  id: string;
  schoolSlug: SchoolSlug;
  label: string;
  configSnapshot: Record<string, unknown>;
  createdAt: number;
}

export interface CuadrixMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  streaming?: boolean;
  queryId?: string;
  feedback?: 1 | -1 | null;
  action?: 'reauth';
}

export interface CuadrixContextLog {
  schoolSlug?: string;
  activeOption?: { n: number; offeringIds: string[]; score?: number; updatedAt: number };
  recentOptions?: Array<{ n: number; offeringIds: string[]; score?: number }>;
  recentProfessors?: Array<{ id: string; name?: string; updatedAt: number }>;
  lastRoute?: string;
}

export interface CuadrixChatSession {
  id: string;
  title: string;
  messages: CuadrixMessage[];
  contextLog?: CuadrixContextLog;
  createdAt: number;
  updatedAt: number;
}
