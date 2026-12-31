import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { AnimatePresence, motion } from 'motion/react';
import {
  Ban,
  Bookmark,
  Check,
  Clock,
  GripVertical,
  Layers,
  Moon,
  Pencil,
  Search,
  SlidersHorizontal,
  Sun,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { PhaseNavFooter } from './PhaseNavFooter';
import { useAppStore } from '@/store/useAppStore';
import {
  vaultClient,
  type OfferingSummaryRow,
  type ProfessorSummaryRow,
  type SubjectWithLinks,
} from '@/lib/vaultClient';
import {
  SUBJECT_PALETTE,
  cn,
  formatInterval,
  formatScore,
  getSchoolShortName,
} from '@/lib/utils';

export interface Phase4OptionsProps {
  onGenerate: () => void;
  onBack: () => void;
}

const DAY_SHORT_LABELS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'] as const;

type LimitPreviewKind = 'maxBlocks' | 'minClasses' | 'freeBlocks';

function isSlotDisabled(
  disabledRanges: Array<[number, number]>,
  startMin: number,
  endMin: number
): boolean {
  return disabledRanges.some(([s, e]) => s < endMin && e > startMin);
}

function mergeRanges(ranges: Array<[number, number]>): Array<[number, number]> {
  if (ranges.length <= 1) return ranges;
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = out[out.length - 1];
    const curr = sorted[i];
    if (curr[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], curr[1]);
    } else {
      out.push([curr[0], curr[1]]);
    }
  }
  return out;
}

function setSlotDisabled(
  disabledRangesByDay: Array<Array<[number, number]>>,
  day: number,
  startMin: number,
  endMin: number,
  disable: boolean
): Array<Array<[number, number]>> {
  const next = disabledRangesByDay.map((d) => d.map((r) => [r[0], r[1]] as [number, number]));
  while (next.length < 6) next.push([]);
  const current = next[day] ?? [];
  if (disable) {
    next[day] = mergeRanges([...current, [startMin, endMin]]);
  } else {
    const updated: Array<[number, number]> = [];
    for (const [s, e] of current) {
      if (e <= startMin || s >= endMin) {
        updated.push([s, e]);
      } else {
        if (s < startMin) updated.push([s, startMin]);
        if (e > endMin) updated.push([endMin, e]);
      }
    }
    next[day] = updated;
  }
  return next;
}

/** Official isometric Cuadrix cube SVG matching header, navbar & widget */
const CuadrixMiniIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    viewBox="0 0 48 48"
    className={cn('w-6 h-6 sm:w-8 sm:h-8 shrink-0', className)}
    fill="none"
    aria-hidden="true"
  >
    <polygon
      points="24,5 41,14 24,23 7,14"
      fill="rgba(255, 169, 77, 0.42)"
      stroke="var(--cuadrix-orange-edge)"
      strokeWidth="1.5"
      strokeLinejoin="round"
    />
    <polygon
      points="7,14 24,23 24,42 7,33"
      fill="rgba(255, 169, 77, 0.28)"
      stroke="var(--cuadrix-orange-edge)"
      strokeWidth="1.5"
      strokeLinejoin="round"
    />
    <polygon
      points="41,14 24,23 24,42 41,33"
      fill="rgba(255, 169, 77, 0.38)"
      stroke="var(--cuadrix-orange-edge)"
      strokeWidth="1.5"
      strokeLinejoin="round"
    />
    <rect
      x="13"
      y="16.5"
      width="22"
      height="19"
      rx="4"
      fill="rgba(255, 169, 77, 0.82)"
      stroke="var(--cuadrix-orange-edge)"
      strokeWidth="1.3"
    />
    <rect x="18.2" y="22.8" width="3.6" height="5.6" rx="1.8" fill="var(--cuadrix-eye)" />
    <rect x="26.2" y="22.8" width="3.6" height="5.6" rx="1.8" fill="var(--cuadrix-eye)" />
  </svg>
);

/**
 * Intuitive visual preview popup for daily limits.
 * Rendered via Portal on mobile so ancestor transforms in the sliding generator
 * viewport never break `position: fixed` or clip it behind overflow-hidden.
 */
