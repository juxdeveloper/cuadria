import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  SlidersHorizontal,
  Bookmark,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  EyeOff,
  FileDown,
  GitCompare,
  Hash,
  Loader2,
  MapPin,
  Plus,
  Share2,
  ThumbsDown,
  ThumbsUp,
  Users,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { DEFAULT_FOLDER_ID, useAppStore } from '@/store/useAppStore';
import {
  vaultClient,
  type ProfessorFullProfile,
  type SolverConfig,
} from '@/lib/vaultClient';
import {
  SUBJECT_PALETTE,
  cn,
  formatInterval,
  formatMinutes,
  formatFullInstructorName,
  formatSubjectTitle,
  getQuotaStatus,
  getSchoolShortName,
} from '@/lib/utils';
import { buildShareHash } from '@/lib/sharing';
import { exportSchedulePdf } from '@/lib/pdfExport';
import { DynamicStar } from '@/components/ui/DynamicStar';
import type { RelaxationSuggestion, ScheduleBlockView, ScheduleResult } from '@/types/schema';

export interface Phase5ResultsProps {
  onBackToOptions: () => void;
}

const DAY_LABELS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'] as const;
const FULL_DAY_LABELS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'] as const;

interface SelectedBlockDetail {
  block: ScheduleBlockView;
  colorHex: string;
  allSessions: Array<{ day: number; startMinute: number; endMinute: number; classroom: string | null }>;
}

interface CompactTimetableProps {
  schedule: ScheduleResult;
  hasQuotaData: boolean;
  subjectColors: Record<string, number>;
  compact?: boolean;
  onSelectBlock?: (detail: SelectedBlockDetail) => void;
}

