import React, { useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertCircle,
  BookOpen,
  Compass,
  GraduationCap,
  Layers,
  Loader2,
} from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { vaultClient, type SubjectWithLinks } from '@/lib/vaultClient';
import { FacultyIcon, getFacultyShortLabel } from '@/components/ui/FacultyIcon';
import { cn } from '@/lib/utils';
import { PhaseNavFooter } from './PhaseNavFooter';
import { InviteOnlyModal } from '@/components/ui/InviteOnlyModal';
import {
  isEmailWhitelisted,
  isRestrictedAcademicSelection,
  isRestrictedSubject,
} from '@/lib/whitelist';
import type { Career, StudyPlan } from '@/types/schema';

export interface Phase2AcademicProps {
  onAdvance: () => void;
  onBack: () => void;
}

const MODALITY_LABELS: Record<string, string> = {
  escolarizado: 'Escolarizado',
  abierto: 'Abierto',
  a_distancia: 'A distancia',
  suayed: 'SUAyED',
  mixto: 'Mixto',
};

function formatModality(modality?: string | null): string | null {
  if (!modality) return null;
  const key = modality.trim().toLowerCase();
  return MODALITY_LABELS[key] ?? modality.trim();
}

function getPlanMeta(plan: StudyPlan): { code: string; mod: string | null } {
  const raw = plan as unknown as { plan_code?: unknown; modality?: unknown };
  const code = typeof raw.plan_code === 'string' ? raw.plan_code.trim() : '';
  const modRaw = typeof raw.modality === 'string' ? raw.modality : null;
  return { code, mod: formatModality(modRaw) };
}

function getBasePlanLabel(plan: StudyPlan): string | null {
  const name = (plan.name ?? '').trim();
  const { code, mod } = getPlanMeta(plan);
  if (name) return name;
  if (code) return mod ? `Plan ${code} · ${mod}` : `Plan ${code}`;
  if (mod) return mod;
  return null;
}

const MAX_AUTO_PRELOAD = 12;
const LAST_PRELOAD_STORAGE_KEY = 'cuadria_last_preload_key';

interface PlanGroup {
  key: string;
  baseLabel: string;
  basePlan: StudyPlan;
  fields: Array<{ plan: StudyPlan; fieldLabel: string }>;
}

function splitPlanField(label: string): { baseLabel: string; fieldLabel: string | null } {
  const sepIdx = label.indexOf(' — ');
  if (sepIdx === -1) return { baseLabel: label, fieldLabel: null };
  const baseLabel = label.slice(0, sepIdx).trim();
  const fieldLabel = label.slice(sepIdx + 3).trim();
  return { baseLabel, fieldLabel: fieldLabel || null };
}

