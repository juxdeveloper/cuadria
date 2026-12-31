import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { PhaseNavFooter } from './PhaseNavFooter';
import { InviteOnlyModal } from '@/components/ui/InviteOnlyModal';
import { isEmailWhitelisted, isRestrictedSubject } from '@/lib/whitelist';
import {
  AlertTriangle,
  Check,
  FlaskConical,
  GripVertical,
  Loader2,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { vaultClient, type SubjectWithLinks } from '@/lib/vaultClient';
import { FacultyIcon, getFacultyShortLabel } from '@/components/ui/FacultyIcon';
import { SUBJECT_PALETTE, cn } from '@/lib/utils';

export interface Phase3CoursesProps {
  onAdvance: () => void;
  onBack: () => void;
}

const TRASH_DROPZONE_ID = 'trash-dropzone';
const NEW_TIER_DROPZONE_ID = 'tier-new';

const collisionDetection: CollisionDetection = (args) => {
  const pointerCollisions = pointerWithin(args);
  if (pointerCollisions.length > 0) {
    const trashHit = pointerCollisions.find((c) => c.id === TRASH_DROPZONE_ID);
    if (trashHit) return [trashHit];
    return pointerCollisions;
  }
  return closestCenter(args);
};

interface CourseCardContentProps {
  subject: SubjectWithLinks | undefined;
  subjectId: string;
  colorHex: string;
  isOverlay?: boolean;
  onRemove?: () => void;
  dragHandleProps?: React.HTMLAttributes<HTMLButtonElement>;
}

const CourseCardContent: React.FC<CourseCardContentProps> = ({
  subject,
  subjectId,
  colorHex,
  isOverlay = false,
  onRemove,
  dragHandleProps,
}) => {
  const code = subject?.subject_code ?? subjectId;
  const name = subject?.name ?? 'Cargando materia…';
  const isLab = Boolean(subject?.is_lab);

  return (
    <div
      style={{ backgroundColor: colorHex }}
      className={cn(
        'flex items-center gap-2 rounded-lg px-3 py-2 text-[#18181b] border border-black/15 select-none transition-opacity',
        isOverlay ? 'shadow-xl ring-1 ring-black/25 scale-[1.02] cursor-grabbing' : ''
      )}
    >
      {dragHandleProps ? (
        <button
          type="button"
          {...dragHandleProps}
          aria-label={`Arrastrar para reordenar ${name}`}
          title="Arrastra desde aquí para reordenar"
          className="inline-flex h-7 w-6 -ml-1 shrink-0 items-center justify-center rounded-md text-[#18181b]/65 hover:bg-black/10 hover:text-[#18181b] touch-none cursor-grab active:cursor-grabbing focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-black/30"
        >
          <GripVertical className="w-4 h-4" strokeWidth={1.7} aria-hidden="true" />
        </button>
      ) : (
        <GripVertical
          className="w-3.5 h-3.5 shrink-0 text-[#18181b]/55"
          strokeWidth={1.5}
          aria-hidden="true"
        />
      )}

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="font-mono text-[10px] font-semibold tracking-tight text-[#18181b]/75">
            {code}
          </span>
          {isLab && (
            <span className="inline-flex items-center gap-0.5 rounded bg-black/10 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-[#18181b]">
              <FlaskConical className="w-2.5 h-2.5" strokeWidth={1.75} />
              Lab
            </span>
          )}
        </div>
        <p className="text-xs sm:text-[13px] font-semibold leading-snug text-[#18181b] truncate">
          {name}
        </p>
      </div>

      {onRemove && (
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          aria-label={`Quitar ${name}`}
          title="Quitar materia"
          className="shrink-0 rounded p-1 text-[#18181b]/65 hover:bg-black/12 hover:text-[#18181b] cursor-pointer"
        >
          <X className="w-3.5 h-3.5" strokeWidth={1.75} />
        </button>
      )}
    </div>
  );
};

interface SortableCourseBlockProps {
  subjectId: string;
  subject: SubjectWithLinks | undefined;
  colorHex: string;
  onRemove: (id: string) => void;
}

const SortableCourseBlock: React.FC<SortableCourseBlockProps> = ({
  subjectId,
  subject,
  colorHex,
  onRemove,
}) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: subjectId,
  });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        'rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-gold)]',
        isDragging ? 'opacity-30' : 'opacity-100'
      )}
    >
      <CourseCardContent
        subject={subject}
        subjectId={subjectId}
        colorHex={colorHex}
        onRemove={() => onRemove(subjectId)}
        dragHandleProps={{ ...attributes, ...listeners }}
      />
    </div>
  );
};

