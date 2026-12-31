import * as Comlink from 'comlink';
import type {
  ExtendedCatalogFilters,
  ExtendedCatalogSortKey,
  ExtendedFacultyGridMeta,
  OfferingSummaryRow,
  ProfessorFullProfile,
  ProfessorSummaryRow,
  QuotaRefreshResult,
  SolveAtOptionResult,
  SolveBatchResult,
  SolverConfig,
  SubjectWithLinks,
  VaultWorkerApi,
} from '@/workers/vault.worker';
import type {
  Career,
  Instructor,
  SchoolEntry,
  SchoolSlug,
  StudyPlan,
} from '@/types/schema';

export type {
  ExtendedCatalogFilters,
  ExtendedCatalogSortKey,
  ExtendedFacultyGridMeta,
  OfferingSummaryRow,
  ProfessorFullProfile,
  ProfessorSummaryRow,
  QuotaRefreshResult,
  SolveAtOptionResult,
  SolveBatchResult,
  SolverConfig,
  SubjectWithLinks,
};

let workerInstance: Worker | null = null;
let proxyInstance: Comlink.Remote<VaultWorkerApi> | null = null;

function getProxy(): Comlink.Remote<VaultWorkerApi> {
  if (!proxyInstance) {
    workerInstance = new Worker(
      new URL('../workers/vault.worker.ts', import.meta.url),
      { type: 'module' }
    );
    proxyInstance = Comlink.wrap<VaultWorkerApi>(workerInstance);
  }
  return proxyInstance;
}

export const vaultClient = {
  setUnlockKey(kid: string, keyB64: string): Promise<boolean> {
    return getProxy().setUnlockKey(kid, keyB64);
  },

  setRestrictedSem4Bundle(
    keyB64: string,
    envelope: { iv: string; ct: string }
  ): Promise<boolean> {
    return getProxy().setRestrictedSem4Bundle(keyB64, envelope);
  },

  clearRestrictedSem4Bundle(): Promise<void> {
    return getProxy().clearRestrictedSem4Bundle();
  },

  restoreRestrictedSem4FromDb(): Promise<boolean> {
    return getProxy().restoreRestrictedSem4FromDb();
  },

  hasValidKey(kid: string): Promise<boolean> {
    return getProxy().hasValidKey(kid);
  },

  restoreKeyFromDb(kid: string): Promise<boolean> {
    return getProxy().restoreKeyFromDb(kid);
  },

  restoreLatestKeyFromDb(): Promise<boolean> {
    return getProxy().restoreLatestKeyFromDb();
  },

  isSchoolLoaded(slug?: SchoolSlug): Promise<boolean> {
    return getProxy().isSchoolLoaded(slug);
  },

  fetchSchoolsManifest(): Promise<SchoolEntry[]> {
    return getProxy().fetchSchoolsManifest();
  },

  loadSchool(slug: SchoolSlug): Promise<ExtendedFacultyGridMeta> {
    return getProxy().loadSchool(slug);
  },

  ensureInsightsForSubjects(
    subjectIds: string[]
  ): Promise<{ newlyLoaded: number; totalBuckets: number }> {
    return getProxy().ensureInsightsForSubjects(subjectIds);
  },

  ensureInsightsForInstructors(
    instructorIds: string[]
  ): Promise<{ newlyLoaded: number; totalBuckets: number }> {
    return getProxy().ensureInsightsForInstructors(instructorIds);
  },

  refreshQuotas(slug: SchoolSlug): Promise<QuotaRefreshResult> {
    return getProxy().refreshQuotas(slug);
  },

  searchSubjects(query: string, limit = 15): Promise<SubjectWithLinks[]> {
    return getProxy().searchSubjects(query, limit);
  },

  getSubjectsByIds(ids: string[]): Promise<SubjectWithLinks[]> {
    return getProxy().getSubjectsByIds(ids);
  },

  getCareersAndPlans(): Promise<{ careers: Career[]; studyPlans: StudyPlan[] }> {
    return getProxy().getCareersAndPlans();
  },

  getSubjectsByAcademicSelection(params: {
    careerId?: string | null;
    planId?: string | null;
    semester?: number | null;
  }): Promise<SubjectWithLinks[]> {
    return getProxy().getSubjectsByAcademicSelection(params);
  },

  getDivergentSemestersForPlans(
    basePlanId: string,
    fieldPlanIds: string[]
  ): Promise<number[]> {
    return getProxy().getDivergentSemestersForPlans(basePlanId, fieldPlanIds);
  },

  getOfferingsForSubjects(subjectIds: string[]): Promise<OfferingSummaryRow[]> {
    return getProxy().getOfferingsForSubjects(subjectIds);
  },

  getProfessorsForSubjectsWorstToBest(subjectIds: string[]): Promise<ProfessorSummaryRow[]> {
    return getProxy().getProfessorsForSubjectsWorstToBest(subjectIds);
  },

  searchInstructors(query: string, limit = 15): Promise<Instructor[]> {
    return getProxy().searchInstructors(query, limit);
  },

  searchGroups(
    query: string,
    subjectIds?: string[],
    limit = 15
  ): Promise<
    Array<{ offeringId: string; groupCode: string; subjectId: string; subjectName: string }>
  > {
    return getProxy().searchGroups(query, subjectIds, limit);
  },

  getProfessorsForSubjects(
    subjectIds: string[],
    filters?: ExtendedCatalogFilters
  ): Promise<ProfessorSummaryRow[]> {
    return getProxy().getProfessorsForSubjects(subjectIds, filters);
  },

  getProfessorProfile(instructorId: string): Promise<ProfessorFullProfile | null> {
    return getProxy().getProfessorProfile(instructorId);
  },

  solveScheduleBatch(
    config: SolverConfig,
    offset = 0,
    batchSize = 8
  ): Promise<SolveBatchResult> {
    return getProxy().solveScheduleBatch(config, offset, batchSize);
  },

  solveScheduleAtOption(
    config: SolverConfig,
    optionIndex: number
  ): Promise<SolveAtOptionResult> {
    return getProxy().solveScheduleAtOption(config, optionIndex);
  },

  terminate(): void {
    if (workerInstance) {
      workerInstance.terminate();
      workerInstance = null;
      proxyInstance = null;
    }
  },
};