const CompactTimetable: React.FC<CompactTimetableProps> = React.memo(({
  schedule,
  hasQuotaData,
  subjectColors,
  compact = false,
  onSelectBlock,
}) => {
  const hasSaturday = useMemo(
    () => schedule.blocks.some((b) => b.day === 5),
    [schedule.blocks]
  );
  const visibleDays = hasSaturday ? [0, 1, 2, 3, 4, 5] : [0, 1, 2, 3, 4];

  const { minMin, maxMin } = useMemo(() => {
    const blocks = schedule.blocks;
    if (blocks.length === 0) return { minMin: 420, maxMin: 1200 };
    let lo = 1440;
    let hi = 0;
    for (const b of blocks) {
      if (b.startMinute < lo) lo = b.startMinute;
      if (b.endMinute > hi) hi = b.endMinute;
    }
    return {
      minMin: Math.max(360, Math.floor(lo / 60) * 60),
      maxMin: Math.min(1380, Math.ceil(hi / 60) * 60),
    };
  }, [schedule.blocks]);

  const slotStepMinutes = useMemo(() => {
    const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
    let step = 0;
    for (const b of schedule.blocks) {
      const dur = Math.round(b.endMinute - b.startMinute);
      if (dur >= 30) step = step === 0 ? dur : gcd(step, dur);
    }
    if (step >= 30 && step <= 180) return step;
    return 60;
  }, [schedule.blocks]);

  const hours = useMemo(() => {
    const out: number[] = [];
    for (let m = minMin; m < maxMin; m += slotStepMinutes) out.push(m);
    return out;
  }, [minMin, maxMin, slotStepMinutes]);

  const totalMinutes = Math.max(60, maxMin - minMin);

  return (
    <div className="h-full min-h-0 flex flex-col overflow-hidden rounded-2xl md:rounded-none bg-[var(--bg-surface)]">
      {/* Day headers */}
      <div
        className="shrink-0 grid rounded-t-2xl md:rounded-none border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
        style={{
          gridTemplateColumns: `${compact ? 32 : 34}px repeat(${visibleDays.length}, minmax(0, 1fr))`,
        }}
      >
        <div className="py-1 sm:py-1.5 text-center font-mono text-[8.5px] sm:text-[10px] text-[var(--text-muted)]">
          Hora
        </div>
        {visibleDays.map((d) => (
          <div
            key={d}
            className="py-1 sm:py-1.5 text-center text-[10px] sm:text-[11px] font-semibold text-[var(--text-primary)] border-l border-[var(--border-hairline)] truncate px-0.5 sm:px-1"
          >
            <span className={compact ? '' : 'sm:hidden'}>{DAY_LABELS[d]}</span>
            {!compact && <span className="hidden sm:inline">{FULL_DAY_LABELS[d]}</span>}
          </div>
        ))}
      </div>

      {/* Proportional, full-height responsive grid body (fills mobile viewport natively with no dead void) */}
      <div
        className={cn(
          'relative grid flex-1 min-h-0',
          compact ? 'min-h-0' : 'min-h-[280px]'
        )}
        style={{
          gridTemplateColumns: `${compact ? 32 : 34}px repeat(${visibleDays.length}, minmax(0, 1fr))`,
        }}
      >
        {/* Hours column (includes closing/exit hour label seamlessly at bottom when space allows) */}
        <div className="relative border-r border-[var(--border-hairline)] bg-[var(--bg-surface)]">
          {hours.map((m) => (
            <div
              key={m}
              className="absolute left-0 right-0 border-t border-[var(--border-hairline)]/50 pt-0.5 text-center font-mono text-[8.5px] sm:text-[10px] leading-none text-[var(--text-muted)] tabular-nums"
              style={{ top: `${((m - minMin) / totalMinutes) * 100}%` }}
            >
              {formatMinutes(m)}
            </div>
          ))}
          {(slotStepMinutes / totalMinutes) * 100 >= 8.5 && (
            <div
              className="absolute left-0 right-0 bottom-0 pb-0.5 text-center font-mono text-[8.5px] sm:text-[10px] leading-none text-[var(--text-muted)] tabular-nums"
            >
              {formatMinutes(maxMin)}
            </div>
          )}
        </div>

        {/* Day columns */}
        {visibleDays.map((dayIdx) => {
          const rawDayBlocks = schedule.blocks
            .filter((b) => b.day === dayIdx)
            .sort((a, b) => a.startMinute - b.startMinute || a.endMinute - b.endMinute);

          // Merge consecutive blocks of the same offering on the same day into one clean block
          const dayBlocks: typeof rawDayBlocks = [];
          for (const b of rawDayBlocks) {
            const prev = dayBlocks[dayBlocks.length - 1];
            if (prev && prev.offeringId === b.offeringId && prev.endMinute === b.startMinute) {
              dayBlocks[dayBlocks.length - 1] = { ...prev, endMinute: b.endMinute };
            } else {
              dayBlocks.push(b);
            }
          }

          return (
            <div
              key={dayIdx}
              className="relative border-l border-[var(--border-hairline)]/50"
            >
              {hours.map((m) => (
                <div
                  key={m}
                  className="absolute left-0 right-0 border-t border-[var(--border-hairline)]/35"
                  style={{ top: `${((m - minMin) / totalMinutes) * 100}%` }}
                />
              ))}

              {dayBlocks.map((block, bIdx) => {
                const top = ((block.startMinute - minMin) / totalMinutes) * 100;
                const height = Math.max(
                  4.5,
                  ((block.endMinute - block.startMinute) / totalMinutes) * 100
                );
                const colorIdx =
                  (subjectColors[block.subjectId] ?? block.colorIndex ?? 0) %
                  SUBJECT_PALETTE.length;
                const color = SUBJECT_PALETTE[Math.abs(colorIdx)];

                const quotaStatus = getQuotaStatus(block.seatsLeft, block.totalSeats);
                const quotaTextClass =
                  quotaStatus === 'open'
                    ? 'text-[#065f46]'
                    : quotaStatus === 'warn'
                      ? 'text-[#92400e]'
                      : quotaStatus === 'full'
                        ? 'text-[#9f1239]'
                        : 'text-[#18181b]/70';
                const quotaDotColor =
                  quotaStatus === 'open'
                    ? 'var(--status-open)'
                    : quotaStatus === 'warn'
                      ? 'var(--status-warn)'
                      : quotaStatus === 'full'
                        ? 'var(--status-conflict)'
                        : '#716e68';

                const showQuotaBadge = hasQuotaData && block.seatsLeft !== null;
                const quotaLabel =
                  block.totalSeats !== null
                    ? `${block.seatsLeft}/${block.totalSeats}`
                    : `${block.seatsLeft}`;
                const displayInstructor = formatFullInstructorName(block.instructorName);
                const displaySubject = formatSubjectTitle(block.subjectName);
                const durationMin = block.endMinute - block.startMinute;
                const isShortBlock = height < 10.5 || durationMin <= 60;
                const isLongTitle = displaySubject.length > 26;
                const showInstructorLine = !compact && Boolean(displayInstructor) && durationMin >= 90;
                const hideInstructorOnTinyMobile = isLongTitle && durationMin <= 120 && showQuotaBadge;
                const showClassroomLine =
                  !compact &&
                  Boolean(block.classroom) &&
                  (showQuotaBadge ? durationMin >= 180 : durationMin >= 120 && !isLongTitle);

                const handleBlockActivate = () => {
                  if (!onSelectBlock) return;
                  const allSessions = schedule.blocks
                    .filter((item) => item.offeringId === block.offeringId)
                    .sort((a, b) => a.day - b.day || a.startMinute - b.startMinute)
                    .map((item) => ({
                      day: item.day,
                      startMinute: item.startMinute,
                      endMinute: item.endMinute,
                      classroom: item.classroom,
                    }));
                  onSelectBlock({
                    block,
                    colorHex: color.hex,
                    allSessions,
                  });
                };

                return (
                  <div
                    key={`${block.offeringId}-${dayIdx}-${bIdx}`}
                    role={onSelectBlock ? 'button' : undefined}
                    tabIndex={onSelectBlock ? 0 : undefined}
                    onClick={onSelectBlock ? handleBlockActivate : undefined}
                    onKeyDown={
                      onSelectBlock
                        ? (e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              handleBlockActivate();
                            }
                          }
                        : undefined
                    }
                    style={{
                      top: `calc(${top}% + 1.5px)`,
                      height: `calc(${height}% - 3px)`,
                      backgroundColor: color.hex,
                    }}
                    title={`${block.subjectName} · ${formatInterval(block.startMinute, block.endMinute)} · ${displayInstructor}`}
                    className={cn(
                      'absolute left-[1.5px] right-[1.5px] sm:left-[3px] sm:right-[3px] rounded-lg text-[#18181b] border border-black/15 shadow-sm overflow-hidden transition-all',
                      isShortBlock
                        ? 'flex flex-row items-center justify-between gap-1 px-1.5 sm:px-2 py-0.5'
                        : 'flex flex-col justify-between px-[3px] sm:px-2 py-1 sm:py-1.5',
                      onSelectBlock && 'cursor-pointer hover:brightness-95 active:scale-[0.98]'
                    )}
                  >
                    {isShortBlock ? (
                      <>
                        <p
                          className={cn(
                            'min-w-0 flex-1 truncate font-bold leading-none tracking-[-0.02em] text-[#18181b]',
                            compact
                              ? 'text-[7.5px] sm:text-[9px]'
                              : 'text-[8px] sm:text-[10px] lg:text-[11px]'
                          )}
                        >
                          {displaySubject}
                        </p>
                        {showQuotaBadge && (
                          <span
                            className={cn(
                              'shrink-0 inline-flex items-center gap-0.5 sm:gap-1 font-mono font-bold tabular-nums leading-none rounded px-1 sm:px-1.5 py-[2px] bg-white/80 border border-black/10',
                              compact ? 'text-[7px] sm:text-[8.5px]' : 'text-[7.5px] sm:text-[9.5px]',
                              quotaTextClass
                            )}
                            title={`${block.seatsLeft} lugares disponibles${block.totalSeats ? ` de ${block.totalSeats}` : ''}`}
                          >
                            <span
                              className="w-1.5 h-1.5 rounded-full shrink-0"
                              style={{ backgroundColor: quotaDotColor }}
                            />
                            <span>{quotaLabel}</span>
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <div className="min-w-0 flex-1 flex flex-col justify-start gap-0.5 overflow-hidden">
                          <p
                            className={cn(
                              'shrink-0 font-bold leading-[1.12] tracking-[-0.02em] text-[#18181b] break-words',
                              durationMin >= 150 ? 'line-clamp-3' : 'line-clamp-2',
                              compact
                                ? 'text-[7.5px] sm:text-[9.5px]'
                                : 'text-[8px] sm:text-[10.5px] lg:text-[11.5px]'
                            )}
                          >
                            {displaySubject}
                          </p>
                          {showInstructorLine && (
                            <p
                              className={cn(
                                'shrink-0 truncate text-[7px] sm:text-[9.5px] leading-[1.15] font-medium text-[#18181b]/80',
                                hideInstructorOnTinyMobile && 'hidden sm:block'
                              )}
                            >
                              {displayInstructor}
                            </p>
                          )}
                          {showClassroomLine && (
                            <p className="hidden sm:block shrink-0 font-mono text-[9px] leading-[1.15] text-[#18181b]/65 truncate">
                              Salón {block.classroom}
                            </p>
                          )}
                        </div>

                        {showQuotaBadge ? (
                          <div className="shrink-0 pt-0.5 flex items-center justify-center sm:justify-end">
                            <span
                              className={cn(
                                'inline-flex items-center justify-center gap-1 font-mono font-bold tabular-nums rounded-md px-1.5 sm:px-2 py-0.5 bg-white/80 border border-black/10 shadow-xs w-full sm:w-auto',
                                compact ? 'text-[8.5px] sm:text-[10px]' : 'text-[9.5px] sm:text-[11.5px]',
                                quotaTextClass
                              )}
                              title={`${block.seatsLeft} lugares disponibles${block.totalSeats ? ` de ${block.totalSeats}` : ''}`}
                            >
                              <span
                                className="w-1.5 h-1.5 sm:w-2 sm:h-2 rounded-full shrink-0"
                                style={{ backgroundColor: quotaDotColor }}
                              />
                              <Users className="hidden sm:inline w-3 h-3 shrink-0" strokeWidth={1.75} />
                              <span>{quotaLabel}</span>
                            </span>
                          </div>
                        ) : !compact && block.classroom ? (
                          <div className="pt-0.5 flex items-center justify-end">
                            <span className="font-mono text-[8px] sm:text-[9.5px] text-[#18181b]/75 truncate">
                              {block.classroom}
                            </span>
                          </div>
                        ) : null}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
});

interface ProfessorCardItem {
  instructorId: string;
  instructorName: string;
  subjectId: string;
  subjectName: string;
  colorIndex: number;
  realScore: number | null;
  tierRank: number;
}

interface ProfessorCardProps {
  prof: ProfessorCardItem;
  profileCache: React.MutableRefObject<Record<string, ProfessorFullProfile | null>>;
  onSelectProfessor?: () => void;
}

const ProfessorHoverCard: React.FC<ProfessorCardProps> = React.memo(({
  prof,
  profileCache,
  onSelectProfessor,
}) => {
  const [hovered, setHovered] = useState(false);
  const [profile, setProfile] = useState<ProfessorFullProfile | null>(
    profileCache.current[prof.instructorId] ?? null
  );
  const [loading, setLoading] = useState(false);

  const handleEnter = () => {
    setHovered(true);
    if (prof.instructorId in profileCache.current) {
      setProfile(profileCache.current[prof.instructorId]);
      return;
    }
    setLoading(true);
    vaultClient
      .getProfessorProfile(prof.instructorId)
      .then((res) => {
        profileCache.current[prof.instructorId] = res;
        setProfile(res);
      })
      .catch(() => {
        profileCache.current[prof.instructorId] = null;
      })
      .finally(() => setLoading(false));
  };

  const color =
    SUBJECT_PALETTE[Math.abs(prof.colorIndex) % SUBJECT_PALETTE.length];
  const primaryCedula =
    profile?.cedulas?.find((c) => c.is_primary) ?? profile?.cedulas?.[0] ?? null;
  const pros = profile?.ai?.advantages?.slice(0, 3) ?? [];
  const cons = profile?.ai?.disadvantages?.slice(0, 3) ?? [];

  return (
    <div
      className="relative"
      onMouseEnter={handleEnter}
      onMouseLeave={() => setHovered(false)}
    >
      <Link
        to={`/app/profesor/${prof.instructorId}`}
        state={{
          fromResults: true,
          subjectName: prof.subjectName,
          subjectColorHex: color.hex,
        }}
        onClick={() => onSelectProfessor?.()}
        style={{ backgroundColor: color.hex }}
        className="block rounded-xl border border-black/15 px-3 py-2 text-[#18181b] hover:border-black/40 transition-colors"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-xs font-bold leading-snug text-[#18181b] truncate">
              {prof.instructorName}
            </p>
            <p className="text-[11px] text-[#18181b]/75 truncate mt-0.5">
              {prof.subjectName}
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {prof.realScore !== null && (
              <DynamicStar score={prof.realScore} size="sm" />
            )}
            <ExternalLink
              className="w-3.5 h-3.5 shrink-0 text-[#18181b]/60"
              strokeWidth={1.5}
            />
          </div>
        </div>
      </Link>

      {/* Desktop quick summary hover popover */}
      <AnimatePresence>
        {hovered && (
          <motion.div
            initial={{ opacity: 0, x: 6 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 4 }}
            transition={{ duration: 0.14 }}
            className="hidden md:block absolute right-full top-0 mr-2 z-50 w-64 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3 text-[var(--text-primary)] shadow-lg pointer-events-none space-y-2"
          >
            <p className="text-xs font-semibold leading-snug">{prof.instructorName}</p>
            {loading ? (
              <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                <Loader2 className="w-3 h-3 animate-spin" strokeWidth={1.5} />
                <span>Cargando resumen…</span>
              </div>
            ) : (
              <>
                {primaryCedula && (
                  <p className="text-[10px] text-[var(--text-secondary)] leading-snug">
                    {primaryCedula.profession ?? primaryCedula.degree_level ?? 'Título registrado'}
                    {primaryCedula.institution ? ` · ${primaryCedula.institution}` : ''}
                  </p>
                )}
                {pros.length > 0 && (
                  <div className="space-y-1">
                    <p className="inline-flex items-center gap-1 text-[10px] font-semibold text-[var(--status-open)]">
                      <ThumbsUp className="w-3 h-3" strokeWidth={1.5} />
                      <span>Pros</span>
                    </p>
                    <ul className="space-y-0.5 text-[10px] text-[var(--text-secondary)] list-disc list-inside">
                      {pros.map((item, i) => (
                        <li key={i} className="leading-snug">
                          {item}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {cons.length > 0 && (
                  <div className="space-y-1">
                    <p className="inline-flex items-center gap-1 text-[10px] font-semibold text-[var(--status-conflict)]">
                      <ThumbsDown className="w-3 h-3" strokeWidth={1.5} />
                      <span>Contras</span>
                    </p>
                    <ul className="space-y-0.5 text-[10px] text-[var(--text-secondary)] list-disc list-inside">
                      {cons.map((item, i) => (
                        <li key={i} className="leading-snug">
                          {item}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {!primaryCedula && pros.length === 0 && cons.length === 0 && (
                  <p className="text-[10px] text-[var(--text-muted)]">
                    Haz clic para ver el perfil completo.
                  </p>
                )}
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});

export const Phase5Results: React.FC<Phase5ResultsProps> = ({ onBackToOptions }) => {
  const location = useLocation();
  const isOnResultsRoute = location.pathname.startsWith('/app/generador/resultados');
  const activeSchoolSlug = useAppStore((s) => s.activeSchoolSlug);
  const schoolMeta = useAppStore((s) => s.schoolMeta);
  const selectedSubjectIds = useAppStore((s) => s.selectedSubjectIds);
  const subjectTiers = useAppStore((s) => s.subjectTiers);
  const subjectColors = useAppStore((s) => s.subjectColors);
  const generator = useAppStore((s) => s.generator);
  const updateGenerator = useAppStore((s) => s.updateGenerator);
  const getConfigSnapshot = useAppStore((s) => s.getConfigSnapshot);

  const scheduleFolders = useAppStore((s) => s.scheduleFolders);
  const lastUsedListId = useAppStore((s) => s.lastUsedListId);
  const createScheduleFolder = useAppStore((s) => s.createScheduleFolder);
  const saveScheduleEntry = useAppStore((s) => s.saveScheduleEntry);
  const removeScheduleEntry = useAppStore((s) => s.removeScheduleEntry);
  const isScheduleSaved = useAppStore((s) => s.isScheduleSaved);
  const setLastUsedListId = useAppStore((s) => s.setLastUsedListId);
  // Subscribe to savedSchedules so bookmark fill updates immediately
  const savedSchedules = useAppStore((s) => s.savedSchedules);

  const pendingScheduleTarget = useAppStore((s) => s.pendingScheduleTarget);
  const setPendingScheduleTarget = useAppStore((s) => s.setPendingScheduleTarget);
  const lastResultConfigKey = useAppStore((s) => s.lastResultConfigKey);
  const lastResultOptionIndex = useAppStore((s) => s.lastResultOptionIndex);
  const setLastResultPosition = useAppStore((s) => s.setLastResultPosition);

  const compareScheduleIds = useAppStore((s) => s.compareScheduleIds);
  const toggleCompareSchedule = useAppStore((s) => s.toggleCompareSchedule);
  const clearCompareSchedules = useAppStore((s) => s.clearCompareSchedules);

  const setCuadrixContext = useAppStore((s) => s.setCuadrixContext);

  const [schedules, setSchedules] = useState<ScheduleResult[]>([]);
  const [scheduleCache, setScheduleCache] = useState<
    Record<string, { result: ScheduleResult; optionIndex: number }>
  >({});
  const [activeIndex, setActiveIndex] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [totalGenerated, setTotalGenerated] = useState(0);
  const [relaxation, setRelaxation] = useState<RelaxationSuggestion | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reelContainerRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollIdxRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number | null>(null);

  const [profsOpen, setProfsOpen] = useState(false);
  const [savePickerOpen, setSavePickerOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareSlotA, setCompareSlotA] = useState<string | null>(null);
  const [compareSlotB, setCompareSlotB] = useState<string | null>(null);
  const [selectedBlockDetail, setSelectedBlockDetail] = useState<SelectedBlockDetail | null>(null);
  const [panelCollapsed, setPanelCollapsed] = useState(false);
  const [doubleTapSaveBurst, setDoubleTapSaveBurst] = useState<{
    id: number;
    wasAlreadySaved: boolean;
  } | null>(null);
  const lastTapAtRef = useRef<number>(0);
  const singleTapTimerRef = useRef<number | null>(null);
  const doubleTapTimerRef = useRef<number | null>(null);

  const profileCacheRef = useRef<Record<string, ProfessorFullProfile | null>>({});

  const solverConfig = useMemo<SolverConfig | null>(() => {
    if (!activeSchoolSlug || selectedSubjectIds.length === 0) return null;
    return {
      schoolSlug: activeSchoolSlug,
      subjectIds: selectedSubjectIds,
      subjectPriorityTiers:
        subjectTiers.length > 0 ? subjectTiers : [selectedSubjectIds],
      whitelistInstructorIds: generator.whitelistInstructorIds,
      blacklistInstructorIds: generator.blacklistInstructorIds,
      whitelistGroupCodes: generator.whitelistGroupCodes,
      blacklistGroupCodes: generator.blacklistGroupCodes,
      disabledRangesByDay: generator.disabledRangesByDay,
      maxFreeBlocks: generator.maxFreeBlocks,
      minClassesPerDay: generator.minClassesPerDay,
      maxClassesPerDay: generator.maxClassesPerDay,
      considerHelpers: generator.considerHelpers,
      systemWeight: generator.systemWeight,
      manualRankings: generator.manualRankings,
      onlyWithQuota: generator.onlyWithQuota,
      subjectColors,
    };
  }, [activeSchoolSlug, selectedSubjectIds, subjectTiers, generator, subjectColors]);

  const registerSchedules = useCallback((list: ScheduleResult[], startOptionIndex = 1) => {
    setScheduleCache((prev) => {
      const next = { ...prev };
      list.forEach((s, idx) => {
        next[s.id] = { result: s, optionIndex: startOptionIndex + idx };
      });
      return next;
    });
  }, []);

  const fetchBatch = useCallback(
    async (offset: number, replace: boolean, batchSize = 8) => {
      if (!solverConfig) return;
      setIsLoading(true);
      setError(null);
      try {
        const res = await vaultClient.solveScheduleBatch(solverConfig, offset, batchSize);
        setSchedules((prev) => {
          const next = replace ? res.schedules : [...prev, ...res.schedules];
          return next;
        });
        registerSchedules(res.schedules, offset + 1);
        setTotalGenerated(res.totalGenerated);
        setHasMore(res.hasMore);
        setRelaxation(res.relaxationSuggestion);
        if (replace) setActiveIndex(0);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Error al generar horarios.');
      } finally {
        setIsLoading(false);
      }
    },
    [solverConfig, registerSchedules]
  );

  const solverConfigKey = useMemo(
    () => (solverConfig ? JSON.stringify(solverConfig) : null),
    [solverConfig]
  );

  // Initial load — honors pendingScheduleTarget OR restores last viewed option if settings did not change
  useEffect(() => {
    if (!solverConfig || !solverConfigKey) return;
    let cancelled = false;

    const target = pendingScheduleTarget;
    const sameConfigLastOpt =
      !target && lastResultConfigKey === solverConfigKey && lastResultOptionIndex > 1
        ? lastResultOptionIndex
        : null;
    const restoreOptionIdx =
      target && target.optionIndex >= 1
        ? Math.max(1, Math.floor(target.optionIndex))
        : sameConfigLastOpt;

    if (restoreOptionIdx !== null) {
      setIsLoading(true);
      setError(null);
      const targetIdx = Math.max(1, Math.floor(restoreOptionIdx));
      void (async () => {
        try {
          const atRes = await vaultClient.solveScheduleAtOption(solverConfig, targetIdx);
          if (cancelled) return;
          if (target) setPendingScheduleTarget(null);
          if (atRes.schedule) {
            registerSchedules([atRes.schedule], targetIdx);
          }
          // Hydrate batch 0..targetIdx+2 (hits worker cache instantaneously!)
          const batchRes = await vaultClient.solveScheduleBatch(
            solverConfig,
            0,
            Math.max(8, targetIdx + 2)
          );
          if (cancelled) return;
          setSchedules(batchRes.schedules);
          registerSchedules(batchRes.schedules, 1);
          setTotalGenerated(batchRes.totalGenerated);
          setHasMore(batchRes.hasMore);
          setRelaxation(batchRes.relaxationSuggestion);
          const clampedIdx = Math.max(
            0,
            Math.min(targetIdx - 1, batchRes.schedules.length - 1)
          );
          setActiveIndex(clampedIdx);
          pendingScrollIdxRef.current = clampedIdx;
        } catch (err) {
          if (!cancelled) {
            setError(err instanceof Error ? err.message : 'Error al abrir horario.');
            if (target) setPendingScheduleTarget(null);
          }
        } finally {
          if (!cancelled) setIsLoading(false);
        }
      })();
      return () => {
        cancelled = true;
      };
    }

    void fetchBatch(0, true);
    return () => {
      cancelled = true;
    };
  }, [solverConfig]); // eslint-disable-line react-hooks/exhaustive-deps

  const activeSchedule = schedules[activeIndex] ?? null;
  const activeOptionNumber = activeIndex + 1;

  // Persist currently viewed option index for this exact solver config
  useEffect(() => {
    if (!solverConfigKey || schedules.length === 0 || isLoading) return;
    setLastResultPosition(solverConfigKey, activeOptionNumber);
  }, [solverConfigKey, activeOptionNumber, schedules.length, isLoading, setLastResultPosition]);

  // Update Cuadrix context (include loaded option summaries + compact active schedule summary
  // so Cuadrix can ALWAYS see the exact schedule on screen and compare options like #1 vs #4).
  useEffect(() => {
    if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/app/generador/resultados')) {
      return;
    }
    const candidateIndices = new Set<number>();
    const maxLead = Math.min(schedules.length, 8);
    for (let i = 0; i < maxLead; i++) candidateIndices.add(i);
    for (let d = -2; d <= 2; d++) {
      const idx = activeIndex + d;
      if (idx >= 0 && idx < schedules.length) candidateIndices.add(idx);
    }
    const sortedIndices = Array.from(candidateIndices).sort((a, b) => a - b).slice(0, 12);
    const options = sortedIndices.map((idx) => {
      const s = schedules[idx];
      return {
        n: idx + 1,
        score: Number((s.totalScore ?? s.avgRealScore ?? 0).toFixed(2)),
        offeringIds: s.offeringIds,
      };
    });

    const summarizeSchedule = (s: ScheduleResult | null, optNum: number) => {
      if (!s) return null;
      const bySubj = new Map<
        string,
        {
          subject: string;
          prof: string;
          group: string;
          room: string | null;
          seats: string | null;
          score: number | null;
        }
      >();
      for (const b of s.blocks) {
        const key = `${b.subjectName}|${b.groupCode}`;
        if (!bySubj.has(key)) {
          bySubj.set(key, {
            subject: b.subjectName,
            prof: b.instructorName,
            group: b.groupCode,
            room: b.classroom ?? null,
            seats:
              b.seatsLeft !== null && b.seatsLeft !== undefined
                ? b.totalSeats
                  ? `${b.seatsLeft}/${b.totalSeats}`
                  : `${b.seatsLeft}`
                : null,
            score: typeof b.realScore === 'number' ? Number(b.realScore.toFixed(2)) : null,
          });
        }
      }
      return {
        n: optNum,
        totalScore: Number((s.totalScore ?? 0).toFixed(2)),
        avgRealScore: typeof s.avgRealScore === 'number' ? Number(s.avgRealScore.toFixed(2)) : null,
        gapMinutes: s.gapMinutes,
        daysUsed: s.daysUsed,
        classes: Array.from(bySubj.values()).slice(0, 10),
      };
    };

    setCuadrixContext({
      route: '/app/generador/resultados',
      schoolSlug: activeSchoolSlug,
      offeringIds: activeSchedule?.offeringIds ?? [],
      screenSnapshot: {
        activeOptionNumber: activeSchedule ? activeOptionNumber : null,
        totalGenerated,
        options,
        activeScheduleSummary: summarizeSchedule(activeSchedule, activeOptionNumber),
      },
    });
  }, [activeSchoolSlug, activeSchedule, activeIndex, activeOptionNumber, schedules, totalGenerated, setCuadrixContext]);

  // Right-side action buttons stay ALWAYS visible; only hide while holding touch/pointer anywhere
  const [isHoldingViewport, setIsHoldingViewport] = useState(false);
  const [showHoldHintPopup, setShowHoldHintPopup] = useState(false);
  const holdTimerRef = useRef<number | null>(null);
  const popupTimerRef = useRef<number | null>(null);
  const popupShownAtRef = useRef<number>(0);

  const mouseDragRef = useRef<{
    active: boolean;
    dragging: boolean;
    startY: number;
    startScrollTop: number;
    lastY: number;
    lastTime: number;
    velocityY: number;
    pointerId: number;
  } | null>(null);
  const suppressClickAfterDragRef = useRef(false);

  const handleViewportPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (holdTimerRef.current !== null) {
        window.clearTimeout(holdTimerRef.current);
      }
      holdTimerRef.current = window.setTimeout(() => {
        setIsHoldingViewport(true);
        // After 0.5s of the tutorial popup, holding dismisses it permanently (user learned the gesture!)
        if (showHoldHintPopup && Date.now() - popupShownAtRef.current >= 500) {
          if (popupTimerRef.current !== null) {
            window.clearTimeout(popupTimerRef.current);
            popupTimerRef.current = null;
          }
          setShowHoldHintPopup(false);
        }
      }, 120);

      // Enable click-and-drag vertical reel scrolling with mouse on desktop
      if (e.pointerType === 'mouse' && e.button === 0 && reelContainerRef.current) {
        const target = e.target as HTMLElement | null;
        if (target?.closest('button, a, input, textarea, select')) {
          return;
        }
        const now = performance.now();
        mouseDragRef.current = {
          active: true,
          dragging: false,
          startY: e.clientY,
          startScrollTop: reelContainerRef.current.scrollTop,
          lastY: e.clientY,
          lastTime: now,
          velocityY: 0,
          pointerId: e.pointerId,
        };
      }
    },
    [showHoldHintPopup]
  );

  const handleViewportPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = mouseDragRef.current;
    const el = reelContainerRef.current;
    if (!drag || !drag.active || e.pointerId !== drag.pointerId || !el) return;

    const dy = e.clientY - drag.startY;
    if (!drag.dragging) {
      if (Math.abs(dy) < 6) return;
      drag.dragging = true;
      suppressClickAfterDragRef.current = true;
      if (holdTimerRef.current !== null) {
        window.clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
      }
      setIsHoldingViewport(false);
      el.style.scrollSnapType = 'none';
      el.style.cursor = 'grabbing';
    }

    const now = performance.now();
    const dt = Math.max(1, now - drag.lastTime);
    drag.velocityY = (e.clientY - drag.lastY) / dt;
    drag.lastY = e.clientY;
    drag.lastTime = now;
    el.scrollTop = drag.startScrollTop - dy;
  }, []);

  const handleViewportPointerRelease = useCallback(() => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    setIsHoldingViewport(false);

    const drag = mouseDragRef.current;
    const el = reelContainerRef.current;
    mouseDragRef.current = null;
    if (!drag || !drag.dragging || !el) return;

    el.style.cursor = '';
    const pageH = Math.max(1, el.clientHeight);
    const startIdx = Math.round(drag.startScrollTop / pageH);
    const dy = el.scrollTop - drag.startScrollTop;
    const threshold = pageH * 0.14;
    let targetIdx = startIdx;

    if (dy > threshold || drag.velocityY < -0.45) {
      targetIdx = Math.min(schedules.length - 1, startIdx + 1);
    } else if (dy < -threshold || drag.velocityY > 0.45) {
      targetIdx = Math.max(0, startIdx - 1);
    } else {
      targetIdx = Math.max(0, Math.min(schedules.length - 1, Math.round(el.scrollTop / pageH)));
    }

    el.scrollTo({ top: targetIdx * pageH, behavior: 'smooth' });
    window.setTimeout(() => {
      if (reelContainerRef.current) {
        reelContainerRef.current.style.scrollSnapType = '';
      }
      suppressClickAfterDragRef.current = false;
    }, 320);
  }, [schedules.length]);

  const handleViewportClickCapture = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressClickAfterDragRef.current) {
      e.preventDefault();
      e.stopPropagation();
      suppressClickAfterDragRef.current = false;
    }
  }, []);

  useEffect(() => {
    return () => {
      if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
      if (popupTimerRef.current !== null) window.clearTimeout(popupTimerRef.current);
      if (singleTapTimerRef.current !== null) window.clearTimeout(singleTapTimerRef.current);
      if (doubleTapTimerRef.current !== null) window.clearTimeout(doubleTapTimerRef.current);
    };
  }, []);

  const anyOverlayOpen =
    profsOpen || compareOpen || savePickerOpen || Boolean(selectedBlockDetail);

  // Auto-open comparison modal immediately when the 2nd schedule is selected
  const prevCompareSchedLenRef = useRef(compareScheduleIds.length);
  useEffect(() => {
    const prev = prevCompareSchedLenRef.current;
    prevCompareSchedLenRef.current = compareScheduleIds.length;
    if (prev < 2 && compareScheduleIds.length === 2) {
      setCompareOpen(true);
    }
  }, [compareScheduleIds.length]);

  const closeScheduleCompare = useCallback(() => {
    prevCompareSchedLenRef.current = 0;
    setCompareOpen(false);
    clearCompareSchedules();
  }, [clearCompareSchedules]);

  // Helper to toggle schedule compare (max 2)
  const handleToggleScheduleCompare = useCallback(
    (scheduleId: string) => {
      const already = compareScheduleIds.includes(scheduleId);
      if (!already && compareScheduleIds.length >= 2) {
        toast.info('Solo puedes comparar 2 horarios a la vez.');
        return;
      }
      toggleCompareSchedule(scheduleId);
    },
    [compareScheduleIds, toggleCompareSchedule]
  );

  // Immediately dismiss hold-to-hide hint popup whenever any modal/sheet opens
  useEffect(() => {
    if (!anyOverlayOpen) return;
    if (popupTimerRef.current !== null) {
      window.clearTimeout(popupTimerRef.current);
      popupTimerRef.current = null;
    }
    setShowHoldHintPopup(false);
  }, [anyOverlayOpen]);

  // Show centered rounded-square hint popup for 3.5s ONLY when actively viewing results on mobile
  const lastPopupConfigKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isOnResultsRoute || anyOverlayOpen) {
      if (popupTimerRef.current !== null) {
        window.clearTimeout(popupTimerRef.current);
        popupTimerRef.current = null;
      }
      setShowHoldHintPopup(false);
      return;
    }
    if (!solverConfigKey || schedules.length === 0 || isLoading) return;
    if (lastPopupConfigKeyRef.current === solverConfigKey) return;
    lastPopupConfigKeyRef.current = solverConfigKey;
    popupShownAtRef.current = Date.now();
    setShowHoldHintPopup(true);
    if (popupTimerRef.current !== null) window.clearTimeout(popupTimerRef.current);
    popupTimerRef.current = window.setTimeout(() => {
      setShowHoldHintPopup(false);
      popupTimerRef.current = null;
    }, 3500);
    return () => {
      if (popupTimerRef.current !== null) {
        window.clearTimeout(popupTimerRef.current);
        popupTimerRef.current = null;
      }
    };
  }, [isOnResultsRoute, anyOverlayOpen, solverConfigKey, schedules.length, isLoading]);


  const triggerDoubleTapSave = useCallback(
    (schedule: ScheduleResult, optionNumber: number) => {
      if (!activeSchoolSlug) return;
      const alreadySaved = Boolean(
        isScheduleSaved(activeSchoolSlug, optionNumber, schedule.offeringIds)
      );
      const targetListId = lastUsedListId ?? DEFAULT_FOLDER_ID;
      const folder = scheduleFolders.find((f) => f.id === targetListId);
      if (!alreadySaved) {
        saveScheduleEntry({
          listId: folder?.id ?? DEFAULT_FOLDER_ID,
          name: `Horario #${optionNumber}`,
          schoolSlug: activeSchoolSlug,
          optionIndex: optionNumber,
          offeringIds: schedule.offeringIds,
          configSnapshot: getConfigSnapshot(),
        });
      }
      toast.success(
        alreadySaved
          ? `Ya guardado en "${folder?.name ?? 'Favoritos'}"`
          : `Guardado en "${folder?.name ?? 'Favoritos'}"`,
        {
          action: {
            label: 'Cambiar lista',
            onClick: () => setSavePickerOpen(true),
          },
          duration: 3200,
        }
      );
      setDoubleTapSaveBurst({ id: Date.now(), wasAlreadySaved: alreadySaved });
      if (doubleTapTimerRef.current !== null) window.clearTimeout(doubleTapTimerRef.current);
      doubleTapTimerRef.current = window.setTimeout(() => {
        setDoubleTapSaveBurst(null);
        doubleTapTimerRef.current = null;
      }, 850);
    },
    [
      activeSchoolSlug,
      isScheduleSaved,
      lastUsedListId,
      scheduleFolders,
      saveScheduleEntry,
      getConfigSnapshot,
    ]
  );

  const scrollToSlide = useCallback((targetIdx: number, smooth = true) => {
    const el = reelContainerRef.current;
    if (!el) return;
    const h = el.clientHeight;
    if (h <= 0) return;
    el.scrollTo({
      top: Math.max(0, targetIdx) * h,
      behavior: smooth ? 'smooth' : 'auto',
    });
  }, []);

  // Scroll immediately when hydrated from a saved schedule or share link
  useEffect(() => {
    if (pendingScrollIdxRef.current !== null && schedules.length > 0) {
      const idx = pendingScrollIdxRef.current;
      pendingScrollIdxRef.current = null;
      requestAnimationFrame(() => scrollToSlide(idx, false));
    }
  }, [schedules.length, scrollToSlide]);

  // Native cinema-filmstrip scroll listener: sync activeIndex & lazily fetch more batches
  const handleReelScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const el = reelContainerRef.current;
      if (!el || el.clientHeight <= 0) return;
      const idx = Math.max(
        0,
        Math.min(Math.round(el.scrollTop / el.clientHeight), Math.max(0, schedules.length - 1))
      );
      if (idx !== activeIndex) {
        setActiveIndex(idx);
        setSavePickerOpen(false);
      }
      if (hasMore && !isLoading && schedules.length - idx <= 5) {
        void fetchBatch(schedules.length, false, 12);
      }
    });
  }, [activeIndex, schedules.length, hasMore, isLoading, fetchBatch]);

  const goNext = useCallback(() => {
    if (activeIndex < schedules.length - 1) {
      const next = activeIndex + 1;
      scrollToSlide(next, true);
      if (hasMore && !isLoading && schedules.length - next <= 3) {
        void fetchBatch(schedules.length, false);
      }
    } else if (hasMore && !isLoading) {
      void fetchBatch(schedules.length, false).then(() => {
        requestAnimationFrame(() => scrollToSlide(activeIndex + 1, true));
      });
    }
  }, [activeIndex, schedules.length, hasMore, isLoading, fetchBatch, scrollToSlide]);

  const goPrev = useCallback(() => {
    if (activeIndex > 0) {
      scrollToSlide(activeIndex - 1, true);
    }
  }, [activeIndex, scrollToSlide]);

  // Stable ref-backed block selector so React.memo(CompactTimetable) NEVER re-renders on scroll
  const activeScheduleIdxRef = useRef(activeIndex);
  activeScheduleIdxRef.current = activeIndex;
  const schedulesRef = useRef(schedules);
  schedulesRef.current = schedules;
  const triggerDoubleTapSaveRef = useRef(triggerDoubleTapSave);
  triggerDoubleTapSaveRef.current = triggerDoubleTapSave;

  const handleSelectBlockStable = useCallback((detail: SelectedBlockDetail) => {
    const now = Date.now();
    if (now - lastTapAtRef.current < 260) {
      lastTapAtRef.current = 0;
      if (singleTapTimerRef.current !== null) {
        window.clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      const idx = activeScheduleIdxRef.current;
      const sched = schedulesRef.current[idx];
      if (sched) {
        triggerDoubleTapSaveRef.current(sched, idx + 1);
      }
      return;
    }
    lastTapAtRef.current = now;
    if (singleTapTimerRef.current !== null) {
      window.clearTimeout(singleTapTimerRef.current);
    }
    singleTapTimerRef.current = window.setTimeout(() => {
      singleTapTimerRef.current = null;
      setSelectedBlockDetail(detail);
    }, 240);
  }, []);

  // Keyboard ↑↓ navigation
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowDown' || e.key === 'j') {
        e.preventDefault();
        goNext();
      } else if (e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault();
        goPrev();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goNext, goPrev]);

  // Check if current schedule is saved (reacts to savedSchedules updates immediately)
  const existingSavedEntry = useMemo(() => {
    if (!activeSchoolSlug || !activeSchedule) return undefined;
    return isScheduleSaved(activeSchoolSlug, activeOptionNumber, activeSchedule.offeringIds);
  }, [activeSchoolSlug, activeSchedule, activeOptionNumber, isScheduleSaved, savedSchedules]);

  const handleSaveToFolder = (folderId: string, folderName: string) => {
    if (!activeSchedule || !activeSchoolSlug) return;
    if (existingSavedEntry) {
      removeScheduleEntry(existingSavedEntry.id);
    }
    saveScheduleEntry({
      listId: folderId,
      name: `Horario #${activeOptionNumber}`,
      schoolSlug: activeSchoolSlug,
      optionIndex: activeOptionNumber,
      offeringIds: activeSchedule.offeringIds,
      configSnapshot: getConfigSnapshot(),
    });
    setLastUsedListId(folderId);
    setSavePickerOpen(false);
    toast.success(`Guardado en "${folderName}"`);
  };

  const handleCreateFolderAndSave = () => {
    const trimmed = newFolderName.trim();
    if (!trimmed) return;
    const folder = createScheduleFolder(trimmed);
    setNewFolderName('');
    handleSaveToFolder(folder.id, folder.name);
  };

  const handleApplyRelaxation = (s: RelaxationSuggestion) => {
    if (s.type === 'allow_closed') {
      updateGenerator({ onlyWithQuota: false });
      toast.info('Se incluyeron grupos sin cupo.');
    } else if (s.type === 'unblock_slot') {
      updateGenerator({ disabledRangesByDay: [[], [], [], [], [], []] });
      toast.info('Se habilitaron todas las horas.');
    } else if (s.type === 'lower_score') {
      updateGenerator({
        maxFreeBlocks: null,
        minClassesPerDay: null,
        maxClassesPerDay: null,
      });
      toast.info('Se flexibilizaron los límites diarios.');
    } else {
      onBackToOptions();
    }
  };

  // Sorted unique professor cards:
  // 1. Course priority order (subjectTiers) -> 2. Score (desc) -> 3. Alphabetical
  const professorCards = useMemo<ProfessorCardItem[]>(() => {
    if (!activeSchedule) return [];
    const tierOrder = new Map<string, number>();
    let rank = 0;
    for (const tier of subjectTiers) {
      for (const sid of tier) {
        if (!tierOrder.has(sid)) {
          tierOrder.set(sid, rank);
          rank += 1;
        }
      }
    }
    for (const sid of selectedSubjectIds) {
      if (!tierOrder.has(sid)) {
        tierOrder.set(sid, rank);
        rank += 1;
      }
    }

    const seen = new Map<string, ProfessorCardItem>();
    for (const b of activeSchedule.blocks) {
      if (!b.instructorId) continue;
      const key = `${b.instructorId}|${b.subjectId}`;
      if (!seen.has(key)) {
        const colorIndex =
          subjectColors[b.subjectId] ?? b.colorIndex ?? 0;
        seen.set(key, {
          instructorId: b.instructorId,
          instructorName: b.instructorName,
          subjectId: b.subjectId,
          subjectName: b.subjectName,
          colorIndex,
          realScore: b.realScore,
          tierRank: tierOrder.get(b.subjectId) ?? 999,
        });
      }
    }

    return Array.from(seen.values()).sort((a, b) => {
      const aRated = typeof a.realScore === 'number' && Number.isFinite(a.realScore);
      const bRated = typeof b.realScore === 'number' && Number.isFinite(b.realScore);
      if (aRated && !bRated) return -1;
      if (!aRated && bRated) return 1;
      if (aRated && bRated && a.realScore !== b.realScore) {
        return (b.realScore as number) - (a.realScore as number);
      }
      return a.instructorName.localeCompare(b.instructorName, 'es-MX');
    });
  }, [activeSchedule, subjectTiers, selectedSubjectIds, subjectColors]);

  // Comparison pool (up to 5 schedules)
  const comparedEntries = useMemo(() => {
    const out: Array<{ id: string; result: ScheduleResult; optionIndex: number }> = [];
    for (const id of compareScheduleIds) {
      const cached = scheduleCache[id];
      if (cached) {
        out.push({ id, result: cached.result, optionIndex: cached.optionIndex });
        continue;
      }
      const idx = schedules.findIndex((s) => s.id === id);
      if (idx !== -1) {
        out.push({ id, result: schedules[idx], optionIndex: idx + 1 });
      }
    }
    return out;
  }, [compareScheduleIds, scheduleCache, schedules]);

  // Keep compareSlotA / compareSlotB valid inside comparedEntries
  useEffect(() => {
    if (comparedEntries.length === 0) {
      setCompareSlotA(null);
      setCompareSlotB(null);
      return;
    }
    if (!compareSlotA || !comparedEntries.some((e) => e.id === compareSlotA)) {
      setCompareSlotA(comparedEntries[0].id);
    }
    if (
      comparedEntries.length >= 2 &&
      (!compareSlotB ||
        compareSlotB === compareSlotA ||
        !comparedEntries.some((e) => e.id === compareSlotB))
    ) {
      const second = comparedEntries.find((e) => e.id !== compareSlotA);
      setCompareSlotB(second?.id ?? null);
    }
  }, [comparedEntries, compareSlotA, compareSlotB]);

  const entryA = comparedEntries.find((e) => e.id === compareSlotA) ?? comparedEntries[0] ?? null;
  const entryB =
    comparedEntries.find((e) => e.id === compareSlotB && e.id !== entryA?.id) ??
    comparedEntries.find((e) => e.id !== entryA?.id) ??
    null;

  const hasQuotaData = Boolean(schoolMeta?.hasQuotaData);

  if (isLoading && schedules.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-3 text-[var(--text-secondary)]">
        <Loader2 className="w-6 h-6 animate-spin text-[var(--accent-gold)]" strokeWidth={1.5} />
        <p className="text-sm">Calculando mejores horarios…</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="h-full flex items-center justify-center p-4">
        <div className="max-w-md w-full rounded-xl border border-[var(--status-conflict)]/40 bg-[var(--status-conflict)]/10 p-6 text-center space-y-3">
          <AlertCircle className="w-6 h-6 mx-auto text-[var(--status-conflict)]" strokeWidth={1.5} />
          <p className="text-sm text-[var(--text-primary)]">{error}</p>
          <button
            type="button"
            onClick={() => void fetchBatch(0, true)}
            className="rounded-lg bg-[var(--accent-ivory)] px-4 py-2 text-xs font-semibold text-[var(--text-on-ivory)]"
          >
            Reintentar
          </button>
        </div>
      </div>
    );
  }

  if (!activeSchedule) {
    return (
      <div className="h-full flex items-center justify-center p-4">
        <div className="max-w-md w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-7 text-center space-y-4">
          <AlertCircle className="w-7 h-7 mx-auto text-[var(--status-warn)]" strokeWidth={1.5} />
          <div className="space-y-1">
            <h2 className="font-display text-xl text-[var(--text-primary)]">
              No encontramos horarios con estas reglas
            </h2>
            <p className="text-sm text-[var(--text-secondary)]">
              {relaxation?.description ??
                'Intenta flexibilizar los horarios permitidos, cupos o profesores bloqueados.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {relaxation && (
              <button
                type="button"
                onClick={() => handleApplyRelaxation(relaxation)}
                className="rounded-lg bg-[var(--accent-ivory)] px-4 py-2 text-xs font-semibold text-[var(--text-on-ivory)]"
              >
                {relaxation.label}
              </button>
            )}
            <button
              type="button"
              onClick={onBackToOptions}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2 text-xs font-medium text-[var(--text-primary)]"
            >
              Volver a ajustes
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative h-full min-h-0 w-full overflow-hidden">
      {/* Native Cinema-Filmstrip Vertical Reel Container (scroll-snap, zero scrollbar, 2 reels visible while dragging!) */}
      <div
        ref={reelContainerRef}
        onScroll={handleReelScroll}
        onPointerDown={handleViewportPointerDown}
        onPointerMove={handleViewportPointerMove}
        onPointerUp={handleViewportPointerRelease}
        onPointerCancel={handleViewportPointerRelease}
        onPointerLeave={handleViewportPointerRelease}
        onClickCapture={handleViewportClickCapture}
        className="reel-no-scrollbar h-full w-full overflow-y-scroll snap-y snap-mandatory overscroll-y-contain select-none md:cursor-grab"
      >
        {schedules.map((slideSchedule, slideIdx) => {
          const slideOptionNumber = slideIdx + 1;
          // Render window: only mount current + adjacent slides (3 total) for smooth 60fps desktop scroll
          if (Math.abs(slideIdx - activeIndex) > 1) {
            return (
              <section
                key={slideSchedule.id}
                data-reel-index={slideIdx}
                className="h-full w-full shrink-0 snap-start snap-always [contain:layout_paint_style]"
              />
            );
          }
          const slideSavedEntry = activeSchoolSlug
            ? isScheduleSaved(activeSchoolSlug, slideOptionNumber, slideSchedule.offeringIds)
            : undefined;
          const slideIsSaved = Boolean(slideSavedEntry);
          const slideInCompare = compareScheduleIds.includes(slideSchedule.id);
          const isCurrentSlide = slideIdx === activeIndex;

          const toggleSlideSave = () => {
            if (!activeSchoolSlug) return;
            if (slideSavedEntry) {
              removeScheduleEntry(slideSavedEntry.id);
              toast.info('Horario eliminado de tus guardados.');
              return;
            }
            const targetListId = lastUsedListId ?? DEFAULT_FOLDER_ID;
            const folder = scheduleFolders.find((f) => f.id === targetListId);
            saveScheduleEntry({
              listId: folder?.id ?? DEFAULT_FOLDER_ID,
              name: `Horario #${slideOptionNumber}`,
              schoolSlug: activeSchoolSlug,
              optionIndex: slideOptionNumber,
              offeringIds: slideSchedule.offeringIds,
              configSnapshot: getConfigSnapshot(),
            });
            toast.success(`Guardado en "${folder?.name ?? 'Favoritos'}"`, {
              action: {
                label: 'Cambiar lista',
                onClick: () => {
                  setActiveIndex(slideIdx);
                  setSavePickerOpen(true);
                },
              },
              duration: 3200,
            });
          };

          const shareSlide = async () => {
            if (!activeSchoolSlug) return;
            const hash = buildShareHash('s', {
              school: activeSchoolSlug,
              opt: slideOptionNumber,
              o: slideSchedule.offeringIds,
              cfg: getConfigSnapshot(),
            });
            const url = `${window.location.origin}/open${hash}`;
            const shareTitle = `Horario #${slideOptionNumber} · Cuadria`;
            const shareText = `Mira esta opción de horario (${schoolMeta?.name ?? getSchoolShortName(activeSchoolSlug)})`;

            if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
              try {
                await navigator.share({ title: shareTitle, text: shareText, url });
                return;
              } catch (err) {
                if (err instanceof DOMException && err.name === 'AbortError') return;
                // Fall through to clipboard if native share fails for another reason
              }
            }

            try {
              await navigator.clipboard.writeText(url);
              toast.success('Enlace copiado al portapapeles.');
            } catch {
              toast.info(`Comparte este enlace: ${url}`);
            }
          };

          const downloadSlidePdf = () => {
            if (!activeSchoolSlug) return;
            try {
              const shareHash = buildShareHash('s', {
                school: activeSchoolSlug,
                opt: slideOptionNumber,
                o: slideSchedule.offeringIds,
                cfg: getConfigSnapshot(),
              });
              exportSchedulePdf({
                optionNumber: slideOptionNumber,
                schoolName: schoolMeta?.name ?? getSchoolShortName(activeSchoolSlug),
                term: schoolMeta?.currentTerm,
                blocks: slideSchedule.blocks,
                colorMap: subjectColors,
                shareUrl: `${window.location.origin}/open${shareHash}`,
              });
              toast.success(`PDF descargado: Horario #${slideOptionNumber}`);
            } catch {
              toast.error('No se pudo generar el PDF.');
            }
          };

          return (
            <section
              key={slideSchedule.id}
              data-reel-index={slideIdx}
              className="relative h-full w-full shrink-0 snap-start snap-always flex flex-col max-w-7xl mx-auto px-0 md:px-5 pt-0 md:pt-2 pb-0 md:pb-4 gap-0 md:gap-2.5 overflow-hidden [contain:layout_paint_style]"
            >
              {/* Clean Desktop Action Bar (moves with the reel!) */}
              <div className="hidden md:flex shrink-0 items-center justify-between gap-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-2.5">
                <div className="flex items-center gap-3 min-w-0">
                  <DynamicStar
                    score={slideSchedule.totalScore ?? slideSchedule.avgRealScore}
                    size="md"
                  />

                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="flex flex-col leading-none">
                      <span className="text-[9px] font-semibold uppercase tracking-[0.14em] text-[var(--accent-gold)]">
                        Opción
                      </span>
                      <h1 className="font-display text-2xl font-semibold leading-none text-[var(--text-primary)] whitespace-nowrap tabular-nums mt-0.5">
                        #{slideOptionNumber}
                      </h1>
                    </div>
                    <span className="inline-flex items-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-0.5 font-mono text-[11px] font-medium text-[var(--text-secondary)] whitespace-nowrap tabular-nums">
                      de {totalGenerated.toLocaleString('es-MX')}
                    </span>
                  </div>
                </div>

                <div className="relative flex items-center gap-2 shrink-0">
                  {/* Split Save Button + YouTube-style List Popover */}
                  <div className="inline-flex">
                    <button
                      type="button"
                      onClick={toggleSlideSave}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-l-lg border px-3 py-1.5 text-xs font-medium',
                        slideIsSaved
                          ? 'border-[var(--accent-gold)] bg-[var(--accent-gold-muted)] text-[var(--accent-gold)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[var(--accent-gold)]'
                      )}
                    >
                      <Bookmark
                        className={cn('w-3.5 h-3.5', slideIsSaved && 'fill-[var(--accent-gold)]')}
                        strokeWidth={1.5}
                      />
                      <span>{slideIsSaved ? 'Guardado' : 'Guardar'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveIndex(slideIdx);
                        setSavePickerOpen((v) => !v);
                      }}
                      className={cn(
                        'inline-flex items-center rounded-r-lg border-y border-r px-1.5 py-1.5',
                        slideIsSaved
                          ? 'border-[var(--accent-gold)] bg-[var(--accent-gold-muted)] text-[var(--accent-gold)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      )}
                      aria-label="Elegir carpeta"
                    >
                      <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} />
                    </button>
                  </div>

                  <AnimatePresence>
                    {savePickerOpen && isCurrentSlide && (
                      <motion.div
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: 4 }}
                        transition={{ duration: 0.14 }}
                        className="absolute right-0 top-full mt-2 w-64 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3 z-50 shadow-xl space-y-2"
                      >
                        <div className="flex items-center justify-between">
                          <p className="text-xs font-semibold text-[var(--text-primary)]">
                            Guardar en…
                          </p>
                          <button
                            type="button"
                            onClick={() => setSavePickerOpen(false)}
                            className="p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                          >
                            <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                          </button>
                        </div>

                        <div className="max-h-40 overflow-y-auto space-y-1">
                          {scheduleFolders.map((folder) => {
                            const checked = slideSavedEntry?.listId === folder.id;
                            return (
                              <button
                                key={folder.id}
                                type="button"
                                onClick={() => handleSaveToFolder(folder.id, folder.name)}
                                className={cn(
                                  'w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs',
                                  checked
                                    ? 'bg-[var(--accent-gold-muted)] text-[var(--accent-gold)] font-medium'
                                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
                                )}
                              >
                                <span className="truncate">{folder.name}</span>
                                {checked && <Check className="w-3.5 h-3.5 shrink-0" strokeWidth={2} />}
                              </button>
                            );
                          })}
                        </div>

                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            handleCreateFolderAndSave();
                          }}
                          className="flex gap-1.5 pt-2 border-t border-[var(--border-hairline)]"
                        >
                          <input
                            type="text"
                            value={newFolderName}
                            onChange={(e) => setNewFolderName(e.target.value)}
                            placeholder="Nueva carpeta..."
                            className="flex-1 min-w-0 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-gold)]"
                          />
                          <button
                            type="submit"
                            className="inline-flex items-center justify-center rounded-md bg-[var(--accent-ivory)] px-2 py-1 text-[var(--text-on-ivory)]"
                            aria-label="Crear carpeta y guardar"
                          >
                            <Plus className="w-3.5 h-3.5" strokeWidth={2} />
                          </button>
                        </form>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  <button
                    type="button"
                    onClick={() => handleToggleScheduleCompare(slideSchedule.id)}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium',
                      slideInCompare
                        ? 'border-[var(--accent-gold)] bg-[var(--accent-gold-muted)] text-[var(--accent-gold)]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[var(--accent-gold)]'
                    )}
                  >
                    <GitCompare className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>
                      {slideInCompare
                        ? 'Elegido 1/2'
                        : compareScheduleIds.length === 1
                          ? 'Comp. 1/2'
                          : 'Comparar'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setActiveIndex(slideIdx);
                      setProfsOpen((v) => !v);
                    }}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium',
                      profsOpen && isCurrentSlide
                        ? 'border-[var(--accent-gold)] bg-[var(--accent-gold-muted)] text-[var(--accent-gold)]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[var(--accent-gold)]'
                    )}
                  >
                    <Users className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>Profesores</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void shareSlide()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent-gold)]"
                  >
                    <Share2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>Compartir</span>
                  </button>

                  <button
                    type="button"
                    onClick={downloadSlidePdf}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    title="Descargar PDF directo"
                  >
                    <FileDown className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>PDF</span>
                  </button>

                  <button
                    type="button"
                    onClick={onBackToOptions}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-ivory)] px-3.5 py-2 text-xs sm:text-sm font-semibold text-[var(--text-on-ivory)] hover:opacity-90"
                    title="Regresar a ajustes"
                  >
                    <SlidersHorizontal className="w-4 h-4" strokeWidth={1.85} />
                    <span>Regresar a ajustes</span>
                  </button>
                </div>
              </div>

              {/* Main Slide Content */}
              <div className="relative flex-1 min-h-0 flex gap-2 md:gap-3 overflow-hidden">
                <div className="flex-1 min-w-0 min-h-0 flex flex-col rounded-none border-0 md:rounded-xl md:border md:border-[var(--border-hairline)] bg-[var(--bg-canvas)] md:bg-[var(--bg-surface)] overflow-hidden">
                  <div
                    className="flex-1 min-h-0 overflow-hidden relative rounded-b-2xl rounded-t-2xl md:rounded-none bg-[var(--bg-surface)]"
                    onClick={(e) => {
                      // Ignore clicks that originated inside a subject block (handled by onSelectBlock)
                      if ((e.target as HTMLElement | null)?.closest('[role="button"]')) {
                        return;
                      }
                      const now = Date.now();
                      if (now - lastTapAtRef.current < 260) {
                        lastTapAtRef.current = 0;
                        if (singleTapTimerRef.current !== null) {
                          window.clearTimeout(singleTapTimerRef.current);
                          singleTapTimerRef.current = null;
                        }
                        triggerDoubleTapSave(slideSchedule, slideOptionNumber);
                        return;
                      }
                      lastTapAtRef.current = now;
                    }}
                  >
                    <CompactTimetable
                      schedule={slideSchedule}
                      hasQuotaData={hasQuotaData}
                      subjectColors={subjectColors}
                      onSelectBlock={handleSelectBlockStable}
                    />

                    {/* Instagram-style double-tap save burst animation */}
                    <AnimatePresence>
                      {doubleTapSaveBurst && isCurrentSlide && (
                        <motion.div
                          key={doubleTapSaveBurst.id}
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.2 }}
                          className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center"
                        >
                          <motion.div
                            initial={{ scale: 0.4, opacity: 0.85 }}
                            animate={{ scale: 1.9, opacity: 0 }}
                            transition={{ duration: 0.65, ease: [0.22, 1, 0.36, 1] }}
                            className="absolute h-24 w-24 rounded-full border-2 border-[var(--accent-gold)]"
                          />
                          <motion.div
                            initial={{ scale: 0.35, rotate: -14, opacity: 0 }}
                            animate={{ scale: [0.35, 1.22, 1.0], rotate: [-14, 6, 0], opacity: [0, 1, 1] }}
                            exit={{ scale: 0.9, y: -16, opacity: 0 }}
                            transition={{ duration: 0.48, ease: [0.22, 1, 0.36, 1] }}
                            className="flex flex-col items-center gap-1.5 rounded-2xl border border-[var(--accent-gold)]/45 bg-[#171614]/80 px-5 py-4 shadow-[0_12px_36px_rgba(0,0,0,0.45)]"
                          >
                            <Bookmark
                              className="h-11 w-11 text-[var(--accent-gold)] fill-[var(--accent-gold)] drop-shadow-[0_4px_12px_rgba(212,163,89,0.5)]"
                              strokeWidth={1.6}
                            />
                            <span className="text-xs font-semibold tracking-wide text-[#FAF7F2]">
                              {doubleTapSaveBurst.wasAlreadySaved ? 'Ya está guardado' : '¡Guardado!'}
                            </span>
                          </motion.div>
                        </motion.div>
                      )}
                    </AnimatePresence>

              {/* Option B — Single Unified Rounded Rectangle Panel (always visible, collapses downward & docks flush to right edge) */}
              <div
                onPointerDown={(e) => e.stopPropagation()}
                onPointerUp={(e) => e.stopPropagation()}
                className={cn(
                  'absolute bottom-2.5 z-20 flex md:hidden flex-col items-center bg-[#171614]/65 border border-white/15 shadow-[0_8px_24px_rgba(0,0,0,0.38)] transition-all duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]',
                  panelCollapsed
                    ? 'right-0 rounded-l-lg rounded-r-none border-r-0 px-0 py-0.5'
                    : 'right-2 rounded-xl px-1.5 py-2',
                  isHoldingViewport
                    ? 'opacity-0 translate-x-3 pointer-events-none [&_button]:!pointer-events-none'
                    : 'opacity-100 translate-x-0 pointer-events-auto'
                )}
              >
                <div
                  className={cn(
                    'flex flex-col items-center gap-2 overflow-hidden transition-all duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]',
                    panelCollapsed
                      ? 'max-h-0 max-w-0 opacity-0 translate-y-4 translate-x-2 pointer-events-none'
                      : 'max-h-[300px] max-w-[64px] opacity-100 translate-y-0 translate-x-0 pb-1.5'
                  )}
                >
                  {[
                    {
                      label: slideIsSaved ? 'Listo' : 'Guardar',
                      icon: Bookmark,
                      onClick: toggleSlideSave,
                      active: slideIsSaved,
                      filled: slideIsSaved,
                    },
                    {
                      label: slideInCompare
                        ? 'Elegido 1/2'
                        : compareScheduleIds.length === 1
                          ? 'Comp. 1/2'
                          : 'Comparar',
                      icon: GitCompare,
                      onClick: () => {
                        if (compareScheduleIds.length >= 2) {
                          setCompareOpen(true);
                        } else {
                          handleToggleScheduleCompare(slideSchedule.id);
                        }
                      },
                      active: slideInCompare,
                      filled: false,
                    },
                    {
                      label: 'Profes',
                      icon: Users,
                      onClick: () => {
                        setActiveIndex(slideIdx);
                        setProfsOpen(true);
                      },
                      active: profsOpen && isCurrentSlide,
                      filled: false,
                    },
                    {
                      label: 'Compartir',
                      icon: Share2,
                      onClick: () => void shareSlide(),
                      active: false,
                      filled: false,
                    },
                    {
                      label: 'PDF',
                      icon: FileDown,
                      onClick: downloadSlidePdf,
                      active: false,
                      filled: false,
                    },
                  ].map(({ label, icon: Icon, onClick, active, filled }) => (
                    <button
                      key={label}
                      type="button"
                      tabIndex={panelCollapsed ? -1 : 0}
                      onClick={onClick}
                      className={cn(
                        'flex h-11 w-12 flex-col items-center justify-center gap-0.5 rounded-lg transition-all active:scale-90',
                        active
                          ? 'bg-[var(--accent-gold)]/25 text-[var(--accent-gold)]'
                          : 'text-white hover:bg-white/10'
                      )}
                      aria-label={label}
                    >
                      <Icon
                        className={cn('w-[18px] h-[18px]', filled && 'fill-[var(--accent-gold)]')}
                        strokeWidth={1.6}
                      />
                      <span className="text-[8.5px] font-semibold leading-none tracking-[0.01em]">
                        {label}
                      </span>
                    </button>
                  ))}
                </div>

                {/* Single persistent toggle arrow at fixed bottom height — flips horizontally in place */}
                <button
                  type="button"
                  onClick={() => setPanelCollapsed((v) => !v)}
                  className={cn(
                    'flex items-center justify-center rounded-lg text-white/70 hover:bg-white/10 hover:text-white transition-all duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-90',
                    panelCollapsed
                      ? 'h-9 w-5 rounded-l-lg rounded-r-none'
                      : 'h-8 w-12 border-t border-white/10 pt-1 rounded-t-none'
                  )}
                  aria-label={panelCollapsed ? 'Mostrar controles' : 'Ocultar controles'}
                >
                  <ChevronRight
                    className="w-3.5 h-3.5 transition-transform duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]"
                    style={{
                      transform: panelCollapsed ? 'rotateY(180deg)' : 'rotateY(0deg)',
                    }}
                    strokeWidth={2.2}
                  />
                </button>
              </div>
                  </div>

                  {/* Editorial Mobile Reel Footer — seamless rounded dark card rising from bottom */}
                  <div className="md:hidden shrink-0 bg-[var(--bg-canvas)] rounded-t-2xl px-3 pt-2.5 pb-1.5">
                    <div className="flex items-center justify-between gap-2.5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <DynamicStar
                          score={slideSchedule.totalScore ?? slideSchedule.avgRealScore}
                          size="sm"
                        />
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="flex flex-col leading-none">
                            <span className="text-[8.5px] font-semibold uppercase tracking-[0.14em] text-[var(--accent-gold)]">
                              Opción
                            </span>
                            <span className="font-display text-[20px] leading-none font-semibold text-[var(--text-primary)] whitespace-nowrap tabular-nums mt-0.5">
                              #{slideOptionNumber}
                            </span>
                          </div>
                          <span className="inline-flex items-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--text-secondary)] whitespace-nowrap tabular-nums">
                            de {totalGenerated.toLocaleString('es-MX')}
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={onBackToOptions}
                        className="shrink-0 inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent-ivory)] px-3 py-1.5 text-[11.5px] font-semibold text-[var(--text-on-ivory)] shadow-xs active:scale-95 transition-transform"
                        aria-label="Regresar a ajustes"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" strokeWidth={2} />
                        <span>Ajustes</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Desktop Toggleable Professor Cards Drawer */}
                <AnimatePresence initial={false}>
                  {profsOpen && isCurrentSlide && (
                    <motion.aside
                      initial={{ opacity: 0, width: 0 }}
                      animate={{ opacity: 1, width: 276 }}
                      exit={{ opacity: 0, width: 0 }}
                      transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                      className="hidden md:flex shrink-0 flex-col rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden min-h-0"
                    >
                      <div className="shrink-0 flex items-center justify-between px-3.5 py-2.5 border-b border-[var(--border-hairline)]">
                        <h2 className="text-xs font-semibold text-[var(--text-primary)]">
                          Profesores ({professorCards.length})
                        </h2>
                        <button
                          type="button"
                          onClick={() => setProfsOpen(false)}
                          className="p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                          aria-label="Cerrar panel de profesores"
                        >
                          <X className="w-4 h-4" strokeWidth={1.5} />
                        </button>
                      </div>
                      <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2">
                        {professorCards.map((p) => (
                          <ProfessorHoverCard
                            key={`${p.instructorId}-${p.subjectId}`}
                            prof={p}
                            profileCache={profileCacheRef}
                            onSelectProfessor={() => setProfsOpen(false)}
                          />
                        ))}
                      </div>
                    </motion.aside>
                  )}
                </AnimatePresence>
              </div>


            </section>
          );
        })}

        {/* Final relaxation slide inside the filmstrip when all options are exhausted */}
        {!hasMore && relaxation && (
          <section className="h-full w-full shrink-0 snap-start snap-always flex items-center justify-center p-6">
            <div className="max-w-md w-full rounded-xl border border-[var(--status-warn)]/40 bg-[var(--bg-surface)] p-6 text-center space-y-3">
              <p className="font-display text-xl font-medium text-[var(--text-primary)]">
                Fin de las opciones actuales
              </p>
              <p className="text-xs text-[var(--text-secondary)]">
                <span className="font-semibold text-[var(--status-warn)]">{relaxation.label}:</span>{' '}
                {relaxation.description}
              </p>
              <div className="flex items-center justify-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => handleApplyRelaxation(relaxation)}
                  className="rounded-lg bg-[var(--accent-ivory)] px-4 py-2 text-xs font-semibold text-[var(--text-on-ivory)]"
                >
                  Aplicar ajuste
                </button>
                <button
                  type="button"
                  onClick={onBackToOptions}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2 text-xs font-medium text-[var(--text-primary)]"
                >
                  Volver a ajustes
                </button>
              </div>
            </div>
          </section>
        )}
      </div>

      {/* Subtle auto-relaxation banner fallback removed — rendered as final filmstrip slide above */}
      {false && !hasMore && activeIndex === schedules.length - 1 && relaxation && (
        <div className="shrink-0 rounded-xl border border-[var(--status-warn)]/40 bg-[var(--status-warn)]/10 px-4 py-2 flex items-center justify-between gap-3">
          <p className="text-xs text-[var(--text-primary)] truncate">
            <span className="font-semibold">{relaxation?.label}:</span>{' '}
            <span className="text-[var(--text-secondary)]">{relaxation?.description}</span>
          </p>
          <button
            type="button"
            onClick={() => relaxation && handleApplyRelaxation(relaxation)}
            className="shrink-0 rounded-lg bg-[var(--accent-ivory)] px-3 py-1 text-xs font-semibold text-[var(--text-on-ivory)]"
          >
            Aplicar
          </button>
        </div>
      )}

      {/* Portaled modals/bottom-sheets escape KeepAliveAppShell's CSS transform containing block */}
      {typeof document !== 'undefined' && createPortal(
        <>
      {/* Mobile Bottom Sheet for changing save folder/list (triggered from toast action) */}
      <AnimatePresence>
        {savePickerOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="md:hidden fixed inset-0 z-50 bg-black/65 flex items-end"
            onClick={() => setSavePickerOpen(false)}
          >
            <motion.div
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-h-[65dvh] rounded-t-2xl border-t border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 flex flex-col gap-3"
            >
              <div className="shrink-0 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  Guardar en lista
                </h2>
                <button
                  type="button"
                  onClick={() => setSavePickerOpen(false)}
                  aria-label="Cerrar"
                >
                  <X className="w-5 h-5 text-[var(--text-secondary)]" strokeWidth={1.5} />
                </button>
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5">
                {scheduleFolders.map((folder) => {
                  const isInFolder = existingSavedEntry?.listId === folder.id;
                  const count = savedSchedules.filter((s) => s.listId === folder.id).length;
                  return (
                    <button
                      key={folder.id}
                      type="button"
                      onClick={() => handleSaveToFolder(folder.id, folder.name)}
                      className={cn(
                        'w-full flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-left text-sm transition-colors',
                        isInFolder
                          ? 'border-[var(--accent-gold)] bg-[var(--accent-gold-muted)] text-[var(--accent-gold)] font-semibold'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      )}
                    >
                      <span className="truncate">{folder.name}</span>
                      <span className="flex items-center gap-2 shrink-0">
                        <span
                          className={cn(
                            'rounded-full px-2 py-0.5 font-mono text-[11px] tabular-nums',
                            isInFolder
                              ? 'bg-[var(--accent-gold)]/20 text-[var(--accent-gold)]'
                              : 'bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                          )}
                        >
                          {count}
                        </span>
                        {isInFolder && <Check className="w-4 h-4 shrink-0" strokeWidth={2} />}
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="shrink-0 flex items-center gap-2 pt-2 border-t border-[var(--border-hairline)]">
                <input
                  type="text"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleCreateFolderAndSave();
                  }}
                  placeholder="Nueva lista…"
                  className="flex-1 min-w-0 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-gold)]"
                />
                <button
                  type="button"
                  onClick={handleCreateFolderAndSave}
                  className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-[var(--accent-ivory)] px-3 py-2 text-xs font-semibold text-[var(--text-on-ivory)]"
                >
                  <Plus className="w-4 h-4" strokeWidth={2} />
                  <span>Crear</span>
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Mobile Bottom Sheet for Professor Cards */}
      <AnimatePresence>
        {profsOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="md:hidden fixed inset-0 z-50 bg-black/65 flex items-end"
            onClick={() => setProfsOpen(false)}
          >
            <motion.div
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-h-[72dvh] rounded-t-2xl border-t border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 flex flex-col gap-3"
            >
              <div className="shrink-0 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  Profesores ({professorCards.length})
                </h2>
                <button
                  type="button"
                  onClick={() => setProfsOpen(false)}
                  aria-label="Cerrar"
                >
                  <X className="w-5 h-5 text-[var(--text-secondary)]" strokeWidth={1.5} />
                </button>
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pb-2">
                {professorCards.map((p) => (
                  <ProfessorHoverCard
                    key={`${p.instructorId}-${p.subjectId}`}
                    prof={p}
                    profileCache={profileCacheRef}
                    onSelectProfessor={() => setProfsOpen(false)}
                  />
                ))}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Side-by-Side Comparison Modal (2 visible simultaneously, up to 5 pills) */}
      <AnimatePresence>
        {compareOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-black/75 p-0 md:p-4 flex items-center justify-center"
            onClick={closeScheduleCompare}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.97 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.97 }}
              transition={{ duration: 0.16 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full md:max-w-6xl h-dvh md:h-[88dvh] rounded-none md:rounded-2xl border-0 md:border md:border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2 md:p-4 flex flex-col gap-2 md:gap-3 overflow-hidden"
            >
              {/* Clean Comparison Header (no selector pills, max 2 schedules) */}
              <div className="shrink-0 flex items-center justify-between gap-2 pb-2 border-b border-[var(--border-hairline)]">
                <div className="flex items-center gap-2 min-w-0">
                  <GitCompare className="w-4 h-4 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.5} />
                  <h2 className="font-display text-lg text-[var(--text-primary)] truncate">
                    Comparar horarios
                  </h2>
                </div>

                <button
                  type="button"
                  onClick={closeScheduleCompare}
                  className="shrink-0 p-1.5 rounded-lg border border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  aria-label="Cerrar comparación"
                >
                  <X className="w-4 h-4" strokeWidth={1.5} />
                </button>
              </div>

              {/* 2-Schedule Side-by-Side (Desktop) / Stacked (Mobile) */}
              {comparedEntries.length === 0 ? (
                <div className="flex-1 flex items-center justify-center text-sm text-[var(--text-muted)]">
                  Agrega al menos 2 horarios para comparar.
                </div>
              ) : (
                <div className="flex-1 min-h-0 flex flex-col md:grid md:grid-cols-2 gap-2 md:gap-3 overflow-hidden">
                  {entryA && (
                    <div className="flex-1 min-h-0 flex flex-col rounded-xl border border-[var(--accent-gold)]/45 bg-[var(--bg-surface)] overflow-hidden">
                      <div className="shrink-0 flex items-center justify-between px-3 py-1.5 md:py-2 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)]">
                        <span className="font-display text-sm md:text-base text-[var(--text-primary)]">
                          Opción #{entryA.optionIndex}
                        </span>
                        <span className="font-mono text-[10px] font-semibold text-[var(--accent-gold)]">
                          A
                        </span>
                      </div>
                      <div className="flex-1 min-h-0">
                        <CompactTimetable
                          schedule={entryA.result}
                          hasQuotaData={hasQuotaData}
                          subjectColors={subjectColors}
                          compact
                        />
                      </div>
                    </div>
                  )}

                  {entryB ? (
                    <div className="flex-1 min-h-0 flex flex-col rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden">
                      <div className="shrink-0 flex items-center justify-between px-3 py-1.5 md:py-2 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)]">
                        <span className="font-display text-sm md:text-base text-[var(--text-primary)]">
                          Opción #{entryB.optionIndex}
                        </span>
                        <span className="font-mono text-[10px] font-semibold text-[var(--text-secondary)]">
                          B
                        </span>
                      </div>
                      <div className="flex-1 min-h-0">
                        <CompactTimetable
                          schedule={entryB.result}
                          hasQuotaData={hasQuotaData}
                          subjectColors={subjectColors}
                          compact
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="flex-1 min-h-0 flex items-center justify-center rounded-xl border border-dashed border-[var(--border-hairline)] text-xs text-[var(--text-muted)]">
                      Selecciona otro horario para comparar.
                    </div>
                  )}
                </div>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Class Block Detail Sheet (Mobile bottom sheet / Desktop modal) — keeps professor profiles inside Profes list */}
      <AnimatePresence>
        {selectedBlockDetail && (() => {
          const { block, colorHex, allSessions } = selectedBlockDetail;
          const quotaStatus = getQuotaStatus(block.seatsLeft, block.totalSeats);
          const quotaPct =
            block.seatsLeft !== null && block.totalSeats !== null && block.totalSeats > 0
              ? Math.max(0, Math.min(100, Math.round((block.seatsLeft / block.totalSeats) * 100)))
              : null;
          const statusColor =
            quotaStatus === 'open'
              ? 'var(--status-open)'
              : quotaStatus === 'warn'
                ? 'var(--status-warn)'
                : quotaStatus === 'full'
                  ? 'var(--status-conflict)'
                  : 'var(--text-muted)';
          const statusText =
            quotaStatus === 'open'
              ? 'Cupo disponible'
              : quotaStatus === 'warn'
                ? 'Pocos lugares'
                : quotaStatus === 'full'
                  ? 'Sin cupo o muy lleno'
                  : 'Cupo no reportado';

          const groupedSessions = new Map<string, { days: number[]; start: number; end: number }>();
          for (const s of allSessions) {
            const key = `${s.startMinute}-${s.endMinute}`;
            const cur = groupedSessions.get(key) ?? {
              days: [],
              start: s.startMinute,
              end: s.endMinute,
            };
            if (!cur.days.includes(s.day)) cur.days.push(s.day);
            groupedSessions.set(key, cur);
          }
          const uniqueRooms = Array.from(
            new Set(allSessions.map((s) => s.classroom).filter((r): r is string => Boolean(r)))
          );

          return (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-50 bg-black/65 flex items-end sm:items-center justify-center sm:p-4"
              onClick={() => setSelectedBlockDetail(null)}
            >
              <motion.div
                initial={{ y: 36, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                exit={{ y: 36, opacity: 0 }}
                transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                onClick={(e) => e.stopPropagation()}
                className="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden shadow-2xl"
              >
                {/* Subject color accent strip */}
                <div className="h-2 w-full" style={{ backgroundColor: colorHex }} />

                <div className="p-4 sm:p-5 space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <span
                        className="inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#18181b]"
                        style={{ backgroundColor: colorHex }}
                      >
                        Detalle de la clase
                      </span>
                      <h3 className="font-display text-xl leading-snug text-[var(--text-primary)] break-words">
                        {block.subjectName}
                      </h3>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedBlockDetail(null)}
                      className="shrink-0 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      aria-label="Cerrar detalle"
                    >
                      <X className="w-4 h-4" strokeWidth={1.75} />
                    </button>
                  </div>

                  {/* Key metadata cards */}
                  <div className="space-y-2.5 text-sm">
                    {/* Professor (clickable -> opens full profile) */}
                    {block.instructorId ? (
                      <Link
                        to={`/app/profesor/${block.instructorId}`}
                        state={{
                          fromResults: true,
                          subjectName: block.subjectName,
                          subjectColorHex: colorHex,
                        }}
                        onClick={() => setSelectedBlockDetail(null)}
                        className="group flex items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2.5 transition-colors hover:border-[var(--accent-gold)] active:scale-[0.99]"
                      >
                        <div className="min-w-0">
                          <p className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                            Profesor · Ver perfil
                          </p>
                          <p className="text-sm font-semibold text-[var(--text-primary)] break-words group-hover:text-[var(--accent-gold)] transition-colors">
                            {block.instructorName}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {block.realScore !== null && Number.isFinite(block.realScore) && (
                            <DynamicStar score={block.realScore} size="sm" />
                          )}
                          <ExternalLink
                            className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--accent-gold)] transition-colors"
                            strokeWidth={1.65}
                          />
                        </div>
                      </Link>
                    ) : (
                      <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2.5">
                        <div className="min-w-0">
                          <p className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                            Profesor
                          </p>
                          <p className="text-sm font-semibold text-[var(--text-primary)] break-words">
                            {block.instructorName}
                          </p>
                        </div>
                        {block.realScore !== null && Number.isFinite(block.realScore) && (
                          <DynamicStar score={block.realScore} size="sm" />
                        )}
                      </div>
                    )}

                    {/* Group + Classroom */}
                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2">
                        <p className="inline-flex items-center gap-1 text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                          <Hash className="w-3 h-3" strokeWidth={1.5} />
                          <span>Grupo</span>
                        </p>
                        <p className="mt-0.5 font-mono text-sm font-semibold text-[var(--text-primary)]">
                          {block.groupCode}
                        </p>
                      </div>
                      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2">
                        <p className="inline-flex items-center gap-1 text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                          <MapPin className="w-3 h-3" strokeWidth={1.5} />
                          <span>Salón</span>
                        </p>
                        <p className="mt-0.5 font-mono text-sm font-semibold text-[var(--text-primary)] truncate">
                          {uniqueRooms.length > 0 ? uniqueRooms.join(' · ') : 'Por confirmar'}
                        </p>
                      </div>
                    </div>

                    {/* Schedule times */}
                    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2.5 space-y-1">
                      <p className="inline-flex items-center gap-1 text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                        <Clock className="w-3 h-3" strokeWidth={1.5} />
                        <span>Horario</span>
                      </p>
                      {Array.from(groupedSessions.values()).map((g, i) => (
                        <p key={i} className="text-xs sm:text-sm text-[var(--text-primary)]">
                          <span className="font-medium">
                            {g.days.map((d) => FULL_DAY_LABELS[d]).join(', ')}
                          </span>
                          {' · '}
                          <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                            {formatInterval(g.start, g.end)}
                          </span>
                        </p>
                      ))}
                    </div>

                    {/* Quota / Cupos */}
                    {hasQuotaData && block.seatsLeft !== null && (
                      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-3 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <p className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: statusColor }}
                            />
                            <span>{statusText}</span>
                          </p>
                          <p className="inline-flex items-center gap-1 font-mono text-base font-bold text-[var(--text-primary)] tabular-nums">
                            <Users className="w-4 h-4 text-[var(--text-muted)]" strokeWidth={1.6} />
                            <span>
                              {block.totalSeats !== null
                                ? `${block.seatsLeft} / ${block.totalSeats}`
                                : `${block.seatsLeft}`}
                            </span>
                          </p>
                        </div>
                        {quotaPct !== null && (
                          <div className="h-2 w-full rounded-full bg-[var(--bg-surface)] overflow-hidden">
                            <div
                              className="h-full rounded-full transition-all"
                              style={{
                                width: `${quotaPct}%`,
                                backgroundColor: statusColor,
                              }}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>


                </div>
              </motion.div>
            </motion.div>
          );
        })()}
      </AnimatePresence>
      {/* 3.5-second seamless hold-to-hide tutorial popup (pixel-centered square, responsive gap-fitted arrow with zero overlap) */}
      <AnimatePresence>
        {isOnResultsRoute && !anyOverlayOpen && showHoldHintPopup && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.24 }}
            className="md:hidden fixed inset-0 z-[60] pointer-events-none flex items-center justify-center"
          >
            <motion.div
              initial={{ scale: 0.92, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="relative -translate-y-8 flex aspect-square w-44 flex-col items-center justify-center gap-3 rounded-3xl border border-white/15 bg-[#171614]/65 p-5 text-center shadow-[0_12px_32px_rgba(0,0,0,0.38)]"
            >
              <EyeOff className="w-9 h-9 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.6} />
              <span className="text-[13px] font-semibold text-white leading-snug">
                Mantener presionado para ocultar
              </span>
            </motion.div>

            {/* Thick, friendly hand-drawn gold arrow emerging from BELOW the popup square and curving right to point at the action buttons */}
            <div className="pointer-events-none fixed left-[calc(50%-16px)] right-[78px] top-[calc(50%+62px)] flex items-start justify-start">
              <svg
                viewBox="0 0 120 76"
                fill="none"
                aria-hidden="true"
                className="w-full max-w-[136px] h-auto text-[var(--accent-gold)] drop-shadow-[0_3px_8px_rgba(0,0,0,0.75)]"
              >
                <path
                  d="M12 6 C 14 42, 48 62, 108 54"
                  stroke="currentColor"
                  strokeWidth="6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d="M88 38 L 111 54 L 91 70"
                  stroke="currentColor"
                  strokeWidth="6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
        </>,
        document.body
      )}
    </div>
  );
};