interface TierDropContainerProps {
  tierIndex: number;
  subjectIds: string[];
  isEmptyPlaceholder?: boolean;
  children: React.ReactNode;
}

const TierDropContainer: React.FC<TierDropContainerProps> = ({
  tierIndex,
  subjectIds,
  isEmptyPlaceholder = false,
  children,
}) => {
  const { setNodeRef, isOver } = useDroppable({ id: `tier-${tierIndex}` });

  return (
    <div
      ref={setNodeRef}
      className={cn(
        'rounded-xl border p-3 transition-colors',
        isOver
          ? 'border-[var(--accent-gold)] bg-[var(--accent-gold-muted)]'
          : isEmptyPlaceholder
          ? 'border-dashed border-[var(--border-hairline)] bg-[var(--bg-surface)]/60'
          : 'border-[var(--border-hairline)] bg-[var(--bg-surface)]'
      )}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-mono text-[11px] font-semibold text-[var(--accent-gold)]">
            Nivel {tierIndex + 1}
          </span>
          <span className="text-[11px] text-[var(--text-muted)] truncate">
            {tierIndex === 0 ? 'Máxima prioridad' : `Prioridad ${tierIndex + 1}`}
          </span>
          {subjectIds.length > 1 && (
            <span className="hidden sm:inline-flex rounded border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-[var(--text-muted)]">
              Empate
            </span>
          )}
        </div>
        <span className="font-mono text-[10px] text-[var(--text-muted)] shrink-0">
          {subjectIds.length} {subjectIds.length === 1 ? 'materia' : 'materias'}
        </span>
      </div>

      <SortableContext items={subjectIds} strategy={rectSortingStrategy}>
        {subjectIds.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">{children}</div>
        ) : (
          <div className="flex items-center justify-center rounded-lg border border-dashed border-[var(--border-hairline)] py-3 text-xs text-[var(--text-muted)]">
            Arrastra una materia aquí para crear este nivel
          </div>
        )}
      </SortableContext>
    </div>
  );
};

const NewTierDropZone: React.FC<{ onClick: () => void }> = ({ onClick }) => {
  const { setNodeRef, isOver } = useDroppable({ id: NEW_TIER_DROPZONE_ID });

  return (
    <button
      ref={setNodeRef}
      type="button"
      onClick={onClick}
      className={cn(
        'w-full flex items-center justify-center gap-2 rounded-xl border border-dashed py-2.5 text-xs font-medium transition-colors cursor-pointer',
        isOver
          ? 'border-[var(--accent-gold)] bg-[var(--accent-gold-muted)] text-[var(--text-primary)]'
          : 'border-[var(--border-hairline)] text-[var(--text-secondary)] hover:border-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]'
      )}
    >
      <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
      <span>Nuevo nivel</span>
    </button>
  );
};

const TrashDropZone: React.FC<{ isDraggingAny: boolean }> = ({ isDraggingAny }) => {
  const { setNodeRef, isOver } = useDroppable({ id: TRASH_DROPZONE_ID });

  return (
    <div
      ref={setNodeRef}
      className={cn(
        'flex lg:flex-col items-center justify-center gap-2 rounded-xl border px-3 py-2.5 lg:py-5 text-center transition-colors',
        isOver
          ? 'border-[var(--status-conflict)] bg-[var(--status-conflict)]/18 text-[var(--status-conflict)]'
          : isDraggingAny
          ? 'border-dashed border-[var(--status-conflict)]/70 bg-[var(--status-conflict)]/8 text-[var(--status-conflict)]'
          : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-muted)]'
      )}
    >
      <Trash2
        className={cn(
          'w-4 h-4 lg:w-6 lg:h-6 shrink-0 transition-transform',
          isOver ? 'scale-110' : ''
        )}
        strokeWidth={1.5}
      />
      <div className="min-w-0">
        <p
          className={cn(
            'text-xs font-medium leading-tight',
            isOver ? 'text-[var(--status-conflict)]' : ''
          )}
        >
          {isOver ? 'Suelta para quitar' : 'Papelera'}
        </p>
        <p className="hidden lg:block mt-1 text-[11px] opacity-80">
          {isOver ? 'Se eliminará de tus materias' : 'Arrastra aquí para quitar'}
        </p>
      </div>
    </div>
  );
};