const DailyLimitPreviewPopup: React.FC<{
  kind: LimitPreviewKind;
  value: number | null;
  onClose: () => void;
}> = ({ kind, value, onClose }) => {
  const displayVal = value ?? (kind === 'maxBlocks' ? 6 : kind === 'minClasses' ? 2 : 1);
  const [isMobile, setIsMobile] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < 640
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 639px)');
    const sync = () => setIsMobile(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    const t = window.setTimeout(onClose, 2200);
    return () => window.clearTimeout(t);
  }, [kind, value, onClose]);

  const title =
    kind === 'maxBlocks'
      ? value === null
        ? 'Clases máximas: sin límite'
        : `Máximo ${displayVal} ${displayVal === 1 ? 'clase' : 'clases'} por día`
      : kind === 'minClasses'
        ? value === null || value === 0
          ? 'Mínimo de clases: 0 (días libres permitidos)'
          : `Al menos ${displayVal} ${displayVal === 1 ? 'clase' : 'clases'} por día`
        : value === null
          ? 'Huecos libres: sin límite'
          : `Máximo ${displayVal} ${displayVal === 1 ? 'hueco' : 'huecos'} entre clases`;

  const subtitle =
    kind === 'maxBlocks'
      ? value === null
        ? 'Puedes tener tantas clases como permita tu horario.'
        : 'Cada día tendrá como tope esta cantidad de clases.'
      : kind === 'minClasses'
        ? value === null || value === 0
          ? 'Puede haber días con 0 clases (días completamente libres).'
          : 'Descarta días con menos clases que este mínimo.'
        : value === null
          ? 'Se permite cualquier cantidad de huecos entre clases.'
          : value === 0
            ? 'Clases seguidas sin horas muertas intermedias.'
            : 'Limita los espacios vacíos entre tu primera y última clase.';

  const card = (
    <motion.div
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: 'auto' }}
      exit={{ opacity: 0, height: 0 }}
      transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
      role="status"
      aria-live="polite"
      className="overflow-hidden"
    >
      <div className="mt-2.5 rounded-xl border border-[var(--accent-gold)]/45 bg-[var(--bg-elevated)] p-3">
        <div className="mb-2 min-w-0">
          <p className="text-xs font-semibold text-[var(--accent-gold)]">{title}</p>
          <p className="mt-0.5 text-[11px] leading-snug text-[var(--text-secondary)]">{subtitle}</p>
        </div>

        {/* Clear horizontal day timeline diagram */}
        <div className="flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2.5 overflow-hidden">
          {kind === 'freeBlocks' ? (
            <>
              <span className="inline-flex h-7 px-2.5 items-center justify-center rounded-md bg-[var(--subject-2-sage)] text-[10px] font-semibold text-[#18181b] shrink-0">
                Clase
              </span>
              {value === 0 ? (
                <span className="font-mono text-[10px] font-semibold text-[var(--status-open)] px-1">
                  Sin hueco
                </span>
              ) : value === null ? (
                <>
                  {[0, 1].map((i) => (
                    <motion.span
                      key={`free-inf-${i}`}
                      initial={{ scale: 0.7, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      transition={{ duration: 0.16, delay: i * 0.04 }}
                      className="inline-flex h-7 min-w-[26px] flex-1 max-w-[38px] items-center justify-center rounded-md border border-dashed border-[var(--accent-gold)]/75 bg-[var(--accent-gold-muted)] font-mono text-[9px] text-[var(--accent-gold)]"
                    >
                      libre
                    </motion.span>
                  ))}
                  <motion.span
                    key="free-inf-symbol"
                    initial={{ scale: 0.7, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={{ duration: 0.18, delay: 0.08 }}
                    className="inline-flex h-7 min-w-[30px] flex-1 max-w-[42px] items-center justify-center rounded-md border border-dashed border-[var(--accent-gold)] bg-[var(--accent-gold-muted)] font-mono text-sm font-bold leading-none text-[var(--accent-gold)]"
                  >
                    ∞
                  </motion.span>
                </>
              ) : (
                Array.from({ length: Math.min(5, Math.max(1, value)) }).map((_, i) => (
                  <motion.span
                    key={`${kind}-${value}-${i}`}
                    initial={{ scale: 0.7, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={{ duration: 0.16, delay: i * 0.04 }}
                    className="inline-flex h-7 min-w-[26px] flex-1 max-w-[38px] items-center justify-center rounded-md border border-dashed border-[var(--accent-gold)]/75 bg-[var(--accent-gold-muted)] font-mono text-[9px] text-[var(--accent-gold)]"
                  >
                    libre
                  </motion.span>
                ))
              )}
              <span className="inline-flex h-7 px-2.5 items-center justify-center rounded-md bg-[var(--subject-3-slate)] text-[10px] font-semibold text-[#18181b] shrink-0">
                Clase
              </span>
            </>
          ) : kind === 'minClasses' && (value === null || value === 0) ? (
            <motion.span
              key="min-zero-ghost"
              initial={{ opacity: 0, scale: 0.94 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.18 }}
              className="inline-flex h-7 w-full max-w-[160px] items-center justify-center rounded-md border border-dashed border-[var(--text-muted)]/60 bg-transparent px-3 font-mono text-[10.5px] font-medium text-[var(--text-muted)]"
            >
              Sin clases
            </motion.span>
          ) : kind === 'maxBlocks' && value === null ? (
            <>
              {[0, 1, 2, 3].map((i) => (
                <motion.span
                  key={`max-inf-${i}`}
                  initial={{ scaleY: 0.3, opacity: 0 }}
                  animate={{ scaleY: 1, opacity: 1 }}
                  transition={{ duration: 0.16, delay: i * 0.035 }}
                  className="inline-flex h-7 flex-1 max-w-[40px] origin-bottom items-center justify-center rounded-md bg-[var(--accent-gold)]/85 font-mono text-[10px] font-semibold tabular-nums text-[#18181b]"
                >
                  {i + 1}
                </motion.span>
              ))}
              <motion.span
                key="max-inf-symbol"
                initial={{ scaleY: 0.3, opacity: 0 }}
                animate={{ scaleY: 1, opacity: 1 }}
                transition={{ duration: 0.18, delay: 0.14 }}
                className="inline-flex h-7 flex-1 max-w-[44px] origin-bottom items-center justify-center rounded-md border border-dashed border-[var(--accent-gold)] bg-[var(--accent-gold-muted)] font-mono text-sm font-bold leading-none text-[var(--accent-gold)]"
              >
                ∞
              </motion.span>
            </>
          ) : (
            Array.from({ length: Math.min(8, Math.max(1, displayVal)) }).map((_, i) => (
              <motion.span
                key={`${kind}-${value}-${i}`}
                initial={{ scaleY: 0.3, opacity: 0 }}
                animate={{ scaleY: 1, opacity: 1 }}
                transition={{ duration: 0.16, delay: i * 0.035 }}
                className={cn(
                  'inline-flex h-7 flex-1 max-w-[40px] origin-bottom items-center justify-center rounded-md font-mono text-[10px] font-semibold tabular-nums',
                  kind === 'maxBlocks'
                    ? 'bg-[var(--accent-gold)]/85 text-[#18181b]'
                    : 'bg-[var(--status-open)]/85 text-[#18181b]'
                )}
              >
                {i + 1}
              </motion.span>
            ))
          )}
        </div>
      </div>
    </motion.div>
  );

  void isMobile;
  return card;
};

interface SortableManualProfCardProps {
  prof: ProfessorSummaryRow;
  rank: number;
  isForced: boolean;
  isBlocked: boolean;
  onToggleForce: () => void;
  onToggleBlock: () => void;
}

const SortableManualProfCard: React.FC<SortableManualProfCardProps> = ({
  prof,
  rank,
  isForced,
  isBlocked,
  onToggleForce,
  onToggleBlock,
}) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: prof.instructorId,
    disabled: isForced || isBlocked,
  });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const canDrag = !isForced && !isBlocked;

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        'flex items-center justify-between gap-2 rounded-lg border px-2 sm:px-2.5 py-2 text-xs select-none',
        isDragging && 'border-[var(--accent-gold)] bg-[var(--bg-elevated)] z-20 shadow-lg',
        isForced &&
          'border-[var(--status-open)]/60 bg-[var(--status-open)]/10 text-[var(--text-primary)]',
        isBlocked &&
          'border-[var(--status-conflict)]/50 bg-[var(--status-conflict)]/10 text-[var(--status-conflict)] opacity-85',
        !isForced &&
          !isBlocked &&
          !isDragging &&
          'border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:border-[var(--text-muted)]'
      )}
    >
      <div className="flex items-center gap-1.5 min-w-0 flex-1">
        {/* Drag ONLY from the dots handle so vertical scrolling on mobile never collides */}
        <button
          type="button"
          disabled={!canDrag}
          aria-label={`Arrastrar para reordenar a ${prof.fullName}`}
          title={canDrag ? 'Arrastra para reordenar' : undefined}
          {...(canDrag ? { ...attributes, ...listeners } : {})}
          className={cn(
            'inline-flex h-7 w-6 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)]',
            canDrag
              ? 'cursor-grab active:cursor-grabbing touch-none hover:bg-[var(--bg-elevated)] hover:text-[var(--accent-gold)]'
              : 'opacity-25 cursor-not-allowed'
          )}
        >
          <GripVertical className="w-4 h-4" strokeWidth={1.7} />
        </button>
        <span
          className={cn(
            'font-mono text-[11px] w-4 text-right shrink-0 tabular-nums',
            isForced
              ? 'text-[var(--status-open)] font-semibold'
              : isBlocked
                ? 'text-[var(--status-conflict)]'
                : 'text-[var(--accent-gold)]'
          )}
        >
          {isForced ? '★' : isBlocked ? '—' : `${rank}.`}
        </span>
        <span
          className={cn(
            'line-clamp-2 sm:truncate leading-tight font-medium min-w-0 flex-1',
            isBlocked ? 'line-through text-[var(--status-conflict)]' : 'text-[var(--text-primary)]'
          )}
        >
          {prof.fullName}
        </span>
        <span
          className={cn(
            'font-mono text-[11px] shrink-0 tabular-nums',
            isBlocked ? 'text-[var(--status-conflict)]/70' : 'text-[var(--text-secondary)]'
          )}
        >
          {formatScore(prof.realScore)}
        </span>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={onToggleBlock}
          aria-label={isBlocked ? `Desbloquear ${prof.fullName}` : `Bloquear ${prof.fullName}`}
          className={cn(
            'inline-flex h-7 w-7 sm:h-auto sm:w-auto items-center justify-center gap-1 rounded-md border sm:px-2 sm:py-1 text-[10px] font-medium whitespace-nowrap cursor-pointer',
            isBlocked
              ? 'border-[var(--status-conflict)] bg-[var(--status-conflict)]/20 text-[var(--status-conflict)]'
              : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          )}
          title="Bloquear profesor"
        >
          <Ban className="w-3.5 h-3.5 sm:w-3 sm:h-3" strokeWidth={1.6} />
          <span className="hidden sm:inline">Bloquear</span>
        </button>
        <button
          type="button"
          onClick={onToggleForce}
          aria-label={isForced ? `Quitar forzado ${prof.fullName}` : `Forzar ${prof.fullName}`}
          className={cn(
            'inline-flex h-7 w-7 sm:h-auto sm:w-auto items-center justify-center gap-1 rounded-md border sm:px-2 sm:py-1 text-[10px] font-medium whitespace-nowrap cursor-pointer',
            isForced
              ? 'border-[var(--status-open)] bg-[var(--status-open)]/20 text-[var(--status-open)]'
              : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          )}
          title="Forzar profesor"
        >
          <Check className="w-3.5 h-3.5 sm:w-3 sm:h-3" strokeWidth={1.6} />
          <span className="hidden sm:inline">Forzar</span>
        </button>
      </div>
    </div>
  );
};

