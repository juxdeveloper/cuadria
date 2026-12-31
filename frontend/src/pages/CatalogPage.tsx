import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowDown,
  ArrowDownAZ,
  ArrowDownWideNarrow,
  ArrowUp,
  Award,
  Ban,
  BookOpenCheck,
  CalendarCheck,
  Check,
  ChevronDown,
  ChevronUp,
  Gauge,
  Globe,
  MessageSquareText,
  Scale,
  Search,
  Sparkles,
  Star,
  ThumbsUp,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { useAppStore } from '@/store/useAppStore';
import {
  vaultClient,
  type ExtendedCatalogSortKey,
  type ProfessorSummaryRow,
  type SubjectWithLinks,
} from '@/lib/vaultClient';
import { SUBJECT_PALETTE, cn, formatFullInstructorName, formatScore } from '@/lib/utils';
import { DynamicStar } from '@/components/ui/DynamicStar';
import { FacultyIcon } from '@/components/ui/FacultyIcon';
import { ProfessorCompareModal } from '@/components/catalog/ProfessorCompareModal';
import { GlobalFooter } from '@/components/chrome/GlobalFooter';

const SORT_OPTIONS: Array<{
  value: ExtendedCatalogSortKey;
  label: string;
  icon: React.FC<{ className?: string; strokeWidth?: number }>;
}> = [
  { value: 'real_score', label: 'Score real (NPMLE)', icon: Star },
  { value: 'mp_score', label: 'MisProfesores (bruto)', icon: Globe },
  { value: 'mp_recommendation_pct', label: '% Recomendación MP', icon: ThumbsUp },
  { value: 'ai_global_score', label: 'IA Global', icon: Sparkles },
  { value: 'ai_professor_score', label: 'IA Calidad docente', icon: BookOpenCheck },
  { value: 'ai_difficulty_score', label: 'IA Facilidad de la clase', icon: Gauge },
  { value: 'mandatory_attendance_score', label: 'Asistencia obligatoria', icon: CalendarCheck },
  { value: 'rating_count', label: 'Cantidad de reseñas', icon: MessageSquareText },
  { value: 'cedula_year', label: 'Año de cédula SEP', icon: Award },
  { value: 'name', label: 'Nombre (A–Z)', icon: ArrowDownAZ },
];

