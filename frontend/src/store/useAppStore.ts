import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type {
  ExtendedCatalogFilters,
  ExtendedCatalogSortKey,
  ExtendedFacultyGridMeta,
} from '@/lib/vaultClient';
import {
  DEFAULT_PROFILE_WIDGET_ORDER,
  type CuadrixChatSession,
  type CuadrixContext,
  type CuadrixMessage,
  type HistoryEntry,
  type HistorySettingsEntry,
  type ProfileWidgetId,
  type SavedList,
  type SavedPreset,
  type SavedScheduleEntry,
  type ScheduleFolderList,
  type SchoolEntry,
  type SchoolSlug,
  type SyncStatus,
} from '@/types/schema';

export type StoredPreset = SavedPreset & {
  configSnapshot?: Record<string, unknown>;
};

export interface PendingScheduleTarget {
  schoolSlug: SchoolSlug;
  optionIndex: number;
  source: 'share' | 'saved';
}

export interface GeneratorSettings {
  whitelistInstructorIds: string[];
  blacklistInstructorIds: string[];
  whitelistGroupCodes: string[];
  blacklistGroupCodes: string[];
  /** 6 entries (Mon=0 .. Sat=5), each an array of disabled [startMin, endMin] ranges */
  disabledRangesByDay: Array<Array<[number, number]>>;
  maxFreeBlocks: number | null;
  minClassesPerDay: number | null;
  maxClassesPerDay: number | null;
  considerHelpers: boolean;
  /** 0..10 (step 2.5 for 5-step Cuadrix slider: 0=manual, 10=100% Cuadrix) */
  systemWeight: number;
  manualRankings: Record<string, string[]>;
  onlyWithQuota: boolean;
}

export const DEFAULT_FOLDER_ID = 'favoritos';

const DEFAULT_SCHEDULE_FOLDERS: ScheduleFolderList[] = [
  { id: DEFAULT_FOLDER_ID, name: 'Favoritos', createdAt: 0 },
];

const DEFAULT_GENERATOR_SETTINGS: GeneratorSettings = {
  whitelistInstructorIds: [],
  blacklistInstructorIds: [],
  whitelistGroupCodes: [],
  blacklistGroupCodes: [],
  disabledRangesByDay: [[], [], [], [], [], []],
  maxFreeBlocks: null,
  minClassesPerDay: null,
  maxClassesPerDay: null,
  considerHelpers: false,
  systemWeight: 10,
  manualRankings: {},
  onlyWithQuota: true,
};

const DEFAULT_CATALOG_FILTERS: ExtendedCatalogFilters = {
  query: '',
  careerId: null,
  planId: null,
  minRealScore: null,
  minMpScore: null,
  minGlobalAiScore: null,
  minQualityAiScore: null,
  minDifficultyAiScore: null,
  minAttendanceAiScore: null,
  minAiGlobalScore: null,
  maxDifficulty: null,
  maxAttendance: null,
  onlyRated: false,
  onlyWithCedula: false,
  onlyWithQuota: false,
  excludeHelpers: false,
};

let syncPulseTimer1: ReturnType<typeof setTimeout> | null = null;
let syncPulseTimer2: ReturnType<typeof setTimeout> | null = null;

function clearSyncPulseTimers(): void {
  if (syncPulseTimer1) {
    clearTimeout(syncPulseTimer1);
    syncPulseTimer1 = null;
  }
  if (syncPulseTimer2) {
    clearTimeout(syncPulseTimer2);
    syncPulseTimer2 = null;
  }
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function nextColorIndex(colors: Record<string, number>): number {
  const used = new Set(Object.values(colors));
  for (let i = 0; i < 10; i += 1) {
    if (!used.has(i)) return i;
  }
  return Object.keys(colors).length % 10;
}

function ensureDefaultFolder(folders: ScheduleFolderList[]): ScheduleFolderList[] {
  if (folders.some((f) => f.id === DEFAULT_FOLDER_ID)) return folders;
  return [{ id: DEFAULT_FOLDER_ID, name: 'Favoritos', createdAt: 0 }, ...folders];
}

function sameOfferingIds(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].map(String).sort();
  const sb = [...b].map(String).sort();
  return sa.every((val, i) => val === sb[i]);
}

function cloneGenerator(g: GeneratorSettings): GeneratorSettings {
  return {
    whitelistInstructorIds: [...g.whitelistInstructorIds],
    blacklistInstructorIds: [...g.blacklistInstructorIds],
    whitelistGroupCodes: [...g.whitelistGroupCodes],
    blacklistGroupCodes: [...g.blacklistGroupCodes],
    disabledRangesByDay: g.disabledRangesByDay.map((day) => day.map(([s, e]) => [s, e] as [number, number])),
    maxFreeBlocks: g.maxFreeBlocks,
    minClassesPerDay: g.minClassesPerDay,
    maxClassesPerDay: g.maxClassesPerDay,
    considerHelpers: g.considerHelpers,
    systemWeight: g.systemWeight,
    manualRankings: Object.fromEntries(
      Object.entries(g.manualRankings).map(([k, v]) => [k, [...v]])
    ),
    onlyWithQuota: g.onlyWithQuota,
  };
}

function sanitizeDisabledRanges(raw: unknown): Array<Array<[number, number]>> {
  const out: Array<Array<[number, number]>> = [[], [], [], [], [], []];
  if (!Array.isArray(raw)) return out;
  for (let d = 0; d < 6; d += 1) {
    const dayArr = raw[d];
    if (!Array.isArray(dayArr)) continue;
    for (const pair of dayArr) {
      if (
        Array.isArray(pair) &&
        pair.length >= 2 &&
        typeof pair[0] === 'number' &&
        typeof pair[1] === 'number' &&
        Number.isFinite(pair[0]) &&
        Number.isFinite(pair[1])
      ) {
        out[d].push([pair[0], pair[1]]);
      }
    }
  }
  return out;
}

function sanitizeStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is string => typeof v === 'string' || typeof v === 'number').map(String);
}