export const Phase4Options: React.FC<Phase4OptionsProps> = ({ onGenerate, onBack }) => {
  const activeSchoolSlug = useAppStore((s) => s.activeSchoolSlug);
  const schoolMeta = useAppStore((s) => s.schoolMeta);
  const selectedSubjectIds = useAppStore((s) => s.selectedSubjectIds);
  const subjectColors = useAppStore((s) => s.subjectColors);

  const generator = useAppStore((s) => s.generator);
  const updateGenerator = useAppStore((s) => s.updateGenerator);
  const setCuadrixWeightStep = useAppStore((s) => s.setCuadrixWeightStep);
  const toggleForceInstructor = useAppStore((s) => s.toggleForceInstructor);
  const toggleBlockInstructor = useAppStore((s) => s.toggleBlockInstructor);
  const toggleForceGroup = useAppStore((s) => s.toggleForceGroup);
  const toggleBlockGroup = useAppStore((s) => s.toggleBlockGroup);
  const setManualRanking = useAppStore((s) => s.setManualRanking);

  const savePreset = useAppStore((s) => s.savePreset);
  const renamePreset = useAppStore((s) => s.renamePreset);
  const recordHistorySettings = useAppStore((s) => s.recordHistorySettings);

  // Inline Save Settings state
  const [savedPresetId, setSavedPresetId] = useState<string | null>(null);
  const [presetNameInput, setPresetNameInput] = useState('');
  const [editingPresetName, setEditingPresetName] = useState(false);

  // Loaded data
  const [subjectsMap, setSubjectsMap] = useState<Record<string, SubjectWithLinks>>({});
  const [allProfsWorstToBest, setAllProfsWorstToBest] = useState<ProfessorSummaryRow[]>([]);
  const [allOfferings, setAllOfferings] = useState<OfferingSummaryRow[]>([]);
  const [profSearch, setProfSearch] = useState('');
  const [groupSearch, setGroupSearch] = useState('');
  const [activeRankSubjectId, setActiveRankSubjectId] = useState<string | null>(null);

  // Grid drag state (mouse only — touch scrolls natively and toggles on click/tap)
  const isPaintingRef = useRef(false);
  const paintDisableRef = useRef(false);
  const lastPaintedKeyRef = useRef<string | null>(null);
  const pointerDownPaintedKeyRef = useRef<string | null>(null);

  // Interactive popups / help tooltips
  const [activePreview, setActivePreview] = useState<LimitPreviewKind | null>(null);
  const [openHelpId, setOpenHelpId] = useState<string | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  // Stop grid painting globally
  useEffect(() => {
    const stop = () => {
      isPaintingRef.current = false;
      lastPaintedKeyRef.current = null;
    };
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    return () => {
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
  }, []);

  // Load selected subjects, professors (worst→best), and offerings (re-run as soon as schoolMeta finishes loading!)
  useEffect(() => {
    if (!schoolMeta || selectedSubjectIds.length === 0) return;
    let cancelled = false;
    Promise.all([
      vaultClient.getSubjectsByIds(selectedSubjectIds),
      vaultClient.getProfessorsForSubjectsWorstToBest(selectedSubjectIds),
      vaultClient.getOfferingsForSubjects(selectedSubjectIds),
    ]).then(([subjects, profs, offerings]) => {
      if (cancelled) return;
      const map: Record<string, SubjectWithLinks> = {};
      for (const s of subjects) map[String(s.id)] = s;
      setSubjectsMap(map);
      setActiveRankSubjectId((prev) =>
        prev && selectedSubjectIds.includes(prev) ? prev : selectedSubjectIds[0]
      );

      // Guarantee strict worst -> best by NPMLE, unrated always at bottom
      const sortedWorstToBest = [...profs].sort((a, b) => {
        const aRated = typeof a.realScore === 'number' && Number.isFinite(a.realScore);
        const bRated = typeof b.realScore === 'number' && Number.isFinite(b.realScore);
        if (aRated && !bRated) return -1;
        if (!aRated && bRated) return 1;
        if (aRated && bRated && a.realScore !== b.realScore) {
          return (a.realScore as number) - (b.realScore as number);
        }
        return a.fullName.localeCompare(b.fullName, 'es-MX');
      });
      setAllProfsWorstToBest(sortedWorstToBest);
      setAllOfferings(offerings);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedSubjectIds, activeSchoolSlug, schoolMeta]);

  // Dynamic schedule grid strictly from schoolMeta
  const minMin = schoolMeta?.minMinute ?? 420;
  const maxMin = schoolMeta?.maxMinute ?? 1320;
  const blockMin = Math.max(30, schoolMeta?.blockMinutes ?? 60);

  const timeSlots = useMemo(() => {
    const out: Array<{ start: number; end: number }> = [];
    for (let m = minMin; m < maxMin; m += blockMin) {
      out.push({ start: m, end: Math.min(maxMin, m + blockMin) });
    }
    return out;
  }, [minMin, maxMin, blockMin]);

  const availableDays = useMemo(() => {
    const raw = schoolMeta?.availableDays;
    if (Array.isArray(raw) && raw.length > 0) return raw;
    return [0, 1, 2, 3, 4, 5];
  }, [schoolMeta]);

  const maxBlocksPossible = Math.max(1, timeSlots.length);

  // Grid painting handlers (mouse + touch via elementFromPoint)
  const applyPaint = useCallback(
    (day: number, start: number, end: number, disable: boolean) => {
      const key = `${day}:${start}:${end}`;
      if (lastPaintedKeyRef.current === key) return;
      lastPaintedKeyRef.current = key;
      const currRanges = useAppStore.getState().generator.disabledRangesByDay;
      updateGenerator({
        disabledRangesByDay: setSlotDisabled(currRanges, day, start, end, disable),
      });
    },
    [updateGenerator]
  );

  const handleCellPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    day: number,
    start: number,
    end: number
  ) => {
    // Never hijack touch scrolling — touch devices toggle cleanly on click/tap
    if (e.pointerType === 'touch') return;
    e.preventDefault();
    const disabled = isSlotDisabled(generator.disabledRangesByDay[day] ?? [], start, end);
    const shouldDisable = !disabled;
    isPaintingRef.current = true;
    paintDisableRef.current = shouldDisable;
    lastPaintedKeyRef.current = null;
    pointerDownPaintedKeyRef.current = `${day}:${start}:${end}`;
    applyPaint(day, start, end, shouldDisable);
  };

  const handleCellClick = (
    day: number,
    start: number,
    end: number
  ) => {
    const key = `${day}:${start}:${end}`;
    // Skip duplicate toggle when mouse pointerDown already painted this exact cell
    if (pointerDownPaintedKeyRef.current === key) {
      pointerDownPaintedKeyRef.current = null;
      return;
    }
    pointerDownPaintedKeyRef.current = null;
    const disabled = isSlotDisabled(generator.disabledRangesByDay[day] ?? [], start, end);
    applyPaint(day, start, end, !disabled);
  };

  const handleGridPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isPaintingRef.current) return;
    const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
    const cell = el?.closest('[data-grid-cell="true"]') as HTMLElement | null;
    if (!cell) return;
    const day = Number(cell.dataset.day);
    const start = Number(cell.dataset.start);
    const end = Number(cell.dataset.end);
    if (!Number.isFinite(day) || !Number.isFinite(start) || !Number.isFinite(end)) return;
    applyPaint(day, start, end, paintDisableRef.current);
  };

  // Column & Row inversion
  const invertDayColumn = (dayIdx: number) => {
    let next = generator.disabledRangesByDay.map((d) =>
      d.map((r) => [r[0], r[1]] as [number, number])
    );
    for (const slot of timeSlots) {
      const disabled = isSlotDisabled(next[dayIdx] ?? [], slot.start, slot.end);
      next = setSlotDisabled(next, dayIdx, slot.start, slot.end, !disabled);
    }
    updateGenerator({ disabledRangesByDay: next });
  };

  const invertTimeRow = (start: number, end: number) => {
    let next = generator.disabledRangesByDay.map((d) =>
      d.map((r) => [r[0], r[1]] as [number, number])
    );
    for (const dayIdx of availableDays) {
      const disabled = isSlotDisabled(next[dayIdx] ?? [], start, end);
      next = setSlotDisabled(next, dayIdx, start, end, !disabled);
    }
    updateGenerator({ disabledRangesByDay: next });
  };

  const applyGridQuickAction = (action: 'all' | 'none' | 'morning' | 'afternoon') => {
    if (action === 'all') {
      updateGenerator({ disabledRangesByDay: [[], [], [], [], [], []] });
      return;
    }
    if (action === 'none') {
      updateGenerator({
        disabledRangesByDay: [0, 1, 2, 3, 4, 5].map(() => [[minMin, maxMin]]),
      });
      return;
    }
    const count = Math.max(1, Math.round(timeSlots.length * 0.4));
    if (action === 'morning') {
      const cutoff = timeSlots[Math.min(count - 1, timeSlots.length - 1)]?.end ?? maxMin;
      updateGenerator({
        disabledRangesByDay: [0, 1, 2, 3, 4, 5].map(() =>
          cutoff < maxMin ? [[cutoff, maxMin]] : []
        ),
      });
      return;
    }
    // afternoon: activate latest 40%
    const startIdx = Math.max(0, timeSlots.length - count);
    const cutoff = timeSlots[startIdx]?.start ?? minMin;
    updateGenerator({
      disabledRangesByDay: [0, 1, 2, 3, 4, 5].map(() =>
        cutoff > minMin ? [[minMin, cutoff]] : []
      ),
    });
  };

  // Filtered lists for Block/Force panels (forced & blocked ALWAYS pinned to top)
  const filteredProfs = useMemo(() => {
    const q = profSearch.trim().toLowerCase();
    const base = q
      ? allProfsWorstToBest.filter((p) => p.fullName.toLowerCase().includes(q))
      : allProfsWorstToBest;
    const forcedSet = new Set(generator.whitelistInstructorIds);
    const blockedSet = new Set(generator.blacklistInstructorIds);
    const forced = base.filter((p) => forcedSet.has(p.instructorId));
    const blocked = base.filter((p) => !forcedSet.has(p.instructorId) && blockedSet.has(p.instructorId));
    const rest = base.filter((p) => !forcedSet.has(p.instructorId) && !blockedSet.has(p.instructorId));
    return [...forced, ...blocked, ...rest];
  }, [allProfsWorstToBest, profSearch, generator.whitelistInstructorIds, generator.blacklistInstructorIds]);

  const filteredOfferings = useMemo(() => {
    const q = groupSearch.trim().toLowerCase();
    const base = q
      ? allOfferings.filter(
          (o) =>
            o.groupCode.toLowerCase().includes(q) ||
            o.subjectName.toLowerCase().includes(q) ||
            (o.primaryInstructorName ?? '').toLowerCase().includes(q)
        )
      : allOfferings;
    const forcedSet = new Set(generator.whitelistGroupCodes);
    const blockedSet = new Set(generator.blacklistGroupCodes);
    const keyOf = (o: (typeof allOfferings)[number]) =>
      `${o.subjectId}:${o.groupCode.trim().toUpperCase()}`;
    const forced = base.filter((o) => forcedSet.has(keyOf(o)));
    const blocked = base.filter((o) => !forcedSet.has(keyOf(o)) && blockedSet.has(keyOf(o)));
    const rest = base.filter((o) => !forcedSet.has(keyOf(o)) && !blockedSet.has(keyOf(o)));
    return [...forced, ...blocked, ...rest];
  }, [allOfferings, groupSearch, generator.whitelistGroupCodes, generator.blacklistGroupCodes]);

  // Cuadrix weight step (0..4) — graduated intensity on both sides (including 1/4 & 3/4)
  const weightStep = Math.round(
    Math.max(0, Math.min(10, generator.systemWeight)) / 2.5
  ) as 0 | 1 | 2 | 3 | 4;

  const [isAdjustingWeight, setIsAdjustingWeight] = useState(false);

  const manualOpacityByStep = [1, 0.92, 0.9, 0.56, 0.28] as const;
  const cuadrixOpacityByStep = [0.28, 0.56, 0.9, 0.92, 1] as const;
  const manualOpacity = manualOpacityByStep[weightStep];
  const cuadrixOpacity = cuadrixOpacityByStep[weightStep];
  const manualActive = weightStep <= 3;
  const cuadrixActive = weightStep >= 1;

  // Ordered professors for manual ranking (forced top, neutral custom/best→worst, blocked bottom)
  const getOrderedManualProfs = useCallback(
    (subjectId: string): ProfessorSummaryRow[] => {
      const list = allProfsWorstToBest.filter((p) =>
        p.subjectIds.some((sid) => String(sid) === String(subjectId))
      );
      const forcedSet = new Set(generator.whitelistInstructorIds);
      const blockedSet = new Set(generator.blacklistInstructorIds);

      const forced = list.filter((p) => forcedSet.has(p.instructorId));
      const blocked = list.filter((p) => blockedSet.has(p.instructorId));
      const neutralBase = list
        .filter((p) => !forcedSet.has(p.instructorId) && !blockedSet.has(p.instructorId))
        .sort((a, b) => {
          const aRated = typeof a.realScore === 'number' && Number.isFinite(a.realScore);
          const bRated = typeof b.realScore === 'number' && Number.isFinite(b.realScore);
          if (aRated && !bRated) return -1;
          if (!aRated && bRated) return 1;
          if (aRated && bRated && a.realScore !== b.realScore) {
            return (b.realScore as number) - (a.realScore as number);
          }
          return a.fullName.localeCompare(b.fullName, 'es-MX');
        });

      const customOrder = generator.manualRankings[subjectId];
      let neutralOrdered = neutralBase;
      if (customOrder && customOrder.length > 0) {
        const map = new Map(neutralBase.map((p) => [p.instructorId, p]));
        const next: ProfessorSummaryRow[] = [];
        for (const id of customOrder) {
          const found = map.get(id);
          if (found) {
            next.push(found);
            map.delete(id);
          }
        }
        for (const rest of map.values()) next.push(rest);
        neutralOrdered = next;
      }

      return [...forced, ...neutralOrdered, ...blocked];
    },
    [
      allProfsWorstToBest,
      generator.whitelistInstructorIds,
      generator.blacklistInstructorIds,
      generator.manualRankings,
    ]
  );

  const activeManualList = useMemo(
    () => (activeRankSubjectId ? getOrderedManualProfs(activeRankSubjectId) : []),
    [activeRankSubjectId, getOrderedManualProfs]
  );

  const handleRankDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id || !activeRankSubjectId) return;
    const forcedSet = new Set(generator.whitelistInstructorIds);
    const blockedSet = new Set(generator.blacklistInstructorIds);
    const neutralIds = activeManualList
      .filter((p) => !forcedSet.has(p.instructorId) && !blockedSet.has(p.instructorId))
      .map((p) => p.instructorId);

    const oldIdx = neutralIds.indexOf(String(active.id));
    const newIdx = neutralIds.indexOf(String(over.id));
    if (oldIdx === -1 || newIdx === -1) return;
    setManualRanking(activeRankSubjectId, arrayMove(neutralIds, oldIdx, newIdx));
  };

  // Inline Save Settings handler
  const handleSaveSettings = () => {
    const shortSchool = activeSchoolSlug ? getSchoolShortName(activeSchoolSlug) : 'Cuadria';
    const count = selectedSubjectIds.length;
    const defaultName = `Ajustes ${shortSchool} · ${count} ${count === 1 ? 'materia' : 'materias'}`;
    if (!savedPresetId) {
      const preset = savePreset(defaultName, activeSchoolSlug ?? undefined);
      setSavedPresetId(preset.id);
      setPresetNameInput(preset.name);
      setEditingPresetName(true);
      toast.success('Ajustes guardados en Colecciones → Ajustes.');
    } else {
      setEditingPresetName(true);
    }
  };

  const commitPresetRename = () => {
    if (!savedPresetId) return;
    const trimmed = presetNameInput.trim();
    if (trimmed) {
      renamePreset(savedPresetId, trimmed);
      setPresetNameInput(trimmed);
      toast.success(`Renombrado a "${trimmed}".`);
    }
    setEditingPresetName(false);
  };

  const handleGenerateClick = () => {
    recordHistorySettings();
    onGenerate();
  };

  const showHelpers = Boolean(schoolMeta?.hasHelpers);
  const showQuota = Boolean(schoolMeta?.hasQuotaData);

  return (
    <div className="h-full min-h-0 flex flex-col overflow-hidden">
      <div className="flex-1 min-h-0 flex flex-col max-w-6xl w-full mx-auto px-3 sm:px-6 pt-3">
      {/* Compact Sticky Phase Header (no outer micro-scroll) */}
      <div className="shrink-0 flex items-center justify-between gap-3 pb-3 border-b border-[var(--border-hairline)]">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="min-w-0">
            <h1 className="font-display text-xl sm:text-2xl font-medium leading-tight text-[var(--accent-gold)] truncate">
              Ajustes del horario
            </h1>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {/* Inline Save Settings Button + Editable Name */}
          {savedPresetId && editingPresetName ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                commitPresetRename();
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--accent-gold)] bg-[var(--bg-elevated)] px-2 py-1"
            >
              <Bookmark
                className="w-3.5 h-3.5 text-[var(--accent-gold)] fill-[var(--accent-gold)] shrink-0"
                strokeWidth={1.5}
              />
              <input
                type="text"
                autoFocus
                value={presetNameInput}
                onChange={(e) => setPresetNameInput(e.target.value)}
                onBlur={commitPresetRename}
                aria-label="Nombre de los ajustes"
                className="w-28 sm:w-52 bg-transparent text-xs text-[var(--text-primary)] focus:outline-none"
              />
              <button
                type="submit"
                className="p-0.5 text-[var(--accent-gold)] hover:opacity-80"
                aria-label="Guardar nombre"
              >
                <Check className="w-3.5 h-3.5" strokeWidth={2} />
              </button>
            </form>
          ) : savedPresetId ? (
            <button
              type="button"
              onClick={() => setEditingPresetName(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent-gold)]/60 bg-[var(--accent-gold-muted)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] max-w-[155px] sm:max-w-[230px]"
              title="Clic para renombrar"
            >
              <Bookmark
                className="w-3.5 h-3.5 text-[var(--accent-gold)] fill-[var(--accent-gold)] shrink-0"
                strokeWidth={1.5}
              />
              <span className="truncate">{presetNameInput}</span>
              <Pencil className="w-3 h-3 text-[var(--accent-gold)] shrink-0" strokeWidth={1.5} />
            </button>
          ) : (
            <button
              type="button"
              onClick={handleSaveSettings}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent-gold)]"
            >
              <Bookmark className="w-3.5 h-3.5 text-[var(--accent-gold)]" strokeWidth={1.5} />
              <span>Guardar ajustes</span>
            </button>
          )}
        </div>
      </div>

      {/* Internal Scroll Container (fits tightly inside viewport) */}
      <div
        className="flex-1 min-h-0 overflow-y-auto py-3 sm:py-4 pb-6 space-y-3.5 sm:space-y-5 pr-0.5"
        onScroll={() => {
          if (openHelpId) setOpenHelpId(null);
        }}
        onClick={() => {
          if (openHelpId) setOpenHelpId(null);
        }}
      >
        {/* 1. Block / Force Professors & Groups */}
        <section className="grid gap-3.5 sm:gap-4 lg:grid-cols-2">
          {/* Professors: worst -> best NPMLE, NO score shown */}
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3 sm:p-4 flex flex-col gap-2.5 sm:gap-3 min-h-0">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Users className="w-4 h-4 text-[var(--accent-gold)] shrink-0" strokeWidth={1.5} />
                <h2 className="text-sm font-semibold text-[var(--text-primary)] truncate">
                  Bloquear o forzar profesores
                </h2>
              </div>
            </div>

            <div className="relative">
              <Search
                className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-muted)]"
                strokeWidth={1.5}
              />
              <input
                type="text"
                value={profSearch}
                onChange={(e) => setProfSearch(e.target.value)}
                placeholder="Buscar profesor..."
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] pl-8 pr-3 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-gold)]"
              />
            </div>

            <div className="max-h-60 overflow-y-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] divide-y divide-[var(--border-hairline)]">
              {filteredProfs.length === 0 ? (
                <p className="py-6 text-center text-xs text-[var(--text-muted)]">
                  Sin profesores para mostrar.
                </p>
              ) : (
                filteredProfs.map((p) => {
                  const forced = generator.whitelistInstructorIds.includes(p.instructorId);
                  const blocked = generator.blacklistInstructorIds.includes(p.instructorId);
                  return (
                    <div
                      key={p.instructorId}
                      className={cn(
                        'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2.5 sm:px-3 py-2 text-xs',
                        blocked && 'bg-[var(--status-conflict)]/8',
                        forced && 'bg-[var(--status-open)]/8'
                      )}
                    >
                      <span
                        className={cn(
                          'line-clamp-2 leading-tight font-medium',
                          blocked
                            ? 'line-through text-[var(--status-conflict)]'
                            : 'text-[var(--text-primary)]'
                        )}
                      >
                        {p.fullName}
                      </span>
                      <div className="flex items-center gap-1.5 justify-end shrink-0">
                        <button
                          type="button"
                          onClick={() => toggleBlockInstructor(p.instructorId)}
                          aria-label={blocked ? `Desbloquear ${p.fullName}` : `Bloquear ${p.fullName}`}
                          title="Bloquear"
                          className={cn(
                            'inline-flex h-8 w-8 sm:h-auto sm:w-[82px] items-center justify-center gap-1 rounded-md border sm:px-2 sm:py-1 text-[11px] font-medium whitespace-nowrap cursor-pointer',
                            blocked
                              ? 'border-[var(--status-conflict)] bg-[var(--status-conflict)]/18 text-[var(--status-conflict)]'
                              : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          )}
                        >
                          <Ban className="w-3.5 h-3.5 sm:w-3 sm:h-3 shrink-0" strokeWidth={1.75} />
                          <span className="hidden sm:inline">Bloquear</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleForceInstructor(p.instructorId)}
                          aria-label={forced ? `Quitar forzado ${p.fullName}` : `Forzar ${p.fullName}`}
                          title="Forzar"
                          className={cn(
                            'inline-flex h-8 w-8 sm:h-auto sm:w-[72px] items-center justify-center gap-1 rounded-md border sm:px-2 sm:py-1 text-[11px] font-medium whitespace-nowrap cursor-pointer',
                            forced
                              ? 'border-[var(--status-open)] bg-[var(--status-open)]/18 text-[var(--status-open)]'
                              : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          )}
                        >
                          <Check className="w-3.5 h-3.5 sm:w-3 sm:h-3 shrink-0" strokeWidth={1.75} />
                          <span className="hidden sm:inline">Forzar</span>
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Groups: group code + course name, smaller prof name underneath */}
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3 sm:p-4 flex flex-col gap-2.5 sm:gap-3 min-h-0">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Layers className="w-4 h-4 text-[var(--accent-gold)] shrink-0" strokeWidth={1.5} />
                <h2 className="text-sm font-semibold text-[var(--text-primary)] truncate">
                  Forzar o bloquear grupos
                </h2>
              </div>
            </div>

            <div className="relative">
              <Search
                className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-muted)]"
                strokeWidth={1.5}
              />
              <input
                type="text"
                value={groupSearch}
                onChange={(e) => setGroupSearch(e.target.value)}
                placeholder="Buscar grupo, materia o profesor..."
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] pl-8 pr-3 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-gold)]"
              />
            </div>

            <div className="max-h-60 overflow-y-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] divide-y divide-[var(--border-hairline)]">
              {filteredOfferings.length === 0 ? (
                <p className="py-6 text-center text-xs text-[var(--text-muted)]">
                  Sin grupos disponibles para tus materias.
                </p>
              ) : (
                filteredOfferings.map((o) => {
                  const codeNorm = o.groupCode.trim().toUpperCase();
                  const groupKey = `${o.subjectId}:${codeNorm}`;
                  const forced = generator.whitelistGroupCodes.includes(groupKey);
                  const blocked = generator.blacklistGroupCodes.includes(groupKey);
                  return (
                    <div
                      key={o.offeringId}
                      className={cn(
                        'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:gap-3 px-2.5 sm:px-3 py-2 text-xs',
                        blocked && 'bg-[var(--status-conflict)]/8',
                        forced && 'bg-[var(--status-open)]/8'
                      )}
                    >
                      <div className="min-w-0">
                        <div className="flex items-start gap-1.5 min-w-0">
                          <span className="font-mono font-semibold text-[var(--accent-gold)] shrink-0 tabular-nums">
                            {o.groupCode}
                          </span>
                          <span
                            className={cn(
                              'line-clamp-2 leading-tight font-medium',
                              blocked
                                ? 'line-through text-[var(--status-conflict)]'
                                : 'text-[var(--text-primary)]'
                            )}
                          >
                            {o.subjectName}
                          </span>
                        </div>
                        <p className="text-[11px] text-[var(--text-muted)] line-clamp-1 mt-0.5">
                          {o.primaryInstructorName ?? 'Sin profesor asignado'}
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5 justify-end shrink-0">
                        <button
                          type="button"
                          onClick={() => toggleBlockGroup(groupKey)}
                          aria-label={blocked ? `Desbloquear grupo ${o.groupCode}` : `Bloquear grupo ${o.groupCode}`}
                          title="Bloquear"
                          className={cn(
                            'inline-flex h-8 w-8 sm:h-auto sm:w-[82px] items-center justify-center gap-1 rounded-md border sm:px-2 sm:py-1 text-[11px] font-medium whitespace-nowrap cursor-pointer',
                            blocked
                              ? 'border-[var(--status-conflict)] bg-[var(--status-conflict)]/18 text-[var(--status-conflict)]'
                              : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          )}
                        >
                          <Ban className="w-3.5 h-3.5 sm:w-3 sm:h-3 shrink-0" strokeWidth={1.75} />
                          <span className="hidden sm:inline">Bloquear</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleForceGroup(groupKey)}
                          aria-label={forced ? `Quitar forzado grupo ${o.groupCode}` : `Forzar grupo ${o.groupCode}`}
                          title="Forzar"
                          className={cn(
                            'inline-flex h-8 w-8 sm:h-auto sm:w-[72px] items-center justify-center gap-1 rounded-md border sm:px-2 sm:py-1 text-[11px] font-medium whitespace-nowrap cursor-pointer',
                            forced
                              ? 'border-[var(--status-open)] bg-[var(--status-open)]/18 text-[var(--status-open)]'
                              : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          )}
                        >
                          <Check className="w-3.5 h-3.5 sm:w-3 sm:h-3 shrink-0" strokeWidth={1.75} />
                          <span className="hidden sm:inline">Forzar</span>
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </section>

        {/* 2. Allowed Schedule Grid (strictly from schoolMeta, NO Vista fina) */}
        <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3 sm:p-4 space-y-2.5 sm:space-y-3">
          <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2.5 sm:gap-3">
            <div className="flex items-start gap-2">
              <Clock className="w-4 h-4 text-[var(--accent-gold)] shrink-0 mt-0.5" strokeWidth={1.5} />
              <div>
                <h2 className="text-sm font-semibold text-[var(--text-primary)] leading-tight">
                  Horario permitido
                </h2>
                <p className="text-[11px] text-[var(--text-secondary)]">
                  <span className="sm:hidden">
                    Toca un bloque para activar/desactivar, o un día/hora para invertir.
                  </span>
                  <span className="hidden sm:inline">
                    Arrastra para marcar bloques o haz clic en un día u hora para invertir la columna o fila.
                  </span>
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => applyGridQuickAction('all')}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--status-open)] cursor-pointer"
              >
                <Check className="w-3.5 h-3.5 text-[var(--status-open)] shrink-0" strokeWidth={1.5} />
                <span>Activar todo</span>
              </button>
              <button
                type="button"
                onClick={() => applyGridQuickAction('none')}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--status-conflict)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5 text-[var(--status-conflict)] shrink-0" strokeWidth={1.5} />
                <span>Desactivar todo</span>
              </button>
              <button
                type="button"
                onClick={() => applyGridQuickAction('morning')}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent-gold)] cursor-pointer"
              >
                <Sun className="w-3.5 h-3.5 text-[var(--accent-gold)] shrink-0" strokeWidth={1.5} />
                <span>Matutino</span>
              </button>
              <button
                type="button"
                onClick={() => applyGridQuickAction('afternoon')}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent-gold)] cursor-pointer"
              >
                <Moon className="w-3.5 h-3.5 text-[var(--subject-3-slate)] shrink-0" strokeWidth={1.5} />
                <span>Vespertino</span>
              </button>
            </div>
          </div>

          <div className="w-full sm:overflow-x-auto select-none">
            <div
              className="w-full sm:min-w-[540px] rounded-lg border border-[var(--border-hairline)] overflow-hidden"
              onPointerMove={handleGridPointerMove}
            >
              <div
                className="grid gap-px bg-[var(--border-hairline)]"
                style={{
                  gridTemplateColumns: `max-content repeat(${availableDays.length}, minmax(0, 1fr))`,
                }}
              >
                <div className="bg-[var(--bg-elevated)] px-2 sm:px-3 py-2 text-center font-mono text-[10px] sm:text-[11px] text-[var(--text-muted)] whitespace-nowrap">
                  Hora
                </div>
                {availableDays.map((dayIdx) => (
                  <button
                    key={dayIdx}
                    type="button"
                    onClick={() => invertDayColumn(dayIdx)}
                    className="bg-[var(--bg-elevated)] px-0.5 sm:px-2 py-2 text-[11px] sm:text-xs font-semibold text-[var(--text-primary)] hover:text-[var(--accent-gold)] hover:bg-[var(--bg-surface)] text-center truncate"
                    title={`Invertir ${DAY_SHORT_LABELS[dayIdx] ?? `Día ${dayIdx + 1}`}`}
                  >
                    <span className="sm:hidden">
                      {(DAY_SHORT_LABELS[dayIdx] ?? `D${dayIdx + 1}`).slice(0, 2)}
                    </span>
                    <span className="hidden sm:inline">
                      {DAY_SHORT_LABELS[dayIdx] ?? `D${dayIdx + 1}`}
                    </span>
                  </button>
                ))}

                {timeSlots.map((slot) => {
                  const intervalLabel = formatInterval(slot.start, slot.end);
                  const compactLabel = `${Math.floor(slot.start / 60)}-${Math.floor(slot.end / 60)}`;
                  return (
                    <React.Fragment key={slot.start}>
                      <button
                        type="button"
                        onClick={() => invertTimeRow(slot.start, slot.end)}
                        className="bg-[var(--bg-surface)] px-1 sm:px-2 py-1 font-mono text-[10px] sm:text-[11px] text-[var(--text-secondary)] hover:text-[var(--accent-gold)] hover:bg-[var(--bg-elevated)] flex items-center justify-center whitespace-nowrap tabular-nums"
                        title={`Invertir fila ${intervalLabel}`}
                      >
                        <span className="sm:hidden">{compactLabel}</span>
                        <span className="hidden sm:inline">{intervalLabel}</span>
                      </button>
                      {availableDays.map((dayIdx) => {
                        const disabled = isSlotDisabled(
                          generator.disabledRangesByDay[dayIdx] ?? [],
                          slot.start,
                          slot.end
                        );
                        return (
                          <button
                            key={`${dayIdx}-${slot.start}`}
                            type="button"
                            data-grid-cell="true"
                            data-day={dayIdx}
                            data-start={slot.start}
                            data-end={slot.end}
                            onPointerDown={(e) =>
                              handleCellPointerDown(e, dayIdx, slot.start, slot.end)
                            }
                            onClick={() => handleCellClick(dayIdx, slot.start, slot.end)}
                            className={cn(
                              'h-10 sm:h-11 transition-colors',
                              disabled
                                ? 'bg-[var(--status-disabled)]/55 hover:bg-[var(--status-disabled)]/80'
                                : 'bg-[var(--status-open)]/22 hover:bg-[var(--status-open)]/36'
                            )}
                            aria-label={`${DAY_SHORT_LABELS[dayIdx] ?? ''} ${intervalLabel} ${disabled ? 'desactivado' : 'activo'}`}
                          />
                        );
                      })}
                    </React.Fragment>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        {/* 3. Daily Limits + Helpers / Quota */}
        <section
          className={cn('grid gap-4', showQuota ? 'lg:grid-cols-3' : 'grid-cols-1')}
        >
          <div
            className={cn(
              'rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3 sm:p-4 space-y-2.5 sm:space-y-3',
              showQuota && 'lg:col-span-2'
            )}
          >
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-[var(--accent-gold)]" strokeWidth={1.5} />
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Límites diarios
              </h2>
            </div>

            <div className="grid grid-cols-3 gap-2 sm:gap-3">
              {/* Max blocks — embedded stepper (no native OS select) */}
              {(() => {
                const maxVal = Math.min(10, maxBlocksPossible);
                const cur = generator.maxClassesPerDay;
                const dec = () => {
                  const next = cur === null ? maxVal : cur <= 1 ? null : cur - 1;
                  updateGenerator({ maxClassesPerDay: next });
                  setActivePreview('maxBlocks');
                };
                const inc = () => {
                  const next = cur === null ? 1 : cur >= maxVal ? null : cur + 1;
                  updateGenerator({ maxClassesPerDay: next });
                  setActivePreview('maxBlocks');
                };
                return (
                  <div className="space-y-1.5">
                    <span className="text-[11px] sm:text-xs font-medium text-[var(--text-secondary)] block truncate">
                      <span className="sm:hidden">Máx. clases</span>
                      <span className="hidden sm:inline">Clases máximas</span>
                    </span>
                    <div
                      className={cn(
                        'flex items-center justify-between rounded-lg border bg-[var(--bg-elevated)] p-0.5 transition-colors',
                        activePreview === 'maxBlocks'
                          ? 'border-[var(--accent-gold)]'
                          : 'border-[var(--border-hairline)]'
                      )}
                    >
                      <button
                        type="button"
                        onClick={dec}
                        aria-label="Reducir bloques máximos"
                        className="inline-flex h-8 w-7 sm:w-8 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] active:scale-90 cursor-pointer"
                      >
                        −
                      </button>
                      <button
                        type="button"
                        onClick={() => setActivePreview('maxBlocks')}
                        className="min-w-0 flex-1 text-center font-mono text-[11px] sm:text-sm font-semibold tabular-nums text-[var(--text-primary)] truncate cursor-pointer"
                      >
                        {cur === null ? 'Sin lím.' : cur}
                      </button>
                      <button
                        type="button"
                        onClick={inc}
                        aria-label="Aumentar bloques máximos"
                        className="inline-flex h-8 w-7 sm:w-8 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] active:scale-90 cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>
                );
              })()}

              {/* Min classes per day — embedded stepper (allows 0 = free days) */}
              {(() => {
                const maxVal = Math.min(8, maxBlocksPossible);
                const cur = generator.minClassesPerDay;
                const dec = () => {
                  const next = cur === null ? 0 : cur <= 0 ? null : cur - 1;
                  updateGenerator({ minClassesPerDay: next });
                  setActivePreview('minClasses');
                };
                const inc = () => {
                  const next = cur === null ? 0 : cur >= maxVal ? null : cur + 1;
                  updateGenerator({ minClassesPerDay: next });
                  setActivePreview('minClasses');
                };
                return (
                  <div className="space-y-1.5">
                    <span className="text-[11px] sm:text-xs font-medium text-[var(--text-secondary)] block truncate">
                      <span className="sm:hidden">Mín. clases</span>
                      <span className="hidden sm:inline">Mínimo de clases al día</span>
                    </span>
                    <div
                      className={cn(
                        'flex items-center justify-between rounded-lg border bg-[var(--bg-elevated)] p-0.5 transition-colors',
                        activePreview === 'minClasses'
                          ? 'border-[var(--accent-gold)]'
                          : 'border-[var(--border-hairline)]'
                      )}
                    >
                      <button
                        type="button"
                        onClick={dec}
                        aria-label="Reducir mínimo de clases"
                        className="inline-flex h-8 w-7 sm:w-8 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] active:scale-90 cursor-pointer"
                      >
                        −
                      </button>
                      <button
                        type="button"
                        onClick={() => setActivePreview('minClasses')}
                        className="min-w-0 flex-1 text-center font-mono text-[11px] sm:text-sm font-semibold tabular-nums text-[var(--text-primary)] truncate cursor-pointer"
                      >
                        {cur === null || cur === 0 ? '0' : cur}
                      </button>
                      <button
                        type="button"
                        onClick={inc}
                        aria-label="Aumentar mínimo de clases"
                        className="inline-flex h-8 w-7 sm:w-8 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] active:scale-90 cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>
                );
              })()}

              {/* Free blocks (gaps) — embedded stepper (no native OS select) */}
              {(() => {
                const cur = generator.maxFreeBlocks;
                const dec = () => {
                  const next = cur === null ? 6 : cur <= 0 ? null : cur - 1;
                  updateGenerator({ maxFreeBlocks: next });
                  setActivePreview('freeBlocks');
                };
                const inc = () => {
                  const next = cur === null ? 0 : cur >= 6 ? null : cur + 1;
                  updateGenerator({ maxFreeBlocks: next });
                  setActivePreview('freeBlocks');
                };
                return (
                  <div className="space-y-1.5">
                    <span className="text-[11px] sm:text-xs font-medium text-[var(--text-secondary)] block truncate">
                      <span className="sm:hidden">Máx. huecos</span>
                      <span className="hidden sm:inline">Huecos libres</span>
                    </span>
                    <div
                      className={cn(
                        'flex items-center justify-between rounded-lg border bg-[var(--bg-elevated)] p-0.5 transition-colors',
                        activePreview === 'freeBlocks'
                          ? 'border-[var(--accent-gold)]'
                          : 'border-[var(--border-hairline)]'
                      )}
                    >
                      <button
                        type="button"
                        onClick={dec}
                        aria-label="Reducir bloques libres"
                        className="inline-flex h-8 w-7 sm:w-8 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] active:scale-90 cursor-pointer"
                      >
                        −
                      </button>
                      <button
                        type="button"
                        onClick={() => setActivePreview('freeBlocks')}
                        className="min-w-0 flex-1 text-center font-mono text-[11px] sm:text-sm font-semibold tabular-nums text-[var(--text-primary)] truncate cursor-pointer"
                      >
                        {cur === null ? 'Sin lím.' : cur}
                      </button>
                      <button
                        type="button"
                        onClick={inc}
                        aria-label="Aumentar bloques libres"
                        className="inline-flex h-8 w-7 sm:w-8 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] active:scale-90 cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>
                );
              })()}
            </div>

            <AnimatePresence initial={false} mode="wait">
              {activePreview && (
                <DailyLimitPreviewPopup
                  key={activePreview}
                  kind={activePreview}
                  value={
                    activePreview === 'maxBlocks'
                      ? generator.maxClassesPerDay
                      : activePreview === 'minClasses'
                        ? generator.minClassesPerDay
                        : generator.maxFreeBlocks
                  }
                  onClose={() => setActivePreview(null)}
                />
              )}
            </AnimatePresence>

            {/* When the faculty has no live quotas, fold the helpers toggle neatly inside Límites diarios so it gains the full width */}
            {!showQuota && showHelpers && (
              <div className="flex items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <UserCheck
                    className="w-4 h-4 text-[var(--accent-gold)] shrink-0"
                    strokeWidth={1.6}
                  />
                  <span className="text-xs sm:text-sm font-semibold text-[var(--text-primary)] leading-snug">
                    ¿Ponderar las reseñas de los ayudantes?
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={generator.considerHelpers}
                  onClick={() => updateGenerator({ considerHelpers: !generator.considerHelpers })}
                  className={cn(
                    'relative inline-flex h-5 w-9 shrink-0 rounded-full border transition-colors cursor-pointer',
                    generator.considerHelpers
                      ? 'border-[var(--accent-gold)] bg-[var(--accent-gold)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)]'
                  )}
                >
                  <span
                    className={cn(
                      'inline-block h-4 w-4 rounded-full bg-[var(--bg-canvas)] transform transition-transform mt-px',
                      generator.considerHelpers ? 'translate-x-4' : 'translate-x-0.5'
                    )}
                  />
                </button>
              </div>
            )}
          </div>

          {showQuota && (
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3 sm:p-4 flex flex-col justify-center gap-3">
              {showHelpers && (
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <UserCheck
                      className="w-4 h-4 text-[var(--accent-gold)] shrink-0"
                      strokeWidth={1.6}
                    />
                    <span className="text-xs sm:text-sm font-semibold text-[var(--text-primary)] leading-snug">
                      ¿Ponderar las reseñas de los ayudantes?
                    </span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={generator.considerHelpers}
                    onClick={() => updateGenerator({ considerHelpers: !generator.considerHelpers })}
                    className={cn(
                      'relative inline-flex h-5 w-9 shrink-0 rounded-full border transition-colors cursor-pointer',
                      generator.considerHelpers
                        ? 'border-[var(--accent-gold)] bg-[var(--accent-gold)]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)]'
                    )}
                  >
                    <span
                      className={cn(
                        'inline-block h-4 w-4 rounded-full bg-[var(--bg-canvas)] transform transition-transform mt-px',
                        generator.considerHelpers ? 'translate-x-4' : 'translate-x-0.5'
                      )}
                    />
                  </button>
                </div>
              )}

              {showHelpers && (
                <div className="border-t border-[var(--border-hairline)]" />
              )}

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Users
                      className="w-4 h-4 text-[var(--accent-gold)] shrink-0"
                      strokeWidth={1.6}
                    />
                    <span className="text-xs sm:text-sm font-semibold text-[var(--text-primary)] leading-snug">
                      Solo grupos con cupo disponible
                    </span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={generator.onlyWithQuota}
                    onClick={() => {
                      const next = !generator.onlyWithQuota;
                      if (next && typeof navigator !== 'undefined' && !navigator.onLine) {
                        toast.warning(
                          'Sin conexión a internet: los cupos requieren internet para actualizarse. Se usarán los últimos datos guardados.'
                        );
                      }
                      updateGenerator({ onlyWithQuota: next });
                    }}
                    className={cn(
                      'relative inline-flex h-5 w-9 shrink-0 rounded-full border transition-colors cursor-pointer',
                      generator.onlyWithQuota
                        ? 'border-[var(--accent-gold)] bg-[var(--accent-gold)]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)]'
                    )}
                  >
                    <span
                      className={cn(
                        'inline-block h-4 w-4 rounded-full bg-[var(--bg-canvas)] transform transition-transform mt-px',
                        generator.onlyWithQuota ? 'translate-x-4' : 'translate-x-0.5'
                      )}
                    />
                  </button>
                </div>
                {typeof navigator !== 'undefined' && !navigator.onLine && (
                  <p className="text-[11px] text-[var(--status-warn)] leading-snug">
                    Sin conexión: actualizar cupos requiere internet.
                  </p>
                )}
              </div>
            </div>
          )}
        </section>

        {/* 4. Review Weight Selector (Manual vs Cuadrix) + Manual Ranking */}
        <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3 sm:p-4 space-y-3">
          {/* Consistent section header */}
          <div className="flex items-start gap-2 min-w-0">
            <SlidersHorizontal
              className="w-4 h-4 text-[var(--accent-gold)] shrink-0 mt-0.5"
              strokeWidth={1.6}
            />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-[var(--text-primary)] leading-tight">
                Criterio de ranking
              </h2>
              <p className="mt-1 text-[11px] text-[var(--text-secondary)] leading-snug">
                {weightStep === 4
                  ? 'Cuadrix ordena tus horarios por puntaje global.'
                  : weightStep === 0
                    ? 'Usa estrictamente tu orden manual de profesores.'
                    : 'Equilibra tu orden manual con el score de Cuadrix.'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-[auto_1fr_auto] items-center gap-2 sm:gap-4 pt-0.5">
            {/* Left: Manual */}
            <button
              type="button"
              onClick={() => setCuadrixWeightStep(0)}
              style={{ opacity: manualOpacity }}
              className={cn(
                'flex items-center gap-1.5 sm:gap-3 rounded-xl border px-2 sm:px-3 py-1.5 sm:py-2 text-left transition-all duration-200 hover:opacity-100 cursor-pointer shrink-0',
                manualActive
                  ? 'border-[var(--accent-gold)]/70 bg-[var(--accent-gold-muted)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)]'
              )}
            >
              <Pencil
                className={cn(
                  'w-4 h-4 sm:w-7 sm:h-7 shrink-0',
                  manualActive ? 'text-[var(--accent-gold)]' : 'text-[var(--text-muted)]'
                )}
                strokeWidth={1.6}
              />
              <div>
                <p className="text-xs sm:text-sm font-semibold text-[var(--text-primary)] leading-tight whitespace-nowrap">
                  Manual
                </p>
                <p className="text-[10px] sm:text-[11px] text-[var(--text-secondary)] leading-tight mt-0.5 whitespace-nowrap">
                  <span className="sm:hidden">Tu orden</span>
                  <span className="hidden sm:inline">Tu orden de profesores</span>
                </p>
              </div>
            </button>

            {/* Center: Minimal dot-only 4-step selector (NO fill bar, NO N/4 labels) */}
            <div className="relative flex-1 min-w-[100px] max-w-md mx-auto w-full px-1 sm:px-3 py-2 sm:py-3 select-none">
              {/* Hairline rail + subtle tick markers only */}
              <div className="relative h-8 flex items-center">
                <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-[1.5px] bg-[var(--border-hairline)]" />
                <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 flex items-center justify-between pointer-events-none">
                  {([0, 1, 2, 3, 4] as const).map((idx) => (
                    <span
                      key={idx}
                      className={cn(
                        'block w-[2px] rounded-full transition-colors',
                        idx === 2 ? 'h-3.5' : 'h-2.5',
                        weightStep === idx
                          ? 'bg-[var(--accent-gold)]'
                          : 'bg-[var(--border-hairline)]'
                      )}
                    />
                  ))}
                </div>
                {/* Larger circular thumb (grows further while adjusting) */}
                <div
                  aria-hidden="true"
                  style={{ left: `${(weightStep / 4) * 100}%` }}
                  className={cn(
                    'pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--bg-surface)] bg-[var(--accent-gold)] transition-all duration-150',
                    isAdjustingWeight ? 'h-7 w-7 shadow-lg' : 'h-5 w-5 shadow'
                  )}
                />
                <input
                  type="range"
                  min={0}
                  max={4}
                  step={1}
                  value={weightStep}
                  onPointerDown={() => setIsAdjustingWeight(true)}
                  onPointerUp={() => setIsAdjustingWeight(false)}
                  onPointerCancel={() => setIsAdjustingWeight(false)}
                  onBlur={() => setIsAdjustingWeight(false)}
                  onChange={(e) =>
                    setCuadrixWeightStep(Number(e.target.value) as 0 | 1 | 2 | 3 | 4)
                  }
                  aria-label="Balance entre orden manual y Cuadrix"
                  className="relative z-10 h-8 w-full cursor-pointer opacity-0"
                />
              </div>
            </div>

            {/* Right: Cuadrix */}
            <button
              type="button"
              onClick={() => setCuadrixWeightStep(4)}
              style={{ opacity: cuadrixOpacity }}
              className={cn(
                'flex items-center gap-1.5 sm:gap-3 rounded-xl border px-2 sm:px-3 py-1.5 sm:py-2 text-left transition-all duration-200 hover:opacity-100 cursor-pointer shrink-0',
                cuadrixActive
                  ? 'border-[var(--cuadrix-orange-edge)]/80 bg-[var(--cuadrix-orange-face)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)]'
              )}
            >
              <CuadrixMiniIcon />
              <div>
                <p className="text-xs sm:text-sm font-semibold text-[var(--text-primary)] leading-tight whitespace-nowrap">
                  Cuadrix
                </p>
                <p className="text-[10px] sm:text-[11px] text-[var(--text-secondary)] leading-tight mt-0.5 whitespace-nowrap">
                  <span className="sm:hidden">Por IA</span>
                  <span className="hidden sm:inline">Automáticas por IA</span>
                </p>
              </div>
            </button>
          </div>

          {/* Expandable Manual Professor Ranking */}
          <AnimatePresence initial={false}>
            {weightStep < 4 && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                className="overflow-hidden"
              >
                <div className="pt-3 border-t border-[var(--border-hairline)] space-y-3">
                  <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2">
                    <p className="text-[11px] sm:text-xs text-[var(--text-secondary)]">
                      Arrastra desde los puntitos para ordenar. Forzados arriba, bloqueados abajo.
                    </p>
                    <div className="flex flex-nowrap overflow-x-auto pb-1 sm:flex-wrap sm:overflow-visible sm:pb-0 gap-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                      {selectedSubjectIds.map((sid) => {
                        const subj = subjectsMap[sid];
                        const color =
                          SUBJECT_PALETTE[(subjectColors[sid] ?? 0) % SUBJECT_PALETTE.length];
                        const isActive = activeRankSubjectId === sid;
                        return (
                          <button
                            key={sid}
                            type="button"
                            onClick={() => setActiveRankSubjectId(sid)}
                            className={cn(
                              'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium cursor-pointer',
                              isActive
                                ? 'border-[var(--accent-gold)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                                : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                            )}
                          >
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: color.hex }}
                            />
                            <span className="truncate max-w-[140px]">
                              {subj?.name ?? sid}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {activeManualList.length === 0 ? (
                    <p className="text-xs text-[var(--text-muted)] py-4 text-center">
                      No hay profesores registrados para esta materia.
                    </p>
                  ) : (
                    <DndContext
                      sensors={sensors}
                      collisionDetection={closestCenter}
                      onDragEnd={handleRankDragEnd}
                    >
                      <SortableContext
                        items={activeManualList.map((p) => p.instructorId)}
                        strategy={verticalListSortingStrategy}
                      >
                        <div className="space-y-1.5 max-h-72 overflow-y-auto pr-0.5">
                          {(() => {
                            const forcedSet = new Set(generator.whitelistInstructorIds);
                            const blockedSet = new Set(generator.blacklistInstructorIds);
                            return activeManualList.map((prof, idx) => {
                              const isForced = forcedSet.has(prof.instructorId);
                              const isBlocked = blockedSet.has(prof.instructorId);
                              return (
                                <SortableManualProfCard
                                  key={prof.instructorId}
                                  prof={prof}
                                  rank={idx + 1}
                                  isForced={isForced}
                                  isBlocked={isBlocked}
                                  onToggleForce={() => toggleForceInstructor(prof.instructorId)}
                                  onToggleBlock={() => toggleBlockInstructor(prof.instructorId)}
                                />
                              );
                            });
                          })()}
                        </div>
                      </SortableContext>
                    </DndContext>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </section>

      </div>
      </div>

      <PhaseNavFooter
        onBack={onBack}
        backLabel="Anterior"
        onNext={handleGenerateClick}
        nextLabel="Generar horarios"
      />
    </div>
  );
};
