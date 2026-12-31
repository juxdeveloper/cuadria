import React, { useCallback, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { AlertCircle, Check, Loader2 } from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { vaultClient } from '@/lib/vaultClient';
import { FacultyIcon, getFacultyShortLabel } from '@/components/ui/FacultyIcon';
import { cn, sortSchools } from '@/lib/utils';
import { PhaseNavFooter } from './PhaseNavFooter';
import type { SchoolEntry } from '@/types/schema';

export interface Phase1FacultyProps {
  onAdvance: () => void;
}

function formatCompactCount(count: number | undefined): string {
  if (!count || count <= 0) return '—';
  return count.toLocaleString('es-MX');
}

export const Phase1Faculty: React.FC<Phase1FacultyProps> = ({ onAdvance }) => {
  const schools = useAppStore((s) => s.schools);
  const activeSchoolSlug = useAppStore((s) => s.activeSchoolSlug);
  const schoolMeta = useAppStore((s) => s.schoolMeta);
  const isLoadingSchool = useAppStore((s) => s.isLoadingSchool);
  const loadError = useAppStore((s) => s.loadError);

  const setActiveSchoolSlug = useAppStore((s) => s.setActiveSchoolSlug);
  const setSchoolMeta = useAppStore((s) => s.setSchoolMeta);
  const setLoadingSchool = useAppStore((s) => s.setLoadingSchool);
  const setAcademicDetails = useAppStore((s) => s.setAcademicDetails);
  const clearSubjects = useAppStore((s) => s.clearSubjects);

  const [pendingSlug, setPendingSlug] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const sortedSchools = useMemo(() => sortSchools(schools), [schools]);

  const handleSelectSchool = useCallback(
    async (school: SchoolEntry) => {
      if (isLoadingSchool || pendingSlug) return;
      setLocalError(null);

      // Already loaded in BOTH store AND worker — advance immediately
      if (school.slug === activeSchoolSlug && schoolMeta) {
        const actuallyLoaded = await vaultClient.isSchoolLoaded(school.slug);
        if (actuallyLoaded) {
          onAdvance();
          return;
        }
      }

      setPendingSlug(school.slug);
      setLoadingSchool(true, null);

      try {
        const meta = await vaultClient.loadSchool(school.slug);
        const schoolChanged = activeSchoolSlug !== school.slug;
        const DRAFTS_KEY = 'cuadria_school_drafts';

        if (schoolChanged) {
          const store = useAppStore.getState();
          type SchoolDraft = {
            activeCareerId: string | null;
            activePlanId: string | null;
            activeSemester: number | null;
            selectedSubjectIds: string[];
            subjectTiers: string[][];
            subjectColors: Record<string, number>;
            generator: typeof store.generator;
          };

          let drafts: Record<string, SchoolDraft> = {};
          try {
            const raw = localStorage.getItem(DRAFTS_KEY);
            if (raw) drafts = JSON.parse(raw) as Record<string, SchoolDraft>;
          } catch {
            drafts = {};
          }

          // Save the outgoing faculty's subjects & settings in case the user returns
          if (activeSchoolSlug) {
            drafts[activeSchoolSlug] = {
              activeCareerId: store.activeCareerId,
              activePlanId: store.activePlanId,
              activeSemester: store.activeSemester,
              selectedSubjectIds: store.selectedSubjectIds,
              subjectTiers: store.subjectTiers,
              subjectColors: store.subjectColors,
              generator: store.generator,
            };
            try {
              localStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
            } catch {
              // Ignore quota errors
            }
          }

          setActiveSchoolSlug(school.slug);
          setSchoolMeta(meta);

          const savedDraft = drafts[school.slug];
          if (savedDraft) {
            useAppStore.setState({
              activeCareerId: savedDraft.activeCareerId ?? null,
              activePlanId: savedDraft.activePlanId ?? null,
              activeSemester: savedDraft.activeSemester ?? null,
              selectedSubjectIds: Array.isArray(savedDraft.selectedSubjectIds)
                ? savedDraft.selectedSubjectIds
                : [],
              subjectTiers: Array.isArray(savedDraft.subjectTiers)
                ? savedDraft.subjectTiers
                : [],
              subjectColors: savedDraft.subjectColors ?? {},
              generator: savedDraft.generator ?? store.generator,
            });
          } else {
            setAcademicDetails({ careerId: null, planId: null, semester: null });
            clearSubjects();
          }
        } else {
          setActiveSchoolSlug(school.slug);
          setSchoolMeta(meta);
        }
        setLoadingSchool(false, null);
        setPendingSlug(null);
        onAdvance();
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : 'No se pudieron cargar los datos de la facultad. Intenta de nuevo.';
        setLoadingSchool(false, message);
        setLocalError(message);
        setPendingSlug(null);
      }
    },
    [
      activeSchoolSlug,
      clearSubjects,
      isLoadingSchool,
      onAdvance,
      pendingSlug,
      schoolMeta,
      setAcademicDetails,
      setActiveSchoolSlug,
      setLoadingSchool,
      setSchoolMeta,
    ]
  );

  const errorText = localError ?? loadError;

  return (
    <section
      aria-label="Selección de facultad"
      className="h-full min-h-0 flex flex-col overflow-hidden"
    >
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col">
        <div className="max-w-5xl w-full mx-auto my-auto px-4 sm:px-6 py-4">
      <div className="mb-5 sm:mb-7 text-center sm:text-left">
        <h1 className="font-display text-2xl sm:text-4xl font-medium tracking-tight text-[var(--accent-gold)]">
          Elige tu facultad
        </h1>
        <p className="mt-1.5 text-xs sm:text-sm text-[var(--text-secondary)]">
          Selecciona tu escuela de la UNAM para abrir sus materias, grupos y horarios.
        </p>
      </div>

      {errorText && (
        <div
          role="alert"
          className="mb-4 flex items-center gap-2.5 rounded-xl border border-[var(--status-conflict)]/50 bg-[var(--status-conflict)]/10 px-4 py-2.5 text-xs sm:text-sm text-[var(--text-primary)]"
        >
          <AlertCircle
            className="w-4 h-4 shrink-0 text-[var(--status-conflict)]"
            strokeWidth={1.5}
          />
          <span className="min-w-0 truncate">{errorText}</span>
        </div>
      )}

      {sortedSchools.length === 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4">
          {Array.from({ length: 7 }).map((_, idx) => (
            <div
              key={idx}
              className="h-36 sm:h-44 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] animate-pulse"
            />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4">
          {sortedSchools.map((school, index) => {
            const isActive = activeSchoolSlug === school.slug && Boolean(schoolMeta);
            const isPending = pendingSlug === school.slug;
            const isBusy = Boolean(pendingSlug) || isLoadingSchool;
            const shortLabel = getFacultyShortLabel(school.slug);
            const subjectsCount = school.counts?.subjects ?? 0;
            const offeringsCount = school.counts?.offerings ?? 0;

            return (
              <motion.button
                key={school.slug}
                type="button"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  duration: 0.28,
                  delay: Math.min(index * 0.035, 0.22),
                  ease: [0.22, 1, 0.36, 1],
                }}
                whileHover={isBusy ? undefined : { y: -2 }}
                whileTap={isBusy ? undefined : { scale: 0.985 }}
                disabled={isBusy && !isPending}
                onClick={() => void handleSelectSchool(school)}
                aria-pressed={isActive}
                className={cn(
                  'group relative flex flex-col justify-between rounded-xl border p-3.5 sm:p-5 text-left transition-colors min-h-[140px] sm:min-h-[172px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-gold)] disabled:opacity-55 disabled:cursor-not-allowed cursor-pointer',
                  isActive || isPending
                    ? 'border-[var(--accent-gold)] bg-[var(--accent-gold-muted)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:border-[var(--text-muted)] hover:bg-[var(--bg-elevated)]'
                )}
              >
                {/* Top row: Huge standardized icon + active/loading indicator */}
                <div className="flex w-full items-start justify-between gap-2">
                  <div
                    className={cn(
                      'transition-colors',
                      isActive || isPending
                        ? 'text-[var(--accent-gold)]'
                        : 'text-[var(--text-secondary)] group-hover:text-[var(--accent-ivory)]'
                    )}
                  >
                    {isPending ? (
                      <Loader2
                        className="w-12 h-12 sm:w-14 sm:h-14 animate-spin"
                        strokeWidth={1.5}
                      />
                    ) : (
                      <FacultyIcon
                        slug={school.slug}
                        className="w-12 h-12 sm:w-14 sm:h-14"
                        strokeWidth={1.5}
                      />
                    )}
                  </div>

                  {isActive && !isPending && (
                    <span
                      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--accent-gold)]/60 bg-[var(--accent-gold)]/15 text-[var(--accent-gold)]"
                      title="Facultad activa"
                    >
                      <Check className="w-3.5 h-3.5" strokeWidth={2} />
                    </span>
                  )}
                </div>

                {/* Middle: Faculty short label + full name */}
                <div className="mt-3 min-w-0">
                  <div className="font-display text-lg sm:text-xl font-medium leading-tight text-[var(--text-primary)] truncate">
                    {shortLabel}
                  </div>
                  <div className="mt-0.5 text-[11px] sm:text-xs leading-snug text-[var(--text-secondary)] line-clamp-2">
                    {school.name}
                  </div>
                </div>

                {/* Bottom: Minimal count & live quota badges */}
                <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-[var(--border-hairline)]/80 pt-2">
                  <span className="font-mono text-[10px] sm:text-[11px] text-[var(--text-muted)]">
                    {formatCompactCount(subjectsCount)} mat. · {formatCompactCount(offeringsCount)} gpos.
                  </span>

                  {school.quota_realtime_supported && (
                    <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[var(--status-open)]">
                      <span
                        className="h-1.5 w-1.5 rounded-full bg-[var(--status-open)]"
                        aria-hidden="true"
                      />
                      Cupo en vivo
                    </span>
                  )}
                </div>
              </motion.button>
            );
          })}
        </div>
      )}
        </div>
      </div>

      <PhaseNavFooter
        onNext={onAdvance}
        nextLabel="Siguiente"
        nextDisabled={!activeSchoolSlug || !schoolMeta || isLoadingSchool || Boolean(pendingSlug)}
      />
    </section>
  );
};

export default Phase1Faculty;