export interface AppState {
  // Auth / unlock / school loading
  isUnlocked: boolean;
  userEmail: string | null;
  userName: string | null;
  userPhoto: string | null;
  activeSchoolSlug: SchoolSlug | null;
  schoolMeta: ExtendedFacultyGridMeta | null;
  schools: SchoolEntry[];
  isLoadingSchool: boolean;
  loadError: string | null;
  lastQuotaPoll: number | null;

  // Sync status & footer visibility
  syncStatus: SyncStatus;
  mainFooterVisible: boolean;

  // Academic details (Phase 2)
  activeCareerId: string | null;
  activePlanId: string | null;
  activeSemester: number | null;

  // First-open modal
  firstOpenSeen: boolean;

  // Selected subjects & priority tiers
  selectedSubjectIds: string[];
  subjectTiers: string[][];
  subjectColors: Record<string, number>;

  // Generator config
  generator: GeneratorSettings;

  // Synced catalog filters & sort
  catalogFilters: ExtendedCatalogFilters;
  catalogSortBy: ExtendedCatalogSortKey;
  catalogSortDir: 'asc' | 'desc';

  // Colecciones: Saved folders, saved schedules, presets, history
  scheduleFolders: ScheduleFolderList[];
  savedSchedules: SavedScheduleEntry[];
  savedLists: SavedList[];
  lastUsedListId: string | null;
  savedPresets: StoredPreset[];
  historySettings: HistorySettingsEntry[];
  history: HistoryEntry[];

  // Global reorderable Professor Profile widget order
  profileWidgetOrder: ProfileWidgetId[];

  // Share / open target
  pendingScheduleTarget: PendingScheduleTarget | null;

  // Remember last viewed option when returning to Ajustes and regenerating unchanged settings
  lastResultConfigKey: string | null;
  lastResultOptionIndex: number;

  // Compare trays
  compareScheduleIds: string[];
  compareProfessorIds: string[];

  // Cuadrix assistant & multi-chat state
  cuadrixContext: CuadrixContext | null;
  cuadrixOpen: boolean;
  cuadrixChats: CuadrixChatSession[];
  deletedCuadrixChatIds: Record<string, number>;
  activeCuadrixChatId: string | null;

  // Auth / school actions
  setAuthUser: (user: { email: string; name?: string | null; photo?: string | null } | null) => void;
  setUnlocked: (unlocked: boolean) => void;
  setSchools: (schools: SchoolEntry[]) => void;
  setActiveSchoolSlug: (slug: SchoolSlug | null) => void;
  setSchoolMeta: (meta: ExtendedFacultyGridMeta | null) => void;
  setLoadingSchool: (loading: boolean, error?: string | null) => void;
  setLastQuotaPoll: (ts: number | null) => void;
  markFirstOpenSeen: () => void;

  // Sync & footer actions
  setSyncStatus: (status: SyncStatus) => void;
  triggerSyncPulse: () => void;
  setMainFooterVisible: (visible: boolean) => void;

  // Academic details actions
  setAcademicDetails: (patch: {
    careerId?: string | null;
    planId?: string | null;
    semester?: number | null;
  }) => void;

  // Subject & tier actions
  addSubject: (subjectId: string, linkedLabIds?: string[]) => void;
  removeSubject: (subjectId: string) => void;
  clearSubjects: () => void;
  setSubjectTiers: (tiers: string[][]) => void;
  moveSubjectToTier: (subjectId: string, tierIndex: number) => void;
  setSubjectColor: (subjectId: string, colorIndex: number) => void;

  // Generator actions
  updateGenerator: (patch: Partial<GeneratorSettings>) => void;
  resetGenerator: () => void;
  setCuadrixWeightStep: (step: 0 | 1 | 2 | 3 | 4) => void;
  toggleForceInstructor: (instructorId: string) => void;
  toggleBlockInstructor: (instructorId: string) => void;
  toggleForceGroup: (groupCode: string) => void;
  toggleBlockGroup: (groupCode: string) => void;
  setManualRanking: (subjectId: string, instructorIds: string[]) => void;
  getConfigSnapshot: () => Record<string, unknown>;
  applyConfigSnapshot: (snapshot: Record<string, unknown>) => void;

  // Catalog actions
  setCatalogFilters: (patch: Partial<ExtendedCatalogFilters>) => void;
  resetCatalogFilters: () => void;
  setCatalogSort: (sortBy: ExtendedCatalogSortKey, sortDir?: 'asc' | 'desc') => void;

  // Colecciones: Folder & Saved schedule actions
  createScheduleFolder: (name: string) => ScheduleFolderList;
  renameScheduleFolder: (id: string, name: string) => void;
  deleteScheduleFolder: (id: string) => void;
  saveScheduleEntry: (entry: {
    listId?: string | null;
    name: string;
    schoolSlug: SchoolSlug;
    optionIndex: number;
    offeringIds: string[];
    configSnapshot: Record<string, unknown>;
  }) => SavedScheduleEntry;
  removeScheduleEntry: (id: string) => void;
  isScheduleSaved: (
    schoolSlug: SchoolSlug,
    optionIndex: number,
    offeringIds: string[]
  ) => SavedScheduleEntry | undefined;

  // Legacy saved lists actions (backward compat)
  saveList: (name: string, offeringIds: string[], schoolSlug?: SchoolSlug) => SavedList;
  deleteList: (id: string) => void;
  setLastUsedListId: (id: string | null) => void;

  // Presets actions
  savePreset: (name: string, schoolSlug?: SchoolSlug) => StoredPreset;
  renamePreset: (id: string, name: string) => void;
  loadPreset: (id: string) => void;
  duplicatePreset: (id: string) => StoredPreset | null;
  deletePreset: (id: string) => void;

  // History actions
  recordHistorySettings: (label?: string) => HistorySettingsEntry | null;
  removeHistoryEntry: (id: string) => void;
  removeHistoryEntriesByIds: (ids: string[]) => void;
  clearHistorySettings: () => void;
  addHistoryEntry: (entry: Omit<HistoryEntry, 'id' | 'timestamp'>) => void;
  clearHistory: () => void;

  // Profile widget order actions
  setProfileWidgetOrder: (order: ProfileWidgetId[]) => void;
  resetProfileWidgetOrder: () => void;