export const Phase3Courses: React.FC<Phase3CoursesProps> = ({ onAdvance, onBack }) => {
  const activeSchoolSlug = useAppStore((s) => s.activeSchoolSlug);
  const schoolMeta = useAppStore((s) => s.schoolMeta);

  const activeCareerId = useAppStore((s) => s.activeCareerId);
  const activePlanId = useAppStore((s) => s.activePlanId);
  const activeSemester = useAppStore((s) => s.activeSemester);

  const selectedSubjectIds = useAppStore((s) => s.selectedSubjectIds);
  const subjectTiers = useAppStore((s) => s.subjectTiers);
  const subjectColors = useAppStore((s) => s.subjectColors);

  const addSubject = useAppStore((s) => s.addSubject);
  const removeSubject = useAppStore((s) => s.removeSubject);
  const clearSubjects = useAppStore((s) => s.clearSubjects);
  const setSubjectTiers = useAppStore((s) => s.setSubjectTiers);

  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SubjectWithLinks[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);

  const [selectedDetails, setSelectedDetails] = useState<Record<string, SubjectWithLinks>>({});
  const [missingLabDetails, setMissingLabDetails] = useState<Record<string, SubjectWithLinks>>({});
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [hasPendingEmptyTier, setHasPendingEmptyTier] = useState(false);
  const [dismissedPreloadBanner, setDismissedPreloadBanner] = useState(false);

  const searchContainerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  // Close search dropdown on outside click
  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(e.target as Node)
      ) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  // Load details for selected subjects
  useEffect(() => {
    if (!activeSchoolSlug || !schoolMeta || selectedSubjectIds.length === 0) {
      setSelectedDetails({});
      return;
    }
    let cancelled = false;
    vaultClient
      .getSubjectsByIds(selectedSubjectIds)
      .then((rows) => {
        if (cancelled) return;
        const map: Record<string, SubjectWithLinks> = {};
        for (const r of rows) {
          map[String(r.id)] = r;
        }
        setSelectedDetails(map);
      })
      .catch(() => {
        // Keep previous details on transient error
      });
    return () => {
      cancelled = true;
    };
  }, [activeSchoolSlug, schoolMeta, selectedSubjectIds]);

  // Fuzzy search
  useEffect(() => {
    if (!activeSchoolSlug || !schoolMeta) {
      setSearchResults([]);
      return;
    }
    let cancelled = false;
    setIsSearching(true);
    const timer = window.setTimeout(() => {
      vaultClient
        .searchSubjects(query.trim(), 15)
        .then((rows) => {
          if (!cancelled) setSearchResults(rows);
        })
        .catch(() => {
          if (!cancelled) setSearchResults([]);
        })
        .finally(() => {
          if (!cancelled) setIsSearching(false);
        });
    }, 100);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, activeSchoolSlug, schoolMeta]);

  const selectedSet = useMemo(
    () => new Set(selectedSubjectIds.map(String)),
    [selectedSubjectIds]
  );

  // Detect missing linked labs when a user removes a lab of an active theory course
  const missingLinkedLabs = useMemo(() => {
    const missing: Array<{ theoryId: string; theoryName: string; labId: string }> = [];
    const seenLabs = new Set<string>();
    for (const id of selectedSubjectIds) {
      const sub = selectedDetails[String(id)];
      if (!sub || sub.is_lab) continue;
      for (const rawLabId of sub.linkedLabIds ?? []) {
        const labId = String(rawLabId);
        if (!selectedSet.has(labId) && !seenLabs.has(labId)) {
          seenLabs.add(labId);
          missing.push({ theoryId: String(sub.id), theoryName: sub.name, labId });
        }
      }
    }
    return missing;
  }, [selectedSubjectIds, selectedDetails, selectedSet]);

  // Fetch names of missing linked labs so the warning is human-friendly
  useEffect(() => {
    if (missingLinkedLabs.length === 0) {
      setMissingLabDetails({});
      return;
    }
    let cancelled = false;
    const labIds = missingLinkedLabs.map((m) => m.labId);
    vaultClient
      .getSubjectsByIds(labIds)
      .then((rows) => {
        if (cancelled) return;
        const map: Record<string, SubjectWithLinks> = {};
        for (const r of rows) {
          map[String(r.id)] = r;
        }
        setMissingLabDetails(map);
      })
      .catch(() => {
        // Ignore transient lookup error
      });
    return () => {
      cancelled = true;
    };
  }, [missingLinkedLabs]);

  // Normalized priority tiers for rendering & DnD
  const baseTiers = useMemo(() => {
    const nonEmpty = subjectTiers
      .map((tier) => tier.map(String).filter((id) => selectedSet.has(id)))
      .filter((tier) => tier.length > 0);

    // Ensure every selectedSubjectId appears in some tier
    const placed = new Set(nonEmpty.flat());
    const unplaced = selectedSubjectIds.map(String).filter((id) => !placed.has(id));
    if (unplaced.length > 0) {
      if (nonEmpty.length === 0) nonEmpty.push(unplaced);
      else nonEmpty[nonEmpty.length - 1] = [...nonEmpty[nonEmpty.length - 1], ...unplaced];
    }

    return nonEmpty;
  }, [subjectTiers, selectedSubjectIds, selectedSet]);

  const userEmail = useAppStore((s) => s.userEmail);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [blockedSubjectName, setBlockedSubjectName] = useState<string | null>(null);

  const handleAddSubject = useCallback(
    (subject: SubjectWithLinks) => {
      if (isRestrictedSubject(activeSchoolSlug, subject) && !isEmailWhitelisted(userEmail)) {
        setBlockedSubjectName(subject.name ?? null);
        setInviteOpen(true);
        setDropdownOpen(false);
        return;
      }
      const id = String(subject.id);
      const linked = (subject.linkedLabIds ?? []).map(String);
      addSubject(id, linked);
      setQuery('');
      setDropdownOpen(false);
    },
    [activeSchoolSlug, userEmail, addSubject]
  );

  const handleReAddMissingLabs = () => {
    for (const item of missingLinkedLabs) {
      if (
        isRestrictedSubject(activeSchoolSlug, {
          id: item.labId,
        }) &&
        !isEmailWhitelisted(userEmail)
      ) {
        setBlockedSubjectName(`Laboratorio de ${item.theoryName}`);
        setInviteOpen(true);
        return;
      }
      addSubject(item.labId);
    }
  };

  const handleRemoveSubject = useCallback(
    (id: string) => {
      removeSubject(id);
    },
    [removeSubject]
  );

  const handleClearAll = () => {
    clearSubjects();
    setHasPendingEmptyTier(false);
  };

  const handleDragStart = (event: DragStartEvent) => {
    setActiveDragId(String(event.active.id));
  };

  const handleDragCancel = () => {
    setActiveDragId(null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    setActiveDragId(null);
    if (!over) return;

    const activeId = String(active.id);
    const overId = String(over.id);

    // Dropped onto Trash bin
    if (overId === TRASH_DROPZONE_ID) {
      removeSubject(activeId);
      return;
    }

    if (activeId === overId) return;

    // Work from normalized baseTiers copy
    const nextTiers = baseTiers.map((t) => [...t]);
    const fromTierIdx = nextTiers.findIndex((t) => t.includes(activeId));
    if (fromTierIdx === -1) return;
    const fromItemIdx = nextTiers[fromTierIdx].indexOf(activeId);

    // Dropped onto "+ Nuevo nivel" button
    if (overId === NEW_TIER_DROPZONE_ID) {
      nextTiers[fromTierIdx].splice(fromItemIdx, 1);
      nextTiers.push([activeId]);
      setSubjectTiers(nextTiers.filter((t) => t.length > 0));
      setHasPendingEmptyTier(false);
      return;
    }

    // Dropped onto a tier container
    if (overId.startsWith('tier-')) {
      const targetTierIdx = Number(overId.replace('tier-', ''));
      if (!Number.isInteger(targetTierIdx) || targetTierIdx < 0) return;

      if (targetTierIdx >= nextTiers.length) {
        // Dropped onto the pending empty tier at the bottom
        nextTiers[fromTierIdx].splice(fromItemIdx, 1);
        nextTiers.push([activeId]);
        setSubjectTiers(nextTiers.filter((t) => t.length > 0));
        setHasPendingEmptyTier(false);
        return;
      }

      if (targetTierIdx === fromTierIdx) return;

      nextTiers[fromTierIdx].splice(fromItemIdx, 1);
      nextTiers[targetTierIdx].push(activeId);
      setSubjectTiers(nextTiers.filter((t) => t.length > 0));
      return;
    }

    // Dropped onto another course block
    const toTierIdx = nextTiers.findIndex((t) => t.includes(overId));
    if (toTierIdx === -1) return;
    const toItemIdx = nextTiers[toTierIdx].indexOf(overId);

    if (fromTierIdx === toTierIdx) {
      nextTiers[fromTierIdx] = arrayMove(nextTiers[fromTierIdx], fromItemIdx, toItemIdx);
    } else {
      nextTiers[fromTierIdx].splice(fromItemIdx, 1);
      nextTiers[toTierIdx].splice(toItemIdx, 0, activeId);
    }
    setSubjectTiers(nextTiers.filter((t) => t.length > 0));
  };

  const getColorHex = (id: string): string => {
    const idx = subjectColors[String(id)] ?? 0;
    return SUBJECT_PALETTE[idx % SUBJECT_PALETTE.length].hex;
  };

  const activeSubject = activeDragId ? selectedDetails[activeDragId] : undefined;
  const hasAcademicPreload =
    !dismissedPreloadBanner &&
    selectedSubjectIds.length > 0 &&
    Boolean(activeCareerId || activePlanId || activeSemester);

  const labCount = useMemo(
    () => selectedSubjectIds.filter((id) => selectedDetails[String(id)]?.is_lab).length,
    [selectedSubjectIds, selectedDetails]
  );

  const shortLabel = getFacultyShortLabel(activeSchoolSlug);

  return (
    <section
      aria-label="Selección de materias y prioridades"
      className="flex flex-col h-full min-h-0 overflow-hidden"
    >
      <div className="flex flex-col flex-1 min-h-0 overflow-hidden max-w-6xl w-full mx-auto px-4 sm:px-6 py-3 gap-2.5 sm:gap-3">
      {/* Top Row: Title + Preload notice + Search */}
      <div className="shrink-0 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <h1 className="font-display text-xl sm:text-2xl font-medium text-[var(--accent-gold)] truncate">
              Materias y prioridad
            </h1>
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] shrink-0">
              <FacultyIcon
                slug={activeSchoolSlug}
                className="w-3 h-3 text-[var(--accent-gold)]"
                strokeWidth={1.5}
              />
              {shortLabel}
            </span>
          </div>

          {hasAcademicPreload && (
            <div className="flex items-center gap-2 rounded-full border border-[var(--accent-gold)]/35 bg-[var(--accent-gold-muted)] px-3 py-1 text-[11px] text-[var(--text-primary)]">
              <span className="truncate">
                Precargadas desde tus datos académicos
              </span>
              <button
                type="button"
                onClick={handleClearAll}
                className="font-semibold text-[var(--accent-gold)] hover:underline cursor-pointer shrink-0"
              >
                Limpiar
              </button>
              <button
                type="button"
                onClick={() => setDismissedPreloadBanner(true)}
                aria-label="Ocultar aviso"
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
              >
                <X className="w-3 h-3" strokeWidth={1.75} />
              </button>
            </div>
          )}
        </div>

        {/* Instant Fuzzy Search Input */}
        <div ref={searchContainerRef} className="relative z-30">
          <div className="relative flex items-center">
            <Search
              className="pointer-events-none absolute left-3.5 w-4 h-4 text-[var(--text-muted)]"
              strokeWidth={1.5}
            />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onFocus={() => setDropdownOpen(true)}
              onChange={(e) => {
                setQuery(e.target.value);
                setDropdownOpen(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setDropdownOpen(false);
                  searchInputRef.current?.blur();
                } else if (e.key === 'Enter' && searchResults.length > 0) {
                  const firstNew = searchResults.find((s) => !selectedSet.has(String(s.id)));
                  if (firstNew) {
                    e.preventDefault();
                    handleAddSubject(firstNew);
                  }
                }
              }}
              placeholder="Buscar materia por nombre o clave…"
              aria-label="Buscar materia"
              className="w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] pl-10 pr-10 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-gold)]"
            />
            <div className="absolute right-3 flex items-center gap-1">
              {isSearching && (
                <Loader2
                  className="w-3.5 h-3.5 animate-spin text-[var(--text-muted)]"
                  strokeWidth={1.5}
                />
              )}
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    searchInputRef.current?.focus();
                  }}
                  aria-label="Limpiar búsqueda"
                  className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" strokeWidth={1.75} />
                </button>
              )}
            </div>
          </div>

          {dropdownOpen && (
            <div
              role="listbox"
              aria-label="Resultados de materias"
              className="absolute left-0 right-0 top-full mt-1.5 max-h-64 overflow-y-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1.5 shadow-xl"
            >
              {searchResults.length === 0 ? (
                <p className="px-3 py-4 text-center text-xs text-[var(--text-muted)]">
                  {isSearching
                    ? 'Buscando materias…'
                    : 'No se encontraron materias con esa búsqueda.'}
                </p>
              ) : (
                searchResults.map((subject) => {
                  const id = String(subject.id);
                  const isAdded = selectedSet.has(id);
                  const linkedCount = subject.linkedLabIds?.length ?? 0;

                  return (
                    <button
                      key={id}
                      type="button"
                      role="option"
                      aria-selected={isAdded}
                      onClick={() => {
                        if (!isAdded) handleAddSubject(subject);
                      }}
                      disabled={isAdded}
                      className={cn(
                        'w-full flex items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition-colors',
                        isAdded
                          ? 'opacity-55 cursor-default'
                          : 'hover:bg-[var(--bg-surface)] cursor-pointer'
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] font-medium text-[var(--accent-gold)]">
                            {subject.subject_code}
                          </span>
                          {subject.is_lab && (
                            <span className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[9px] uppercase text-[var(--text-secondary)]">
                              <FlaskConical className="w-2.5 h-2.5" strokeWidth={1.5} />
                              Lab
                            </span>
                          )}
                          {!subject.is_lab && linkedCount > 0 && (
                            <span className="inline-flex items-center gap-1 rounded border border-[var(--status-warn)]/40 bg-[var(--status-warn)]/10 px-1.5 py-0.5 font-mono text-[9px] text-[var(--status-warn)]">
                              <FlaskConical className="w-2.5 h-2.5" strokeWidth={1.5} />
                              +{linkedCount} lab
                            </span>
                          )}
                        </div>
                        <p className="text-xs sm:text-sm font-medium text-[var(--text-primary)] truncate">
                          {subject.name}
                        </p>
                      </div>

                      <div className="shrink-0 flex items-center gap-2">
                        <span className="hidden sm:inline font-mono text-[10px] text-[var(--text-muted)]">
                          {subject.offeringCount} gpos.
                        </span>
                        {isAdded ? (
                          <span className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]">
                            <Check className="w-3 h-3 text-[var(--status-open)]" strokeWidth={2} />
                            Agregada
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-hairline)] px-2 py-0.5 text-[11px] text-[var(--text-primary)]">
                            <Plus className="w-3 h-3" strokeWidth={1.75} />
                            Agregar
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* Amber Warning for removed linked labs */}
        {missingLinkedLabs.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--status-warn)]/45 bg-[var(--status-warn)]/10 px-3 py-2 text-xs text-[var(--text-primary)]">
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle
                className="w-3.5 h-3.5 shrink-0 text-[var(--status-warn)]"
                strokeWidth={1.5}
              />
              <span className="truncate">
                {missingLinkedLabs.length === 1
                  ? `Falta el laboratorio vinculado: ${
                      missingLabDetails[missingLinkedLabs[0].labId]?.name ??
                      `de ${missingLinkedLabs[0].theoryName}`
                    }.`
                  : `Faltan ${missingLinkedLabs.length} laboratorios vinculados a tus materias.`}
              </span>
            </div>
            <button
              type="button"
              onClick={handleReAddMissingLabs}
              className="shrink-0 rounded-lg border border-[var(--status-warn)]/60 bg-[var(--bg-canvas)]/70 px-2.5 py-1 text-[11px] font-semibold text-[var(--status-warn)] hover:bg-[var(--status-warn)]/15 cursor-pointer"
            >
              {missingLinkedLabs.length === 1 ? 'Agregar lab' : 'Agregar labs'}
            </button>
          </div>
        )}
      </div>

      {/* Main Workspace: Priority Tiers + Trash / Summary Sidebar */}
      <DndContext
        sensors={sensors}
        collisionDetection={collisionDetection}
        onDragStart={handleDragStart}
        onDragCancel={handleDragCancel}
        onDragEnd={handleDragEnd}
      >
        <div className="flex-1 min-h-0 overflow-hidden flex flex-col lg:flex-row gap-3">
          {/* Tiers scroll area */}
          <div className="flex-1 min-h-0 overflow-y-auto pr-1 space-y-2.5">
            {selectedSubjectIds.length === 0 ? (
              <div className="flex h-full min-h-[180px] flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--border-hairline)] bg-[var(--bg-surface)]/50 p-6 text-center">
                <Search
                  className="mb-2.5 w-6 h-6 text-[var(--text-muted)]"
                  strokeWidth={1.5}
                />
                <p className="font-display text-lg font-medium text-[var(--text-primary)]">
                  Agrega tus materias del semestre
                </p>
                <p className="mt-1 max-w-sm text-xs text-[var(--text-secondary)]">
                  Usa el buscador de arriba para añadir materias. Después podrás ordenarlas por
                  prioridad arrastrándolas entre niveles.
                </p>
              </div>
            ) : (
              <>
                {baseTiers.map((tierIds, tierIdx) => (
                  <TierDropContainer
                    key={`tier-${tierIdx}`}
                    tierIndex={tierIdx}
                    subjectIds={tierIds}
                  >
                    {tierIds.map((id) => (
                      <SortableCourseBlock
                        key={id}
                        subjectId={id}
                        subject={selectedDetails[id]}
                        colorHex={getColorHex(id)}
                        onRemove={handleRemoveSubject}
                      />
                    ))}
                  </TierDropContainer>
                ))}

                {hasPendingEmptyTier && (
                  <TierDropContainer
                    key={`tier-${baseTiers.length}`}
                    tierIndex={baseTiers.length}
                    subjectIds={[]}
                    isEmptyPlaceholder
                  >
                    {null}
                  </TierDropContainer>
                )}

                <NewTierDropZone onClick={() => setHasPendingEmptyTier(true)} />
              </>
            )}
          </div>

          {/* Right Sidebar (desktop) / Compact Bottom Row (mobile) */}
          <aside className="shrink-0 lg:w-64 flex flex-col gap-2.5">
            <TrashDropZone isDraggingAny={Boolean(activeDragId)} />

            <div className="hidden lg:flex flex-col gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  Resumen
                </span>
                {selectedSubjectIds.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearAll}
                    className="text-[11px] text-[var(--text-muted)] hover:text-[var(--status-conflict)] cursor-pointer"
                  >
                    Limpiar
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5">
                  <div className="font-display text-2xl font-medium leading-none text-[var(--text-primary)]">
                    {selectedSubjectIds.length}
                  </div>
                  <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                    {selectedSubjectIds.length === 1 ? 'Materia' : 'Materias'}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5">
                  <div className="font-display text-2xl font-medium leading-none text-[var(--text-primary)]">
                    {baseTiers.length}
                  </div>
                  <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                    {baseTiers.length === 1 ? 'Nivel' : 'Niveles'}
                  </div>
                </div>
              </div>

              {labCount > 0 && (
                <p className="font-mono text-[11px] text-[var(--text-secondary)]">
                  Incluye {labCount} {labCount === 1 ? 'laboratorio' : 'laboratorios'}.
                </p>
              )}

              <p className="border-t border-[var(--border-hairline)] pt-2.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
                Las materias en el mismo nivel tienen igual prioridad. Arrastra cualquier bloque
                para reordenarlo.
              </p>
            </div>
          </aside>
        </div>

        <DragOverlay dropAnimation={null}>
          {activeDragId ? (
            <div className="w-60 max-w-[85vw]">
              <CourseCardContent
                subject={activeSubject}
                subjectId={activeDragId}
                colorHex={getColorHex(activeDragId)}
                isOverlay
              />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
      </div>

      <PhaseNavFooter
        onBack={onBack}
        backLabel="Anterior"
        onNext={onAdvance}
        nextLabel="Siguiente"
        nextDisabled={selectedSubjectIds.length === 0}
        extraRight={
          <span className="lg:hidden font-mono text-[11px] text-[var(--text-muted)]">
            {selectedSubjectIds.length} mat. · {baseTiers.length} niv.
          </span>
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

export default Phase3Courses;