export const CatalogPage: React.FC = () => {
  const navigate = useNavigate();
  const {
    activeSchoolSlug,
    schoolMeta,
    selectedSubjectIds,
    subjectColors,
    catalogFilters,
    catalogSortBy,
    catalogSortDir,
    generator,
    compareProfessorIds,
    setCatalogFilters,
    resetCatalogFilters,
    setCatalogSort,
    toggleForceInstructor,
    toggleBlockInstructor,
    toggleCompareProfessor,
    clearCompareProfessors,
    setCuadrixContext,
  } = useAppStore();

  const [subjects, setSubjects] = useState<SubjectWithLinks[]>([]);
  const [activeSubjectFilter, setActiveSubjectFilter] = useState<string | null>(null);
  const [rows, setRows] = useState<ProfessorSummaryRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const sortMenuRef = useRef<HTMLDivElement | null>(null);
  const [expandedRowId, setExpandedRowId] = useState<string | null>(null);

  useEffect(() => {
    if (!sortMenuOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (sortMenuRef.current && !sortMenuRef.current.contains(e.target as Node)) {
        setSortMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [sortMenuOpen]);
  const [hoveredRowId, setHoveredRowId] = useState<string | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const prevCompareLenRef = React.useRef(compareProfessorIds.length);

  // Auto-open comparison modal immediately when the 2nd professor is selected
  useEffect(() => {
    const prev = prevCompareLenRef.current;
    prevCompareLenRef.current = compareProfessorIds.length;
    if (prev < 2 && compareProfessorIds.length === 2) {
      setCompareOpen(true);
    }
  }, [compareProfessorIds.length]);

  // Load metadata for selected subjects (re-runs as soon as schoolMeta finishes loading!)
  useEffect(() => {
    if (!schoolMeta || selectedSubjectIds.length === 0) {
      setSubjects([]);
      if (selectedSubjectIds.length === 0) setActiveSubjectFilter(null);
      return;
    }
    let cancelled = false;
    vaultClient
      .getSubjectsByIds(selectedSubjectIds)
      .then((res) => {
        if (!cancelled) setSubjects(res);
      })
      .catch(() => {
        if (!cancelled) setSubjects([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedSubjectIds, activeSchoolSlug, schoolMeta]);

  // Scoped subject IDs for worker query
  const scopedSubjectIds = useMemo(() => {
    if (activeSubjectFilter && selectedSubjectIds.includes(activeSubjectFilter)) {
      return [activeSubjectFilter];
    }
    return selectedSubjectIds;
  }, [activeSubjectFilter, selectedSubjectIds]);

  // Fetch professors matching current subjects, filters, and sort (re-runs when schoolMeta loads!)
  useEffect(() => {
    if (!schoolMeta || scopedSubjectIds.length === 0) {
      setRows([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    vaultClient
      .getProfessorsForSubjects(scopedSubjectIds, {
        ...catalogFilters,
        sortBy: catalogSortBy,
        sortDir: catalogSortDir,
      })
      .then((data) => {
        if (!cancelled) setRows(data);
      })
      .catch(() => {
        if (!cancelled) setRows([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [scopedSubjectIds, catalogFilters, catalogSortBy, catalogSortDir, activeSchoolSlug, schoolMeta]);

  const subjectNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of subjects) {
      map.set(String(s.id), s.name);
    }
    return map;
  }, [subjects]);

  // Publish EXACT visible catalog state so Cuadrix answers strictly about what is on screen.
  // Guard by pathname so keep-alive CatalogPage NEVER overwrites Phase5Results context!
  useEffect(() => {
    if (!activeSchoolSlug) return;
    if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/app/catalogo')) return;
    const activeSubjectName = activeSubjectFilter
      ? subjectNameMap.get(activeSubjectFilter) ?? null
      : null;
    setCuadrixContext({
      route: '/app/catalogo',
      schoolSlug: activeSchoolSlug,
      subjectId: activeSubjectFilter,
      screenSnapshot: {
        activeSubjectId: activeSubjectFilter,
        activeSubjectName,
        scopedSubjectIds,
        visibleInstructorIds: rows.slice(0, 40).map((r) => r.instructorId),
        totalVisibleCount: rows.length,
        query: catalogFilters.query || undefined,
      },
    });
  }, [
    activeSchoolSlug,
    activeSubjectFilter,
    scopedSubjectIds,
    rows,
    subjectNameMap,
    catalogFilters.query,
    setCuadrixContext,
  ]);

  const handleCompareToggle = (id: string) => {
    const already = compareProfessorIds.includes(id);
    if (!already && compareProfessorIds.length >= 2) {
      toast.info('Solo puedes comparar hasta 2 profesores a la vez.');
      return;
    }
    toggleCompareProfessor(id);
  };

  if (selectedSubjectIds.length === 0) {
    return (
      <div className="mx-auto flex max-w-2xl flex-col items-center justify-center px-4 py-24 text-center">
        <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
          <FacultyIcon
            slug={activeSchoolSlug}
            className="h-6 w-6 text-[var(--accent-gold)]"
            strokeWidth={1.5}
          />
        </div>
        <h1 className="font-display text-3xl font-semibold text-[var(--text-primary)]">
          Catálogo de profesores
        </h1>
        <p className="mt-2 max-w-md text-sm text-[var(--text-secondary)]">
          El catálogo se filtra exclusivamente a las materias que elijas en el Generador para que
          compares solo a los docentes relevantes para tu semestre.
        </p>
        <button
          type="button"
          onClick={() => navigate('/app/generador/materias')}
          className="mt-6 rounded-lg bg-[var(--accent-ivory)] px-5 py-2.5 text-sm font-medium text-[var(--text-on-ivory)] hover:opacity-90"
        >
          Elegir mis materias
        </button>
      </div>
    );
  }

  return (
    <div className="mx-auto flex h-[calc(100dvh-92px)] max-w-7xl flex-col overflow-hidden px-4 pt-4 pb-2 sm:px-6 md:h-[calc(100dvh-56px)]">
      {/* Header */}
      <div className="mb-3 flex shrink-0 flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-semibold text-[#9BC5BD]">
            Catálogo de profesores
          </h1>
          <p className="mt-0.5 text-sm text-[var(--text-secondary)]">
            {loading ? 'Actualizando lista…' : `${rows.length} docentes encontrados`} en{' '}
            {selectedSubjectIds.length} materia{selectedSubjectIds.length === 1 ? '' : 's'}
          </p>
        </div>
      </div>

      {/* Color-coded subject pills */}
      <div className="mb-4 flex items-center gap-2 overflow-x-auto pb-1">
        <button
          type="button"
          onClick={() => setActiveSubjectFilter(null)}
          className={cn(
            'shrink-0 rounded-full border px-3 py-1 text-xs font-medium',
            activeSubjectFilter === null
              ? 'border-[var(--accent-ivory)] bg-[var(--accent-ivory)] text-[#18181b]'
              : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          )}
        >
          Todas ({selectedSubjectIds.length})
        </button>
        {selectedSubjectIds.map((id, idx) => {
          const palette = SUBJECT_PALETTE[(subjectColors[id] ?? idx) % SUBJECT_PALETTE.length];
          const isActive = activeSubjectFilter === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setActiveSubjectFilter(isActive ? null : id)}
              style={
                isActive
                  ? { backgroundColor: palette.hex, borderColor: palette.hex, color: '#18181b' }
                  : undefined
              }
              className={cn(
                'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium',
                isActive
                  ? 'font-semibold'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              )}
            >
              {!isActive && (
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: palette.hex }}
                />
              )}
              <span className="max-w-[200px] truncate">{subjectNameMap.get(id) ?? id}</span>
            </button>
          );
        })}
      </div>

      {/* Search + Sort bar */}
      <div className="mb-4 flex flex-col gap-2.5 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]"
            strokeWidth={1.5}
          />
          <input
            type="text"
            value={catalogFilters.query ?? ''}
            onChange={(e) => setCatalogFilters({ query: e.target.value })}
            placeholder="Buscar profesor por nombre…"
            className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] py-2 pl-9 pr-9 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-gold)] focus:outline-none"
          />
          {catalogFilters.query && (
            <button
              type="button"
              onClick={() => setCatalogFilters({ query: '' })}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              aria-label="Limpiar búsqueda"
            >
              <X className="h-4 w-4" strokeWidth={1.5} />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          {/* Embedded custom sort dropdown (no native OS select) with unique icons */}
          <div ref={sortMenuRef} className="relative flex-1 sm:flex-initial">
            {(() => {
              const activeOpt =
                SORT_OPTIONS.find((o) => o.value === catalogSortBy) ?? SORT_OPTIONS[0];
              const ActiveIcon = activeOpt.icon;
              return (
                <>
                  <button
                    type="button"
                    onClick={() => setSortMenuOpen((v) => !v)}
                    aria-haspopup="listbox"
                    aria-expanded={sortMenuOpen}
                    className={cn(
                      'inline-flex w-full sm:w-auto items-center justify-between gap-2 rounded-lg border bg-[var(--bg-surface)] px-3 py-2 text-xs font-medium text-[var(--text-primary)] transition-colors cursor-pointer',
                      sortMenuOpen
                        ? 'border-[var(--accent-gold)]'
                        : 'border-[var(--border-hairline)] hover:border-[var(--accent-gold)]/60'
                    )}
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <ArrowDownWideNarrow
                        className="h-3.5 w-3.5 shrink-0 text-[var(--accent-gold)]"
                        strokeWidth={1.75}
                      />
                      <span className="text-[var(--text-muted)] font-normal hidden sm:inline">
                        Ordenar:
                      </span>
                      <ActiveIcon
                        className="h-3.5 w-3.5 shrink-0 text-[var(--accent-gold)]"
                        strokeWidth={1.6}
                      />
                      <span className="truncate">{activeOpt.label}</span>
                    </span>
                    <ChevronDown
                      className={cn(
                        'h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150',
                        sortMenuOpen && 'rotate-180'
                      )}
                      strokeWidth={1.75}
                    />
                  </button>

                  <AnimatePresence>
                    {sortMenuOpen && (
                      <motion.div
                        role="listbox"
                        initial={{ opacity: 0, y: 4, scale: 0.98 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 2, scale: 0.98 }}
                        transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
                        className="absolute right-0 left-0 sm:left-auto sm:w-64 top-full mt-1.5 z-50 max-h-72 overflow-y-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1.5 shadow-2xl shadow-black/50 space-y-0.5"
                      >
                        {SORT_OPTIONS.map((opt) => {
                          const Icon = opt.icon;
                          const isSelected = opt.value === catalogSortBy;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              role="option"
                              aria-selected={isSelected}
                              onClick={() => {
                                setCatalogSort(opt.value, catalogSortDir);
                                setSortMenuOpen(false);
                              }}
                              className={cn(
                                'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors cursor-pointer',
                                isSelected
                                  ? 'bg-[var(--accent-gold-muted)] text-[var(--accent-gold)] font-semibold'
                                  : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface)]'
                              )}
                            >
                              <span className="inline-flex items-center gap-2 min-w-0">
                                <Icon
                                  className={cn(
                                    'h-3.5 w-3.5 shrink-0',
                                    isSelected
                                      ? 'text-[var(--accent-gold)]'
                                      : 'text-[var(--text-secondary)]'
                                  )}
                                  strokeWidth={1.65}
                                />
                                <span className="truncate">{opt.label}</span>
                              </span>
                              {isSelected && (
                                <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
                              )}
                            </button>
                          );
                        })}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </>
              );
            })()}
          </div>
          <button
            type="button"
            onClick={() =>
              setCatalogSort(catalogSortBy, catalogSortDir === 'desc' ? 'asc' : 'desc')
            }
            className="inline-flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            title={catalogSortDir === 'desc' ? 'Descendente (clic para invertir)' : 'Ascendente (clic para invertir)'}
            aria-label="Invertir orden"
          >
            {catalogSortDir === 'desc' ? (
              <ArrowDown className="h-4 w-4" strokeWidth={1.5} />
            ) : (
              <ArrowUp className="h-4 w-4" strokeWidth={1.5} />
            )}
          </button>
        </div>
      </div>

      {/* Responsive 3x3 grid (1-col mobile list, 2-col tablet, 3-col desktop) */}
      <div className="min-h-0 flex-1 overflow-y-auto pb-16">
        {!loading && rows.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-8 text-center">
            <p className="font-display text-lg text-[var(--text-primary)]">
              Sin profesores con estos filtros
            </p>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              Prueba limpiando los filtros o ampliando la búsqueda.
            </p>
            <button
              type="button"
              onClick={resetCatalogFilters}
              className="mt-4 rounded-lg border border-[var(--border-hairline)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]"
            >
              Limpiar filtros
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {rows.map((row) => {
              const isForced = generator.whitelistInstructorIds.includes(row.instructorId);
              const isBlocked = generator.blacklistInstructorIds.includes(row.instructorId);
              const isCompared = compareProfessorIds.includes(row.instructorId);
              const isExpanded = expandedRowId === row.instructorId;
              const barColor = (val: number | null | undefined) =>
                val === null || val === undefined
                  ? 'bg-[var(--border-hairline)]'
                  : val >= 8
                    ? 'bg-[var(--status-open)]'
                    : val >= 6
                      ? 'bg-[var(--accent-gold)]'
                      : 'bg-[var(--status-conflict)]';
              const barWidth = (val: number | null | undefined) =>
                val === null || val === undefined
                  ? '0%'
                  : `${Math.max(4, Math.min(100, (val / 10) * 100))}%`;

              return (
                <article
                  key={row.instructorId}
                  className={cn(
                    'group flex h-full flex-col rounded-2xl border bg-[var(--bg-surface)] p-3 transition-all duration-150 hover:border-[var(--accent-gold)]/55 hover:bg-[var(--bg-elevated)]/55',
                    isForced
                      ? 'border-[var(--status-open)]/45'
                      : isBlocked
                        ? 'border-[var(--status-conflict)]/40 opacity-85'
                        : isCompared
                          ? 'border-[var(--accent-gold)]/70'
                          : 'border-[var(--border-hairline)]'
                  )}
                  onMouseEnter={() => setHoveredRowId(row.instructorId)}
                  onMouseLeave={() => setHoveredRowId(null)}
                >
                  {/* Top row: name + inline meta on left, star on right */}
                  <div className="flex items-center justify-between gap-2.5">
                    <div className="min-w-0 flex-1">
                      <Link
                        to={`/app/profesor/${row.instructorId}`}
                        className="line-clamp-2 font-display text-[15.5px] sm:text-base font-semibold leading-snug text-[var(--text-primary)] group-hover:text-[var(--accent-gold)] transition-colors"
                      >
                        {formatFullInstructorName(row.fullName)}
                      </Link>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10.5px] text-[var(--text-muted)]">
                        <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                          {row.ratingCount} res.
                        </span>
                        {row.cedulaYear && (
                          <span className="inline-flex items-center gap-0.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/60 px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--text-secondary)]">
                            <Award className="h-2.5 w-2.5 text-[var(--accent-gold)]" strokeWidth={1.6} />
                            SEP {row.cedulaYear}
                          </span>
                        )}
                        {row.isHelper && (
                          <span className="rounded-full border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/60 px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--text-secondary)]">
                            Ayudante
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="shrink-0">
                      <DynamicStar score={row.realScore} size="sm" />
                    </div>
                  </div>

                  {/* Compact visual metrics strip with mini progress bars */}
                  <div className="mt-2.5 grid grid-cols-2 gap-2.5 rounded-xl border border-[var(--border-hairline)]/80 bg-[var(--bg-canvas)]/55 px-2.5 py-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-baseline justify-between gap-1">
                        <span className="truncate text-[10px] font-medium text-[var(--text-muted)]">
                          Calidad
                        </span>
                        <span className="font-mono text-xs font-bold tabular-nums text-[var(--text-primary)]">
                          {formatScore(row.aiProfessorScore)}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                        <div
                          className={cn('h-full rounded-full transition-all', barColor(row.aiProfessorScore))}
                          style={{ width: barWidth(row.aiProfessorScore) }}
                        />
                      </div>
                    </div>
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-baseline justify-between gap-1">
                        <span className="truncate text-[10px] font-medium text-[var(--text-muted)]">
                          Facilidad
                        </span>
                        <span className="font-mono text-xs font-bold tabular-nums text-[var(--text-primary)]">
                          {formatScore(row.aiDifficultyScore)}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                        <div
                          className={cn('h-full rounded-full transition-all', barColor(row.aiDifficultyScore))}
                          style={{ width: barWidth(row.aiDifficultyScore) }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Compact action bar pinned cleanly to bottom */}
                  <div className="mt-auto flex items-center gap-1.5 pt-2.5">
                    <button
                      type="button"
                      onClick={() => toggleForceInstructor(row.instructorId)}
                      className={cn(
                        'inline-flex flex-1 items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-colors',
                        isForced
                          ? 'border-[var(--status-open)] bg-[var(--status-open)]/15 text-[var(--status-open)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]/40 text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      )}
                    >
                      <Check className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                      <span className="truncate">{isForced ? 'Forzado' : 'Forzar'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleBlockInstructor(row.instructorId)}
                      className={cn(
                        'inline-flex flex-1 items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-colors',
                        isBlocked
                          ? 'border-[var(--status-conflict)] bg-[var(--status-conflict)]/15 text-[var(--status-conflict)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]/40 text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      )}
                    >
                      <Ban className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                      <span className="truncate">{isBlocked ? 'Bloqueado' : 'Bloquear'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCompareToggle(row.instructorId)}
                      className={cn(
                        'inline-flex flex-1 items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-colors',
                        isCompared
                          ? 'border-[var(--accent-gold)] bg-[var(--accent-gold-muted)] text-[var(--accent-gold)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]/40 text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      )}
                    >
                      <Scale className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                      <span className="truncate">{isCompared ? 'Elegido' : 'Comparar'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedRowId(isExpanded ? null : row.instructorId)
                      }
                      className="inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/40 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      title="Vista rápida"
                      aria-label="Vista rápida"
                    >
                      {isExpanded ? (
                        <ChevronUp className="h-3.5 w-3.5" strokeWidth={1.75} />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.75} />
                      )}
                    </button>
                  </div>

                  {/* Quick preview (inline inside card when expanded) */}
                  {isExpanded && (
                    <div className="mt-2.5 space-y-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2.5 text-[11px]">
                      {row.cedulaProfession && (
                        <div>
                          <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Formación (SEP)
                          </p>
                          <p className="text-[var(--text-primary)]">{row.cedulaProfession}</p>
                        </div>
                      )}
                      {row.top3Pros.length > 0 && (
                        <div>
                          <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--status-open)]">
                            Ventajas
                          </p>
                          <ul className="space-y-0.5 text-[var(--text-secondary)]">
                            {row.top3Pros.slice(0, 3).map((pro, i) => (
                              <li key={i}>• {pro}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {row.top3Cons.length > 0 && (
                        <div>
                          <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--status-conflict)]">
                            Desventajas
                          </p>
                          <ul className="space-y-0.5 text-[var(--text-secondary)]">
                            {row.top3Cons.slice(0, 3).map((con, i) => (
                              <li key={i}>• {con}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
        <GlobalFooter className="mt-8 pb-6 md:pb-4" />
      </div>

      {/* Floating desktop hover preview — rendered outside virtualized rows so text never overlaps */}
      {(() => {
        if (!hoveredRowId || expandedRowId === hoveredRowId) return null;
        const hRow = rows.find((r) => r.instructorId === hoveredRowId);
        if (!hRow) return null;
        return (
          <div className="pointer-events-none fixed bottom-16 right-4 z-50 hidden w-[420px] max-w-[calc(100vw-2rem)] rounded-xl border border-[var(--accent-gold)]/40 bg-[var(--bg-elevated)] p-3.5 text-xs shadow-xl lg:block">
            <div className="mb-2 flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-1.5">
              <span className="truncate font-display text-sm font-semibold text-[var(--text-primary)]">
                {hRow.fullName}
              </span>
              <span className="shrink-0 font-mono text-[11px] font-semibold text-[var(--accent-gold)]">
                NPMLE {formatScore(hRow.realScore)}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--status-open)]">
                  Top ventajas
                </p>
                {hRow.top3Pros.length > 0 ? (
                  <ul className="space-y-1 text-[11px] leading-snug text-[var(--text-secondary)]">
                    {hRow.top3Pros.slice(0, 3).map((pro, i) => (
                      <li key={i}>• {pro}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[11px] text-[var(--text-muted)]">Sin resumen disponible</p>
                )}
              </div>
              <div>
                <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--status-conflict)]">
                  Top desventajas
                </p>
                {hRow.top3Cons.length > 0 ? (
                  <ul className="space-y-1 text-[11px] leading-snug text-[var(--text-secondary)]">
                    {hRow.top3Cons.slice(0, 3).map((con, i) => (
                      <li key={i}>• {con}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[11px] text-[var(--text-muted)]">Sin resumen disponible</p>
                )}
              </div>
            </div>
            {hRow.cedulaProfession && (
              <p className="mt-2 truncate border-t border-[var(--border-hairline)] pt-1.5 text-[11px] text-[var(--text-muted)]">
                SEP: {hRow.cedulaProfession}
                {hRow.cedulaInstitution ? ` · ${hRow.cedulaInstitution}` : ''}
              </p>
            )}
          </div>
        );
      })()}

      {/* Floating bottom compare tray (discreet & low on mobile) */}
      {compareProfessorIds.length > 0 && (
        <div className="fixed bottom-1.5 md:bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2.5 rounded-full border border-[var(--accent-gold)]/50 bg-[var(--bg-elevated)]/95 px-3.5 py-1.5 md:px-4 md:py-2.5 shadow-lg">
          <Scale className="h-4 w-4 text-[var(--accent-gold)]" strokeWidth={1.5} />
          <span className="text-xs font-medium text-[var(--text-primary)] whitespace-nowrap">
            {compareProfessorIds.length} / 2 seleccionados
          </span>
          <button
            type="button"
            onClick={() => setCompareOpen(true)}
            className="rounded-full bg-[var(--accent-ivory)] px-3 py-1 text-xs font-semibold text-[#18181b] hover:opacity-90"
          >
            Comparar ahora
          </button>
          <button
            type="button"
            onClick={clearCompareProfessors}
            className="rounded-full p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            aria-label="Vaciar comparador"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.5} />
          </button>
        </div>
      )}

      <ProfessorCompareModal
        open={compareOpen}
        onClose={() => {
          setCompareOpen(false);
          clearCompareProfessors();
        }}
        instructorIds={compareProfessorIds}
        onRemoveProfessor={toggleCompareProfessor}
      />
    </div>
  );
};