  // Share / open target actions
  setPendingScheduleTarget: (target: PendingScheduleTarget | null) => void;
  setLastResultPosition: (configKey: string | null, optionIndex: number) => void;

  // Compare tray actions
  toggleCompareSchedule: (scheduleId: string) => void;
  clearCompareSchedules: () => void;
  toggleCompareProfessor: (instructorId: string) => void;
  clearCompareProfessors: () => void;

  // Cloud profile sync hydration
  hydrateFromProfile: (snapshot: Partial<AppState>) => void;

  // Cuadrix actions
  setCuadrixContext: (ctx: CuadrixContext | null) => void;
  setCuadrixOpen: (open: boolean) => void;
  createCuadrixChat: (initialTitle?: string) => CuadrixChatSession;
  selectCuadrixChat: (id: string | null) => void;
  renameCuadrixChat: (id: string, title: string) => void;
  deleteCuadrixChat: (id: string) => void;
  appendCuadrixMessage: (
    chatId: string,
    msg: Omit<CuadrixMessage, 'id' | 'createdAt'> & { id?: string; createdAt?: number }
  ) => CuadrixMessage;
  updateCuadrixMessage: (
    chatId: string,
    msgId: string,
    patch: Partial<Omit<CuadrixMessage, 'id'>>
  ) => void;
  updateCuadrixContextLog: (chatId: string, log: CuadrixChatSession['contextLog']) => void;
}