export const Phase2Academic: React.FC<Phase2AcademicProps> = ({ onAdvance, onBack }) => {
  const activeSchoolSlug = useAppStore((s) => s.activeSchoolSlug);
  const schoolMeta = useAppStore((s) => s.schoolMeta);
  const userEmail = useAppStore((s) => s.userEmail);

  const activeCareerId = useAppStore((s) => s.activeCareerId);
  const activePlanId = useAppStore((s) => s.activePlanId);
  const activeSemester = useAppStore((s) => s.activeSemester);
  const setAcademicDetails = useAppStore((s) => s.setAcademicDetails);
  const addSubject = useAppStore((s) => s.addSubject);
  const clearSubjects = useAppStore((s) => s.clearSubjects);

  const [inviteOpen, setInviteOpen] = useState(false);
  const [blockedSubjectName, setBlockedSubjectName] = useState<string | null>(null);

  const [careers, setCareers] = useState<Career[]>([]);
  const [studyPlans, setStudyPlans] = useState<StudyPlan[]>([]);
  const [isLoadingMeta, setIsLoadingMeta] = useState(false);

  const [previewSubjects, setPreviewSubjects] = useState<SubjectWithLinks[]>([]);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [isAdvancing, setIsAdvancing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Load careers & plans whenever active faculty changes
  useEffect(() => {
    if (!activeSchoolSlug || !schoolMeta) {
      setCareers([]);
      setStudyPlans([]);
      return;
    }

    let cancelled = false;
    setIsLoadingMeta(true);
    setError(null);

    vaultClient
      .getCareersAndPlans()
      .then((res) => {
        if (cancelled) return;
        setCareers(res.careers ?? []);
        setStudyPlans(res.studyPlans ?? []);
      })
      .catch(() => {
        if (cancelled) return;
        setCareers([]);
        setStudyPlans([]);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingMeta(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeSchoolSlug, schoolMeta]);

  const hasCareers = Boolean(schoolMeta?.hasCareers) && careers.length > 1;
  const sortedSemesters = useMemo(() => {
    const raw = schoolMeta?.availableSemesters ?? [];
    return [...raw].filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  }, [schoolMeta?.availableSemesters]);
  const hasSemesters = Boolean(schoolMeta?.hasSemesters) && sortedSemesters.length > 0;

  const planGroups = useMemo<PlanGroup[]>(() => {
    const scoped = !activeCareerId
      ? studyPlans
      : studyPlans.filter(
          (p) => !p.career_id || String(p.career_id) === String(activeCareerId)
        );

    const groupsMap = new Map<string, PlanGroup>();
    const looseFields: Array<{ plan: StudyPlan; careerKey: string; baseLabel: string; fieldLabel: string }> = [];

    for (const plan of scoped) {
      const full = getBasePlanLabel(plan);
      if (!full) continue;
      const { baseLabel, fieldLabel } = splitPlanField(full);
      const careerKey = plan.career_id ? String(plan.career_id) : '';
      const groupKey = `${careerKey}::${baseLabel.toLowerCase()}`;

      if (fieldLabel === null) {
        if (!groupsMap.has(groupKey)) {
          groupsMap.set(groupKey, {
            key: groupKey,
            baseLabel,
            basePlan: plan,
            fields: [],
          });
        }
      } else {
        looseFields.push({ plan, careerKey, baseLabel, fieldLabel });
      }
    }

    for (const item of looseFields) {
      const groupKey = `${item.careerKey}::${item.baseLabel.toLowerCase()}`;
      const existing = groupsMap.get(groupKey);
      if (existing) {
        if (!existing.fields.some((f) => f.fieldLabel.toLowerCase() === item.fieldLabel.toLowerCase())) {
          existing.fields.push({ plan: item.plan, fieldLabel: item.fieldLabel });
        }
      } else {
        groupsMap.set(groupKey, {
          key: groupKey,
          baseLabel: item.baseLabel,
          basePlan: item.plan,
          fields: [{ plan: item.plan, fieldLabel: item.fieldLabel }],
        });
      }
    }

    // Disambiguate duplicate baseLabels if multiple careers are shown together
    const list = Array.from(groupsMap.values());
    const baseCounts = new Map<string, number>();
    for (const g of list) {
      baseCounts.set(g.baseLabel, (baseCounts.get(g.baseLabel) ?? 0) + 1);
    }

    return list.map((g) => {
      g.fields.sort((a, b) => a.fieldLabel.localeCompare(b.fieldLabel, 'es-MX'));
      if ((baseCounts.get(g.baseLabel) ?? 0) <= 1) return g;
      const { code, mod } = getPlanMeta(g.basePlan);
      const suffix = [code ? `Cód. ${code}` : null, mod].filter(Boolean).join(' · ');
      return { ...g, baseLabel: suffix ? `${g.baseLabel} · ${suffix}` : g.baseLabel };
    });
  }, [studyPlans, activeCareerId]);

  const selectedPlanGroup = useMemo<PlanGroup | null>(() => {
    if (!activePlanId) return null;
    const pid = String(activePlanId);
    return (
      planGroups.find(
        (g) =>
          String(g.basePlan.id) === pid ||
          g.fields.some((f) => String(f.plan.id) === pid)
      ) ?? null
    );
  }, [planGroups, activePlanId]);

  const hasStudyPlans = Boolean(schoolMeta?.hasStudyPlans) && planGroups.length > 1;
  const [divergentSemesters, setDivergentSemesters] = useState<number[]>([]);

  // Data-driven check: only show "Campo de profundización" on semesters where fields actually differ
  useEffect(() => {
    if (!selectedPlanGroup || selectedPlanGroup.fields.length === 0) {
      setDivergentSemesters([]);
      return;
    }
    let cancelled = false;
    vaultClient
      .getDivergentSemestersForPlans(
        String(selectedPlanGroup.basePlan.id),
        selectedPlanGroup.fields.map((f) => String(f.plan.id))
      )
      .then((sems) => {
        if (!cancelled) setDivergentSemesters(sems);
      })
      .catch(() => {
        if (!cancelled) setDivergentSemesters([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedPlanGroup]);

  const showFieldSelector = Boolean(
    selectedPlanGroup &&
      selectedPlanGroup.fields.length > 0 &&
      activeSemester !== null &&
      divergentSemesters.includes(activeSemester)
  );

  const metaMayExist = Boolean(
    schoolMeta?.hasCareers || schoolMeta?.hasStudyPlans || schoolMeta?.hasSemesters
  );
  const hasAnyMetadata = hasCareers || hasStudyPlans || hasSemesters;

  const hasSelection = Boolean(activeCareerId || activePlanId || activeSemester);

  // Live preview of matching courses when filters change
  useEffect(() => {
    if (!activeSchoolSlug || !schoolMeta || !hasSelection) {
      setPreviewSubjects([]);
      return;
    }

    let cancelled = false;
    setIsLoadingPreview(true);
    vaultClient
      .getSubjectsByAcademicSelection({
        careerId: activeCareerId,
        planId: activePlanId,
        semester: activeSemester,
      })
      .then((rows) => {
        if (!cancelled) setPreviewSubjects(rows);
      })
      .catch(() => {
        if (!cancelled) setPreviewSubjects([]);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingPreview(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeSchoolSlug, schoolMeta, activeCareerId, activePlanId, activeSemester, hasSelection]);

  const handleCareerChange = (nextCareer: string) => {
    const careerId = nextCareer || null;
    // Clear selected plan if it doesn't belong to the newly chosen career
    let nextPlan = activePlanId;
    if (careerId && activePlanId) {
      const stillValid = studyPlans.some(
        (p) =>
          String(p.id) === String(activePlanId) &&
          (!p.career_id || String(p.career_id) === String(careerId))
      );
      if (!stillValid) nextPlan = null;
    }
    setAcademicDetails({ careerId, planId: nextPlan });
  };

  const handlePlanChange = (nextPlan: string) => {
    setAcademicDetails({ planId: nextPlan || null });
  };

  const handleSemesterToggle = (semester: number) => {
    const nextSem = activeSemester === semester ? null : semester;
    // If the newly selected semester has no field divergence, fall back to the base plan
    let nextPlan = activePlanId;
    if (
      selectedPlanGroup &&
      (nextSem === null || !divergentSemesters.includes(nextSem)) &&
      String(selectedPlanGroup.basePlan.id) !== String(activePlanId)
    ) {
      nextPlan = String(selectedPlanGroup.basePlan.id);
    }
    setAcademicDetails({ semester: nextSem, planId: nextPlan });
  };

  const handleSkip = () => {
    onAdvance();
  };

  const handleContinue = async () => {
    setError(null);
    setAcademicDetails({
      careerId: activeCareerId,
      planId: activePlanId,
      semester: activeSemester,
    });

    if (!hasSelection) {
      onAdvance();
      return;
    }

    setIsAdvancing(true);
    try {
      const selectedPlanObj = studyPlans.find((p) => String(p.id) === String(activePlanId));
      const selectedPlanMeta = selectedPlanObj ? getPlanMeta(selectedPlanObj) : null;
      const planBlocked = isRestrictedAcademicSelection(
        activeSchoolSlug,
        selectedPlanMeta?.code,
        selectedPlanObj?.name,
        activeSemester
      );

      if (planBlocked && !isEmailWhitelisted(userEmail)) {
        setBlockedSubjectName(null);
        setInviteOpen(true);
        return;
      }

      const matches = await vaultClient.getSubjectsByAcademicSelection({
        careerId: activeCareerId,
        planId: activePlanId,
        semester: activeSemester,
      });

      const restrictedMatch = matches.find((subj) => isRestrictedSubject(activeSchoolSlug, subj));
      if (restrictedMatch && !isEmailWhitelisted(userEmail)) {
        setBlockedSubjectName(restrictedMatch.name ?? null);
        setInviteOpen(true);
        return;
      }

      const preloadKey = `${activeSchoolSlug ?? ''}|${activeCareerId ?? ''}|${activePlanId ?? ''}|${activeSemester ?? ''}`;
      let lastPreloadKey: string | null = null;
      try {
        lastPreloadKey = localStorage.getItem(LAST_PRELOAD_STORAGE_KEY);
      } catch {
        lastPreloadKey = null;
      }

      // If the user is re-entering the exact same preload, preserve their manual edits!
      if (preloadKey !== lastPreloadKey && matches.length <= MAX_AUTO_PRELOAD) {
        clearSubjects();
        for (const subject of matches) {
          const linked = (subject.linkedLabIds ?? []).map(String);
          addSubject(String(subject.id), linked);
        }
        try {
          localStorage.setItem(LAST_PRELOAD_STORAGE_KEY, preloadKey);
        } catch {
          // Ignore storage errors
        }
      }

      onAdvance();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudieron precargar las materias seleccionadas.'
      );
    } finally {
      setIsAdvancing(false);
    }
  };

  const shortLabel = getFacultyShortLabel(activeSchoolSlug);

  // Brief loading state while fetching careers/plans for faculties that report having them
  if (isLoadingMeta && metaMayExist && !hasCareers && !hasStudyPlans) {
    return (
      <section className="h-full min-h-0 overflow-hidden flex flex-col items-center justify-center max-w-2xl w-full mx-auto px-4 sm:px-6">
        <div className="flex flex-col items-center gap-3 text-[var(--text-secondary)]">
          <Loader2 className="w-6 h-6 animate-spin text-[var(--accent-gold)]" strokeWidth={1.5} />
          <p className="text-sm">Cargando datos académicos…</p>
        </div>
      </section>
    );
  }

  // Empty-metadata faculty (e.g., Facultad de Ingeniería)
  if (!hasAnyMetadata) {
    return (
      <section
        aria-label="Datos académicos opcionales"
        className="h-full min-h-0 flex flex-col overflow-hidden"
      >
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col">
          <div className="max-w-xl w-full mx-auto my-auto px-4 sm:px-6 py-4">
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
              className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 sm:p-9 text-center space-y-5"
            >
              <div className="mx-auto inline-flex h-16 w-16 items-center justify-center rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--accent-gold)]">
                <FacultyIcon slug={activeSchoolSlug} className="w-9 h-9" strokeWidth={1.5} />
              </div>

              <div className="space-y-2">
                <span className="inline-flex items-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  {shortLabel} · Paso opcional
                </span>
                <h1 className="font-display text-2xl sm:text-3xl font-medium text-[var(--accent-gold)]">
                  Sin metadatos curriculares
                </h1>
                <p className="mx-auto max-w-md text-xs sm:text-sm leading-relaxed text-[var(--text-secondary)]">
                  {schoolMeta?.name ?? 'Esta facultad'} no incluye información de carrera, plan
                  de estudios ni semestre. Puedes continuar directo a buscar tus materias.
                </p>
              </div>
            </motion.div>
          </div>
        </div>

        <PhaseNavFooter
          onBack={onBack}
          backLabel="Anterior"
          onNext={onAdvance}
          nextLabel="Siguiente"
        />
      </section>
    );
  }

  return (
    <section
      aria-label="Datos académicos"
      className="h-full min-h-0 flex flex-col overflow-hidden"
    >
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col">
        <div className="max-w-2xl w-full mx-auto my-auto px-4 sm:px-6 py-4">
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
            className="flex flex-col gap-4 sm:gap-5 min-h-0"
          >
        {/* Header */}
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="font-display text-2xl sm:text-3xl font-medium text-[var(--accent-gold)]">
              Tus datos académicos
            </h1>
            <span className="rounded-full border border-[var(--border-hairline)] px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
              Opcional
            </span>
          </div>
          <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
            Elige tu carrera, plan o semestre para precargar automáticamente tus materias.
          </p>
        </div>

        {/* Hairline Form Card */}
        <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 sm:p-6 space-y-4 sm:space-y-5 min-h-0 overflow-y-auto">
          {hasCareers && (
            <label className="block space-y-1.5">
              <span className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
                <GraduationCap className="w-3.5 h-3.5 text-[var(--accent-gold)]" strokeWidth={1.5} />
                Carrera
              </span>
              <select
                value={activeCareerId ?? ''}
                onChange={(e) => handleCareerChange(e.target.value)}
                className="w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-gold)]"
              >
                <option value="">Todas las carreras</option>
                {careers.map((career) => (
                  <option key={String(career.id)} value={String(career.id)}>
                    {career.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          {hasStudyPlans && (
            <label className="block space-y-1.5">
              <span className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
                <BookOpen className="w-3.5 h-3.5 text-[var(--accent-gold)]" strokeWidth={1.5} />
                Plan de estudios
              </span>
              <select
                value={selectedPlanGroup ? String(selectedPlanGroup.basePlan.id) : ''}
                onChange={(e) => handlePlanChange(e.target.value)}
                className="w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-gold)]"
              >
                <option value="">Todos los planes</option>
                {planGroups.map((group) => (
                  <option key={group.key} value={String(group.basePlan.id)}>
                    {group.baseLabel}
                  </option>
                ))}
              </select>
            </label>
          )}

          {showFieldSelector && selectedPlanGroup && (
            <label className="block space-y-1.5">
              <span className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
                <Compass className="w-3.5 h-3.5 text-[var(--accent-gold)]" strokeWidth={1.5} />
                Campo de profundización
              </span>
              <select
                value={
                  selectedPlanGroup.fields.some(
                    (f) => String(f.plan.id) === String(activePlanId)
                  )
                    ? String(activePlanId)
                    : String(selectedPlanGroup.basePlan.id)
                }
                onChange={(e) => handlePlanChange(e.target.value)}
                className="w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-gold)]"
              >
                <option value={String(selectedPlanGroup.basePlan.id)}>
                  General / Sin campo específico
                </option>
                {selectedPlanGroup.fields.map(({ plan, fieldLabel }) => (
                  <option key={String(plan.id)} value={String(plan.id)}>
                    {fieldLabel}
                  </option>
                ))}
              </select>
            </label>
          )}

          {hasSemesters && (
            <div className="space-y-2">
              <span className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
                <Layers className="w-3.5 h-3.5 text-[var(--accent-gold)]" strokeWidth={1.5} />
                Semestre
              </span>
              <div className="flex flex-wrap gap-2 max-h-32 overflow-y-auto pr-1">
                {sortedSemesters.map((sem) => {
                  const selected = activeSemester === sem;
                  return (
                    <button
                      key={sem}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => handleSemesterToggle(sem)}
                      className={cn(
                        'min-w-[3.25rem] rounded-lg border px-3 py-1.5 font-mono text-xs font-medium transition-colors cursor-pointer',
                        selected
                          ? 'border-[var(--accent-gold)] bg-[var(--accent-gold-muted)] text-[var(--accent-ivory)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      )}
                    >
                      {sem}°
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Live match summary */}
          {hasSelection && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 px-3.5 py-2.5 text-xs">
              <span className="text-[var(--text-secondary)]">
                {isLoadingPreview ? (
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-gold)]" strokeWidth={1.5} />
                    Buscando materias coincidentes…
                  </span>
                ) : previewSubjects.length > MAX_AUTO_PRELOAD ? (
                  <>
                    <span className="font-mono font-semibold text-[var(--accent-gold)]">
                      {previewSubjects.length}
                    </span>{' '}
                    materias en esta selección — se filtrarán en el siguiente paso para que elijas
                    las de tu semestre.
                  </>
                ) : previewSubjects.length > 0 ? (
                  <>
                    Se precargarán{' '}
                    <span className="font-mono font-semibold text-[var(--accent-gold)]">
                      {previewSubjects.length}
                    </span>{' '}
                    {previewSubjects.length === 1 ? 'materia' : 'materias'} al continuar.
                  </>
                ) : (
                  'No se encontraron materias exactas para esta combinación.'
                )}
              </span>

              <button
                type="button"
                onClick={() =>
                  setAcademicDetails({ careerId: null, planId: null, semester: null })
                }
                className="shrink-0 text-[var(--text-muted)] hover:text-[var(--text-primary)] underline underline-offset-2 cursor-pointer"
              >
                Limpiar
              </button>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-lg border border-[var(--status-conflict)]/50 bg-[var(--status-conflict)]/10 px-3 py-2 text-xs text-[var(--text-primary)]"
            >
              <AlertCircle
                className="w-4 h-4 shrink-0 text-[var(--status-conflict)]"
                strokeWidth={1.5}
              />
              <span>{error}</span>
            </div>
          )}
        </div>
          </motion.div>
        </div>
      </div>

      <PhaseNavFooter
        onBack={onBack}
        backLabel="Anterior"
        backDisabled={isAdvancing}
        onNext={() => void handleContinue()}
        nextLabel="Siguiente"
        nextLoading={isAdvancing}
        nextLoadingLabel="Cargando…"
        extraRight={
          <button
            type="button"
            onClick={handleSkip}
            disabled={isAdvancing}
            className="rounded-xl border border-transparent px-3 py-2 text-xs sm:text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
          >
            Omitir
          </button>
        }
      />
      <InviteOnlyModal
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        userEmail={userEmail}
        subjectName={blockedSubjectName}
      />
    </section>
  );
};

export default Phase2Academic;