export const useAppStore = create<AppState>()(
  persist(
    (set, get) => ({
      isUnlocked: false,
      userEmail: null,
      userName: null,
      userPhoto: null,
      activeSchoolSlug: null,
      schoolMeta: null,
      schools: [],
      isLoadingSchool: false,
      loadError: null,
      lastQuotaPoll: null,

      syncStatus: 'idle',
      mainFooterVisible: false,

      activeCareerId: null,
      activePlanId: null,
      activeSemester: null,

      firstOpenSeen: false,

      selectedSubjectIds: [],
      subjectTiers: [],
      subjectColors: {},

      generator: cloneGenerator(DEFAULT_GENERATOR_SETTINGS),

      catalogFilters: { ...DEFAULT_CATALOG_FILTERS },
      catalogSortBy: 'real_score',
      catalogSortDir: 'desc',

      scheduleFolders: [...DEFAULT_SCHEDULE_FOLDERS],
      savedSchedules: [],
      savedLists: [],
      lastUsedListId: DEFAULT_FOLDER_ID,
      savedPresets: [],
      historySettings: [],
      history: [],

      profileWidgetOrder: [...DEFAULT_PROFILE_WIDGET_ORDER],

      pendingScheduleTarget: null,

      lastResultConfigKey: null,
      lastResultOptionIndex: 1,

      compareScheduleIds: [],
      compareProfessorIds: [],

      cuadrixContext: null,
      cuadrixOpen: false,
      cuadrixChats: [],
      deletedCuadrixChatIds: {},
      activeCuadrixChatId: null,

      setAuthUser: (user) =>
        set({
          userEmail: user?.email ?? null,
          userName: user?.name ?? null,
          userPhoto: user?.photo ?? null,
        }),
      setUnlocked: (unlocked) => set({ isUnlocked: unlocked }),
      setSchools: (schools) => set({ schools }),
      setActiveSchoolSlug: (slug) => set({ activeSchoolSlug: slug }),
      setSchoolMeta: (meta) => set({ schoolMeta: meta }),
      setLoadingSchool: (loading, error = null) =>
        set({ isLoadingSchool: loading, loadError: error }),
      setLastQuotaPoll: (ts) => set({ lastQuotaPoll: ts }),
      markFirstOpenSeen: () => set({ firstOpenSeen: true }),

      setSyncStatus: (status) => {
        clearSyncPulseTimers();
        set({ syncStatus: status });
      },

      triggerSyncPulse: () => {
        clearSyncPulseTimers();
        const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
        if (isOffline) {
          set({ syncStatus: 'offline' });
          return;
        }
        set({ syncStatus: 'syncing' });
        syncPulseTimer1 = setTimeout(() => {
          const stillOffline = typeof navigator !== 'undefined' && !navigator.onLine;
          if (stillOffline) {
            set({ syncStatus: 'offline' });
            return;
          }
          set({ syncStatus: 'synced' });
          syncPulseTimer2 = setTimeout(() => {
            set((state) => (state.syncStatus === 'synced' ? { syncStatus: 'idle' } : state));
            syncPulseTimer2 = null;
          }, 5000);
          syncPulseTimer1 = null;
        }, 600);
      },

      setMainFooterVisible: (visible) => set({ mainFooterVisible: visible }),

      setAcademicDetails: (patch) =>
        set((state) => ({
          activeCareerId:
            patch.careerId !== undefined ? patch.careerId : state.activeCareerId,
          activePlanId: patch.planId !== undefined ? patch.planId : state.activePlanId,
          activeSemester:
            patch.semester !== undefined ? patch.semester : state.activeSemester,
        })),

      addSubject: (subjectId, linkedLabIds = []) =>
        set((state) => {
          const toAdd = [subjectId, ...linkedLabIds].map(String);
          const nextSelected = [...state.selectedSubjectIds];
          const nextColors = { ...state.subjectColors };
          const nextTiers = state.subjectTiers.map((t) => [...t]);

          for (const id of toAdd) {
            if (!nextSelected.includes(id)) {
              nextSelected.push(id);
              if (nextColors[id] === undefined) {
                nextColors[id] = nextColorIndex(nextColors);
              }
              if (nextTiers.length === 0) nextTiers.push([]);
              nextTiers[nextTiers.length - 1].push(id);
            }
          }

          return {
            selectedSubjectIds: nextSelected,
            subjectColors: nextColors,
            subjectTiers: nextTiers,
          };
        }),

      removeSubject: (subjectId) =>
        set((state) => {
          const id = String(subjectId);
          const nextSelected = state.selectedSubjectIds.filter((s) => s !== id);
          const nextTiers = state.subjectTiers
            .map((t) => t.filter((s) => s !== id))
            .filter((t) => t.length > 0);
          const nextColors = { ...state.subjectColors };
          delete nextColors[id];
          return {
            selectedSubjectIds: nextSelected,
            subjectTiers: nextTiers,
            subjectColors: nextColors,
          };
        }),

      clearSubjects: () =>
        set({ selectedSubjectIds: [], subjectTiers: [], subjectColors: {} }),

      setSubjectTiers: (tiers) =>
        set({ subjectTiers: tiers.filter((t) => t.length > 0) }),

      moveSubjectToTier: (subjectId, tierIndex) =>
        set((state) => {
          const id = String(subjectId);
          const nextTiers = state.subjectTiers.map((t) => t.filter((s) => s !== id));
          const clamped = Math.max(0, Math.min(tierIndex, nextTiers.length));
          while (nextTiers.length <= clamped) nextTiers.push([]);
          nextTiers[clamped].push(id);
          return { subjectTiers: nextTiers.filter((t) => t.length > 0) };
        }),

      setSubjectColor: (subjectId, colorIndex) =>
        set((state) => ({
          subjectColors: { ...state.subjectColors, [String(subjectId)]: colorIndex % 10 },
        })),

      updateGenerator: (patch) =>
        set((state) => ({ generator: { ...state.generator, ...patch } })),

      resetGenerator: () => set({ generator: cloneGenerator(DEFAULT_GENERATOR_SETTINGS) }),

      setCuadrixWeightStep: (step) =>
        set((state) => ({
          generator: {
            ...state.generator,
            systemWeight: Math.max(0, Math.min(4, Math.round(step))) * 2.5,
          },
        })),

      toggleForceInstructor: (instructorId) =>
        set((state) => {
          const id = String(instructorId);
          const isForced = state.generator.whitelistInstructorIds.includes(id);
          return {
            generator: {
              ...state.generator,
              whitelistInstructorIds: isForced
                ? state.generator.whitelistInstructorIds.filter((x) => x !== id)
                : [...state.generator.whitelistInstructorIds, id],
              blacklistInstructorIds: state.generator.blacklistInstructorIds.filter(
                (x) => x !== id
              ),
            },
          };
        }),

      toggleBlockInstructor: (instructorId) =>
        set((state) => {
          const id = String(instructorId);
          const isBlocked = state.generator.blacklistInstructorIds.includes(id);
          return {
            generator: {
              ...state.generator,
              blacklistInstructorIds: isBlocked
                ? state.generator.blacklistInstructorIds.filter((x) => x !== id)
                : [...state.generator.blacklistInstructorIds, id],
              whitelistInstructorIds: state.generator.whitelistInstructorIds.filter(
                (x) => x !== id
              ),
            },
          };
        }),

      toggleForceGroup: (groupCode) =>
        set((state) => {
          const g = groupCode.trim().toUpperCase();
          const exists = state.generator.whitelistGroupCodes.includes(g);
          return {
            generator: {
              ...state.generator,
              whitelistGroupCodes: exists
                ? state.generator.whitelistGroupCodes.filter((x) => x !== g)
                : [...state.generator.whitelistGroupCodes, g],
              blacklistGroupCodes: state.generator.blacklistGroupCodes.filter((x) => x !== g),
            },
          };
        }),

      toggleBlockGroup: (groupCode) =>
        set((state) => {
          const g = groupCode.trim().toUpperCase();
          const exists = state.generator.blacklistGroupCodes.includes(g);
          return {
            generator: {
              ...state.generator,
              blacklistGroupCodes: exists
                ? state.generator.blacklistGroupCodes.filter((x) => x !== g)
                : [...state.generator.blacklistGroupCodes, g],
              whitelistGroupCodes: state.generator.whitelistGroupCodes.filter((x) => x !== g),
            },
          };
        }),

      setManualRanking: (subjectId, instructorIds) =>
        set((state) => ({
          generator: {
            ...state.generator,
            manualRankings: {
              ...state.generator.manualRankings,
              [String(subjectId)]: instructorIds.map(String),
            },
          },
        })),

      getConfigSnapshot: () => {
        const s = get();
        return {
          activeSchoolSlug: s.activeSchoolSlug,
          activeCareerId: s.activeCareerId,
          activePlanId: s.activePlanId,
          activeSemester: s.activeSemester,
          selectedSubjectIds: [...s.selectedSubjectIds],
          subjectTiers: s.subjectTiers.map((t) => [...t]),
          subjectColors: { ...s.subjectColors },
          generator: cloneGenerator(s.generator),
          catalogFilters: { ...s.catalogFilters },
          catalogSortBy: s.catalogSortBy,
          catalogSortDir: s.catalogSortDir,
        };
      },

      applyConfigSnapshot: (snapshot) => {
        if (!snapshot || typeof snapshot !== 'object') return;
        const snap = snapshot as Record<string, unknown>;
        set((state) => {
          const nextSchoolSlug =
            typeof snap.activeSchoolSlug === 'string' && snap.activeSchoolSlug.trim() !== ''
              ? (snap.activeSchoolSlug as SchoolSlug)
              : typeof snap.schoolSlug === 'string' && snap.schoolSlug.trim() !== ''
              ? (snap.schoolSlug as SchoolSlug)
              : state.activeSchoolSlug;

          const nextCareerId =
            snap.activeCareerId !== undefined
              ? snap.activeCareerId === null
                ? null
                : String(snap.activeCareerId)
              : state.activeCareerId;
          const nextPlanId =
            snap.activePlanId !== undefined
              ? snap.activePlanId === null
                ? null
                : String(snap.activePlanId)
              : state.activePlanId;
          const nextSemester =
            snap.activeSemester !== undefined
              ? typeof snap.activeSemester === 'number' && Number.isFinite(snap.activeSemester)
                ? snap.activeSemester
                : null
              : state.activeSemester;

          const nextSubjectIds = Array.isArray(snap.selectedSubjectIds)
            ? sanitizeStringArray(snap.selectedSubjectIds)
            : Array.isArray(snap.subjectIds)
            ? sanitizeStringArray(snap.subjectIds)
            : state.selectedSubjectIds;

          const nextTiers = Array.isArray(snap.subjectTiers)
            ? snap.subjectTiers
                .map((t) => sanitizeStringArray(t))
                .filter((t) => t.length > 0)
            : Array.isArray(snap.subjectPriorityTiers)
            ? snap.subjectPriorityTiers
                .map((t) => sanitizeStringArray(t))
                .filter((t) => t.length > 0)
            : state.subjectTiers;

          const nextColors: Record<string, number> =
            snap.subjectColors && typeof snap.subjectColors === 'object'
              ? Object.fromEntries(
                  Object.entries(snap.subjectColors as Record<string, unknown>)
                    .filter(([, v]) => typeof v === 'number' && Number.isFinite(v))
                    .map(([k, v]) => [String(k), (v as number) % 10])
                )
              : { ...state.subjectColors };

          const rawGen =
            snap.generator && typeof snap.generator === 'object'
              ? (snap.generator as Record<string, unknown>)
              : null;
          const nextGenerator: GeneratorSettings = rawGen
            ? {
                whitelistInstructorIds:
                  rawGen.whitelistInstructorIds !== undefined
                    ? sanitizeStringArray(rawGen.whitelistInstructorIds)
                    : [...state.generator.whitelistInstructorIds],
                blacklistInstructorIds:
                  rawGen.blacklistInstructorIds !== undefined
                    ? sanitizeStringArray(rawGen.blacklistInstructorIds)
                    : [...state.generator.blacklistInstructorIds],
                whitelistGroupCodes:
                  rawGen.whitelistGroupCodes !== undefined
                    ? sanitizeStringArray(rawGen.whitelistGroupCodes)
                    : [...state.generator.whitelistGroupCodes],
                blacklistGroupCodes:
                  rawGen.blacklistGroupCodes !== undefined
                    ? sanitizeStringArray(rawGen.blacklistGroupCodes)
                    : [...state.generator.blacklistGroupCodes],
                disabledRangesByDay:
                  rawGen.disabledRangesByDay !== undefined
                    ? sanitizeDisabledRanges(rawGen.disabledRangesByDay)
                    : state.generator.disabledRangesByDay.map((d) => [...d]),
                maxFreeBlocks:
                  rawGen.maxFreeBlocks !== undefined
                    ? typeof rawGen.maxFreeBlocks === 'number'
                      ? rawGen.maxFreeBlocks
                      : null
                    : state.generator.maxFreeBlocks,
                minClassesPerDay:
                  rawGen.minClassesPerDay !== undefined
                    ? typeof rawGen.minClassesPerDay === 'number'
                      ? rawGen.minClassesPerDay
                      : null
                    : state.generator.minClassesPerDay,
                maxClassesPerDay:
                  rawGen.maxClassesPerDay !== undefined
                    ? typeof rawGen.maxClassesPerDay === 'number'
                      ? rawGen.maxClassesPerDay
                      : null
                    : state.generator.maxClassesPerDay,
                considerHelpers:
                  typeof rawGen.considerHelpers === 'boolean'
                    ? rawGen.considerHelpers
                    : state.generator.considerHelpers,
                systemWeight:
                  typeof rawGen.systemWeight === 'number' && Number.isFinite(rawGen.systemWeight)
                    ? Math.max(0, Math.min(10, rawGen.systemWeight))
                    : state.generator.systemWeight,
                manualRankings:
                  rawGen.manualRankings && typeof rawGen.manualRankings === 'object'
                    ? Object.fromEntries(
                        Object.entries(rawGen.manualRankings as Record<string, unknown>).map(
                          ([k, v]) => [String(k), sanitizeStringArray(v)]
                        )
                      )
                    : Object.fromEntries(
                        Object.entries(state.generator.manualRankings).map(([k, v]) => [k, [...v]])
                      ),
                onlyWithQuota:
                  typeof rawGen.onlyWithQuota === 'boolean'
                    ? rawGen.onlyWithQuota
                    : state.generator.onlyWithQuota,
              }
            : {
                ...cloneGenerator(state.generator),
                onlyWithQuota:
                  typeof snap.onlyWithQuota === 'boolean'
                    ? snap.onlyWithQuota
                    : state.generator.onlyWithQuota,
              };

          const rawFilters =
            snap.catalogFilters && typeof snap.catalogFilters === 'object'
              ? (snap.catalogFilters as Partial<ExtendedCatalogFilters>)
              : null;
          const nextFilters: ExtendedCatalogFilters = rawFilters
            ? { ...DEFAULT_CATALOG_FILTERS, ...rawFilters }
            : { ...state.catalogFilters };

          const nextSortBy =
            typeof snap.catalogSortBy === 'string'
              ? (snap.catalogSortBy as ExtendedCatalogSortKey)
              : state.catalogSortBy;
          const nextSortDir =
            snap.catalogSortDir === 'asc' || snap.catalogSortDir === 'desc'
              ? snap.catalogSortDir
              : state.catalogSortDir;

          return {
            activeSchoolSlug: nextSchoolSlug,
            activeCareerId: nextCareerId,
            activePlanId: nextPlanId,
            activeSemester: nextSemester,
            selectedSubjectIds: nextSubjectIds,
            subjectTiers: nextTiers,
            subjectColors: nextColors,
            generator: nextGenerator,
            catalogFilters: nextFilters,
            catalogSortBy: nextSortBy,
            catalogSortDir: nextSortDir,
          };
        });
      },

      setCatalogFilters: (patch) =>
        set((state) => ({ catalogFilters: { ...state.catalogFilters, ...patch } })),

      resetCatalogFilters: () => set({ catalogFilters: { ...DEFAULT_CATALOG_FILTERS } }),

      setCatalogSort: (sortBy, sortDir) =>
        set((state) => {
          if (sortDir) return { catalogSortBy: sortBy, catalogSortDir: sortDir };
          if (state.catalogSortBy === sortBy) {
            return { catalogSortDir: state.catalogSortDir === 'desc' ? 'asc' : 'desc' };
          }
          return { catalogSortBy: sortBy, catalogSortDir: sortBy === 'name' ? 'asc' : 'desc' };
        }),

      createScheduleFolder: (name) => {
        const entry: ScheduleFolderList = {
          id: makeId('folder'),
          name: name.trim() || 'Nueva lista',
          createdAt: Date.now(),
        };
        set((state) => ({
          scheduleFolders: [...ensureDefaultFolder(state.scheduleFolders), entry],
          lastUsedListId: entry.id,
        }));
        return entry;
      },

      renameScheduleFolder: (id, name) =>
        set((state) => {
          const trimmed = name.trim();
          if (!trimmed) return state;
          return {
            scheduleFolders: ensureDefaultFolder(state.scheduleFolders).map((f) =>
              f.id === id ? { ...f, name: trimmed } : f
            ),
          };
        }),

      deleteScheduleFolder: (id) =>
        set((state) => {
          const nextFolders = state.scheduleFolders.filter((f) => f.id !== id);
          const nextSchedules = state.savedSchedules.filter((s) => s.listId !== id);
          return {
            scheduleFolders: nextFolders,
            savedSchedules: nextSchedules,
            lastUsedListId:
              state.lastUsedListId === id
                ? (nextFolders[0]?.id ?? DEFAULT_FOLDER_ID)
                : state.lastUsedListId,
          };
        }),

      saveScheduleEntry: (payload) => {
        const state = get();
        const now = Date.now();
        const folders = ensureDefaultFolder(state.scheduleFolders);
        const requestedListId = payload.listId ?? state.lastUsedListId ?? DEFAULT_FOLDER_ID;
        const targetListId = folders.some((f) => f.id === requestedListId)
          ? requestedListId
          : DEFAULT_FOLDER_ID;

        const entry: SavedScheduleEntry = {
          id: makeId('sched'),
          listId: targetListId,
          name: payload.name.trim() || `Horario #${Math.max(1, payload.optionIndex)}`,
          schoolSlug: payload.schoolSlug,
          optionIndex: Math.max(1, Math.floor(payload.optionIndex)),
          offeringIds: [...payload.offeringIds],
          configSnapshot: payload.configSnapshot,
          createdAt: now,
          updatedAt: now,
        };

        set((s) => ({
          scheduleFolders: ensureDefaultFolder(s.scheduleFolders),
          savedSchedules: [entry, ...s.savedSchedules],
          lastUsedListId: targetListId,
        }));
        return entry;
      },

      removeScheduleEntry: (id) =>
        set((state) => ({
          savedSchedules: state.savedSchedules.filter((s) => s.id !== id),
        })),

      isScheduleSaved: (schoolSlug, optionIndex, offeringIds) => {
        const list = get().savedSchedules;
        if (offeringIds.length > 0) {
          return list.find(
            (s) => s.schoolSlug === schoolSlug && sameOfferingIds(s.offeringIds, offeringIds)
          );
        }
        return list.find((s) => s.schoolSlug === schoolSlug && s.optionIndex === optionIndex);
      },

      saveList: (name, offeringIds, schoolSlug) => {
        const now = Date.now();
        const entry: SavedList = {
          id: makeId('list'),
          name: name.trim() || 'Lista sin nombre',
          schoolSlug: schoolSlug ?? get().activeSchoolSlug ?? 'fingenieria',
          offeringIds: [...offeringIds],
          createdAt: now,
          updatedAt: now,
        };
        set((state) => ({
          savedLists: [entry, ...state.savedLists],
          lastUsedListId: entry.id,
        }));
        return entry;
      },

      deleteList: (id) =>
        set((state) => ({
          savedLists: state.savedLists.filter((l) => l.id !== id),
          lastUsedListId: state.lastUsedListId === id ? DEFAULT_FOLDER_ID : state.lastUsedListId,
        })),

      setLastUsedListId: (id) => set({ lastUsedListId: id }),

      savePreset: (name, schoolSlug) => {
        const state = get();
        const now = Date.now();
        const slug = schoolSlug ?? state.activeSchoolSlug ?? 'fingenieria';
        const configSnapshot = state.getConfigSnapshot();
        configSnapshot.activeSchoolSlug = slug;

        const preset: StoredPreset = {
          id: makeId('preset'),
          name: name.trim() || 'Ajuste sin nombre',
          schoolSlug: slug,
          config: {
            schoolSlug: slug,
            subjectIds: [...state.selectedSubjectIds],
            subjectPriorityTiers: state.subjectTiers.map((t) => [...t]),
            includeLabs: true,
            onlyWithQuota: state.generator.onlyWithQuota,
            allowedShifts: [],
            allowedModalities: [],
            blockedSlots: [],
            preferredMinScore: null,
            maxResults: 40,
          },
          configSnapshot,
          createdAt: now,
          updatedAt: now,
        };
        set((s) => ({ savedPresets: [preset, ...s.savedPresets] }));
        return preset;
      },

      renamePreset: (id, name) =>
        set((state) => {
          const trimmed = name.trim();
          if (!trimmed) return state;
          return {
            savedPresets: state.savedPresets.map((p) =>
              p.id === id ? { ...p, name: trimmed, updatedAt: Date.now() } : p
            ),
          };
        }),

      loadPreset: (id) => {
        const preset = get().savedPresets.find((p) => p.id === id);
        if (!preset) return;
        if (preset.configSnapshot) {
          get().applyConfigSnapshot(preset.configSnapshot);
          return;
        }
        set((state) => ({
          activeSchoolSlug: preset.schoolSlug,
          selectedSubjectIds: [...preset.config.subjectIds],
          subjectTiers: preset.config.subjectPriorityTiers.map((t) => [...t]),
          generator: {
            ...state.generator,
            onlyWithQuota: preset.config.onlyWithQuota,
          },
        }));
      },

      duplicatePreset: (id) => {
        const original = get().savedPresets.find((p) => p.id === id);
        if (!original) return null;
        const now = Date.now();
        const copy: StoredPreset = {
          ...original,
          id: makeId('preset'),
          name: `${original.name} (copia)`,
          configSnapshot: original.configSnapshot
            ? JSON.parse(JSON.stringify(original.configSnapshot))
            : undefined,
          createdAt: now,
          updatedAt: now,
        };
        set((s) => ({ savedPresets: [copy, ...s.savedPresets] }));
        return copy;
      },

      deletePreset: (id) =>
        set((state) => ({
          savedPresets: state.savedPresets.filter((p) => p.id !== id),
        })),

      recordHistorySettings: (label) => {
        const state = get();
        if (!state.activeSchoolSlug) return null;
        const now = Date.now();
        const snapshot = state.getConfigSnapshot();
        const serialized = JSON.stringify(snapshot);
        const latest = state.historySettings[0];
        if (
          latest &&
          now - latest.createdAt < 10_000 &&
          JSON.stringify(latest.configSnapshot) === serialized
        ) {
          return latest;
        }
        const subjCount = state.selectedSubjectIds.length;
        const entry: HistorySettingsEntry = {
          id: makeId('hset'),
          schoolSlug: state.activeSchoolSlug,
          label:
            label?.trim() ||
            `${subjCount} ${subjCount === 1 ? 'materia' : 'materias'} · ${new Date(now).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}`,
          configSnapshot: snapshot,
          createdAt: now,
        };
        set((s) => ({
          historySettings: [entry, ...s.historySettings].slice(0, 50),
        }));
        return entry;
      },

      removeHistoryEntry: (id) =>
        set((s) => ({
          historySettings: s.historySettings.filter((entry) => entry.id !== id),
        })),

      removeHistoryEntriesByIds: (ids) =>
        set((s) => {
          const drop = new Set(ids);
          return {
            historySettings: s.historySettings.filter((entry) => !drop.has(entry.id)),
          };
        }),

      clearHistorySettings: () => set({ historySettings: [] }),

      addHistoryEntry: (entry) =>
        set((state) => ({
          history: [
            { ...entry, id: makeId('hist'), timestamp: Date.now() },
            ...state.history,
          ].slice(0, 50),
        })),

      clearHistory: () => set({ history: [] }),

      setProfileWidgetOrder: (order) => {
        const validSet = new Set<ProfileWidgetId>(DEFAULT_PROFILE_WIDGET_ORDER);
        const seen = new Set<ProfileWidgetId>();
        const cleaned: ProfileWidgetId[] = [];
        for (const id of order) {
          if (validSet.has(id) && !seen.has(id)) {
            seen.add(id);
            cleaned.push(id);
          }
        }
        for (const id of DEFAULT_PROFILE_WIDGET_ORDER) {
          if (!seen.has(id)) cleaned.push(id);
        }
        set({ profileWidgetOrder: cleaned });
      },

      resetProfileWidgetOrder: () =>
        set({ profileWidgetOrder: [...DEFAULT_PROFILE_WIDGET_ORDER] }),

      setPendingScheduleTarget: (target) => set({ pendingScheduleTarget: target }),
      setLastResultPosition: (configKey, optionIndex) =>
        set({
          lastResultConfigKey: configKey,
          lastResultOptionIndex: Math.max(1, Math.floor(optionIndex || 1)),
        }),

      toggleCompareSchedule: (scheduleId) =>
        set((state) => {
          const exists = state.compareScheduleIds.includes(scheduleId);
          if (exists) {
            return {
              compareScheduleIds: state.compareScheduleIds.filter((x) => x !== scheduleId),
            };
          }
          if (state.compareScheduleIds.length >= 2) return state;
          return { compareScheduleIds: [...state.compareScheduleIds, scheduleId] };
        }),

      clearCompareSchedules: () => set({ compareScheduleIds: [] }),

      toggleCompareProfessor: (instructorId) =>
        set((state) => {
          const exists = state.compareProfessorIds.includes(instructorId);
          if (exists) {
            return {
              compareProfessorIds: state.compareProfessorIds.filter((x) => x !== instructorId),
            };
          }
          if (state.compareProfessorIds.length >= 2) return state;
          return { compareProfessorIds: [...state.compareProfessorIds, instructorId] };
        }),

      clearCompareProfessors: () => set({ compareProfessorIds: [] }),

      setCuadrixContext: (ctx) => set({ cuadrixContext: ctx }),
      setCuadrixOpen: (open) => set({ cuadrixOpen: open }),

      createCuadrixChat: (initialTitle) => {
        const now = Date.now();
        const chat: CuadrixChatSession = {
          id: makeId('chat'),
          title: initialTitle?.trim() || 'Nueva conversación',
          messages: [],
          createdAt: now,
          updatedAt: now,
        };
        set((state) => ({
          cuadrixChats: [chat, ...state.cuadrixChats],
          activeCuadrixChatId: chat.id,
        }));
        return chat;
      },

      selectCuadrixChat: (id) => set({ activeCuadrixChatId: id }),

      renameCuadrixChat: (id, title) =>
        set((state) => {
          const trimmed = title.trim();
          if (!trimmed) return state;
          return {
            cuadrixChats: state.cuadrixChats.map((c) =>
              c.id === id ? { ...c, title: trimmed, updatedAt: Date.now() } : c
            ),
          };
        }),

      deleteCuadrixChat: (id) =>
        set((state) => {
          const nextChats = state.cuadrixChats.filter((c) => c.id !== id);
          const nextActive =
            state.activeCuadrixChatId === id ? nextChats[0]?.id ?? null : state.activeCuadrixChatId;
          const now = Date.now();
          const cutoff = now - 30 * 24 * 60 * 60 * 1000;
          const nextDeleted: Record<string, number> = {};
          for (const [k, ts] of Object.entries(state.deletedCuadrixChatIds ?? {})) {
            if (ts >= cutoff) nextDeleted[k] = ts;
          }
          nextDeleted[id] = now;
          return {
            cuadrixChats: nextChats,
            deletedCuadrixChatIds: nextDeleted,
            activeCuadrixChatId: nextActive,
          };
        }),

      appendCuadrixMessage: (chatId, msg) => {
        const now = msg.createdAt ?? Date.now();
        const fullMsg: CuadrixMessage = {
          id: msg.id ?? makeId('msg'),
          role: msg.role,
          content: msg.content,
          createdAt: now,
          streaming: msg.streaming,
        };
        set((state) => ({
          cuadrixChats: state.cuadrixChats.map((c) =>
            c.id === chatId
              ? { ...c, messages: [...c.messages, fullMsg], updatedAt: now }
              : c
          ),
        }));
        return fullMsg;
      },

      hydrateFromProfile: (snapshot) =>
        set((state) => ({
          activeSchoolSlug: snapshot.activeSchoolSlug ?? state.activeSchoolSlug,
          activeCareerId: snapshot.activeCareerId ?? state.activeCareerId,
          activePlanId: snapshot.activePlanId ?? state.activePlanId,
          activeSemester: snapshot.activeSemester ?? state.activeSemester,
          firstOpenSeen: snapshot.firstOpenSeen ?? state.firstOpenSeen,
          selectedSubjectIds: snapshot.selectedSubjectIds ?? state.selectedSubjectIds,
          subjectTiers: snapshot.subjectTiers ?? state.subjectTiers,
          subjectColors: snapshot.subjectColors ?? state.subjectColors,
          generator: snapshot.generator
            ? { ...cloneGenerator(DEFAULT_GENERATOR_SETTINGS), ...state.generator, ...snapshot.generator }
            : state.generator,
          catalogFilters: snapshot.catalogFilters
            ? { ...DEFAULT_CATALOG_FILTERS, ...state.catalogFilters, ...snapshot.catalogFilters }
            : state.catalogFilters,
          catalogSortBy: snapshot.catalogSortBy ?? state.catalogSortBy,
          catalogSortDir: snapshot.catalogSortDir ?? state.catalogSortDir,
          scheduleFolders: snapshot.scheduleFolders ?? state.scheduleFolders,
          savedSchedules: snapshot.savedSchedules ?? state.savedSchedules,
          savedLists: snapshot.savedLists ?? state.savedLists,
          lastUsedListId: snapshot.lastUsedListId ?? state.lastUsedListId,
          savedPresets: snapshot.savedPresets ?? state.savedPresets,
          historySettings: snapshot.historySettings ?? state.historySettings,
          history: snapshot.history ?? state.history,
          profileWidgetOrder: snapshot.profileWidgetOrder ?? state.profileWidgetOrder,
          cuadrixChats: snapshot.cuadrixChats ?? state.cuadrixChats,
          deletedCuadrixChatIds: snapshot.deletedCuadrixChatIds ?? state.deletedCuadrixChatIds,
          activeCuadrixChatId: snapshot.activeCuadrixChatId ?? state.activeCuadrixChatId,
          compareScheduleIds: snapshot.compareScheduleIds ?? state.compareScheduleIds,
          compareProfessorIds: snapshot.compareProfessorIds ?? state.compareProfessorIds,
        })),

      updateCuadrixMessage: (chatId, msgId, patch) =>
        set((state) => ({
          cuadrixChats: state.cuadrixChats.map((c) =>
            c.id === chatId
              ? {
                  ...c,
                  messages: c.messages.map((m) => (m.id === msgId ? { ...m, ...patch } : m)),
                  updatedAt: Date.now(),
                }
              : c
          ),
        })),

      updateCuadrixContextLog: (chatId, log) =>
        set((state) => ({
          cuadrixChats: state.cuadrixChats.map((c) =>
            c.id === chatId
              ? {
                  ...c,
                  contextLog: log,
                  updatedAt: Date.now(),
                }
              : c
          ),
        })),
    }),
    {
      name: 'cuadria_ui_state_v1',
      version: 2,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        isUnlocked: state.isUnlocked,
        userEmail: state.userEmail,
        userName: state.userName,
        userPhoto: state.userPhoto,
        activeSchoolSlug: state.activeSchoolSlug,
        activeCareerId: state.activeCareerId,
        activePlanId: state.activePlanId,
        activeSemester: state.activeSemester,
        firstOpenSeen: state.firstOpenSeen,
        selectedSubjectIds: state.selectedSubjectIds,
        subjectTiers: state.subjectTiers,
        subjectColors: state.subjectColors,
        generator: state.generator,
        catalogFilters: state.catalogFilters,
        catalogSortBy: state.catalogSortBy,
        catalogSortDir: state.catalogSortDir,
        scheduleFolders: state.scheduleFolders,
        savedSchedules: state.savedSchedules,
        savedLists: state.savedLists,
        lastUsedListId: state.lastUsedListId,
        savedPresets: state.savedPresets,
        historySettings: state.historySettings,
        history: state.history,
        profileWidgetOrder: state.profileWidgetOrder,
        cuadrixChats: state.cuadrixChats,
        deletedCuadrixChatIds: state.deletedCuadrixChatIds,
        activeCuadrixChatId: state.activeCuadrixChatId,
        compareScheduleIds: state.compareScheduleIds,
        compareProfessorIds: state.compareProfessorIds,
      }),
      merge: (persistedState, currentState) => {
        const persisted = (persistedState && typeof persistedState === 'object'
          ? persistedState
          : {}) as Partial<AppState>;
        const mergedGenerator: GeneratorSettings = {
          ...cloneGenerator(DEFAULT_GENERATOR_SETTINGS),
          ...(persisted.generator ?? {}),
        };
        // Strip legacy fineGrid30 if present in old persisted state
        delete (mergedGenerator as unknown as Record<string, unknown>).fineGrid30;

        const mergedFilters: ExtendedCatalogFilters = {
          ...DEFAULT_CATALOG_FILTERS,
          ...(persisted.catalogFilters ?? {}),
        };

        const folders = ensureDefaultFolder(
          Array.isArray(persisted.scheduleFolders) ? persisted.scheduleFolders : []
        );

        const widgetOrder = Array.isArray(persisted.profileWidgetOrder)
          ? persisted.profileWidgetOrder
          : [...DEFAULT_PROFILE_WIDGET_ORDER];
        const validSet = new Set<ProfileWidgetId>(DEFAULT_PROFILE_WIDGET_ORDER);
        const normalizedOrder: ProfileWidgetId[] = [];
        for (const id of widgetOrder) {
          if (validSet.has(id) && !normalizedOrder.includes(id)) normalizedOrder.push(id);
        }
        for (const id of DEFAULT_PROFILE_WIDGET_ORDER) {
          if (!normalizedOrder.includes(id)) normalizedOrder.push(id);
        }

        return {
          ...currentState,
          ...persisted,
          generator: mergedGenerator,
          catalogFilters: mergedFilters,
          scheduleFolders: folders,
          lastUsedListId: persisted.lastUsedListId ?? DEFAULT_FOLDER_ID,
          profileWidgetOrder: normalizedOrder,
        };
      },
    }
  )
);
