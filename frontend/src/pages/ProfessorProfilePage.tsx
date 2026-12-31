import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useMatch, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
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
import {
  ArrowLeft,
  Award,
  Ban,
  BarChart3,
  Building2,
  Calendar,
  CalendarCheck,
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardList,
  FileText,
  FolderKanban,
  Gauge,
  GraduationCap,
  GripVertical,
  Hash,
  LifeBuoy,
  Lightbulb,
  ListChecks,
  MessageSquarePlus,
  MessageSquareText,
  PenTool,
  RotateCcw,
  Scale,
  ShieldCheck,
  Smile,
  Star,
  ThumbsUp,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { useAppStore } from '@/store/useAppStore';
import { vaultClient, type ProfessorFullProfile } from '@/lib/vaultClient';
import { cn, formatScore, parseExpectedEvaluation } from '@/lib/utils';
import { DynamicStar } from '@/components/ui/DynamicStar';
import {
  DEFAULT_PROFILE_WIDGET_ORDER,
  type ProfileWidgetId,
} from '@/types/schema';

interface CommunityReview {
  id: string;
  quality: number;
  accessibility: number;
  attendance: boolean;
  grade?: string;
  interest?: string;
  comment: string;
  createdAt: string;
}

const QUALITY_PILLARS = [
  {
    scoreKey: 'explanation_clarity_score' as const,
    reasonKey: 'explanation_clarity_reason' as const,
    label: 'Explicación y claridad',
    icon: Lightbulb,
  },
  {
    scoreKey: 'evaluation_fairness_score' as const,
    reasonKey: 'evaluation_fairness_reason' as const,
    label: 'Evaluación clara y justa',
    icon: Scale,
  },
  {
    scoreKey: 'student_support_score' as const,
    reasonKey: 'student_support_reason' as const,
    label: 'Apoyo al estudiante',
    icon: LifeBuoy,
  },
  {
    scoreKey: 'kindness_env_score' as const,
    reasonKey: 'kindness_env_reason' as const,
    label: 'Amabilidad y ambiente en clase',
    icon: Smile,
  },
];

const DIFFICULTY_PILLARS = [
  {
    scoreKey: 'exams_score' as const,
    reasonKey: 'exams_reason' as const,
    label: 'Exámenes',
    icon: FileText,
  },
  {
    scoreKey: 'homework_projects_score' as const,
    reasonKey: 'homework_projects_reason' as const,
    label: 'Tareas y proyectos',
    icon: FolderKanban,
  },
  {
    scoreKey: 'classwork_score' as const,
    reasonKey: 'classwork_reason' as const,
    label: 'Trabajo en clase',
    icon: PenTool,
  },
];

const WIDGET_LABELS: Record<ProfileWidgetId, string> = {
  summary: 'Resumen del profesor',
  top10: 'Top 10 ventajas y desventajas',
  evaluation: 'Forma de evaluación',
  attendance: 'Asistencia',
  cedula: 'Cédula profesional',
  ai_quality: 'Calidad de profesor',
  ai_difficulty: 'Facilidad de la clase',
  reviews: 'Reseñas sitio',
};

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function ordersEqual(a: ProfileWidgetId[], b: ProfileWidgetId[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((val, idx) => val === b[idx]);
}

interface SortableWidgetProps {
  id: ProfileWidgetId;
  label: string;
  children: React.ReactNode;
}

const SortableWidget: React.FC<SortableWidgetProps> = ({ id, label, children }) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });

  const style: React.CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition,
  };

  return (
    <section
      ref={setNodeRef}
      style={style}
      className={cn(
        'relative flex items-stretch gap-2 sm:gap-2.5 rounded-xl border bg-[var(--bg-surface)] p-3 sm:p-4 transition-shadow will-change-transform',
        isDragging
          ? 'z-30 border-[var(--accent-gold)] bg-[var(--bg-elevated)] shadow-2xl'
          : 'border-[var(--border-hairline)]'
      )}
    >
      {/* Centered left-side drag handle so reordering never collides with headers/buttons */}
      <div className="flex shrink-0 items-center">
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={`Arrastrar para reordenar ${label}`}
          title={`Arrastrar para reordenar: ${label}`}
          className="inline-flex h-10 w-6 cursor-grab touch-none items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--accent-gold)] active:cursor-grabbing"
        >
          <GripVertical className="h-4 w-4" strokeWidth={1.7} />
        </button>
      </div>

      <div className="min-w-0 flex-1">{children}</div>
    </section>
  );
};

export interface ProfessorProfilePageProps {
  overrideInstructorId?: string;
  overrideFromResults?: boolean;
  overrideSubjectName?: string;
  overrideSubjectColorHex?: string;
  onClose?: () => void;
}

export const ProfessorProfilePage: React.FC<ProfessorProfilePageProps> = ({
  overrideInstructorId,
  overrideFromResults,
  overrideSubjectName,
  overrideSubjectColorHex,
  onClose,
}) => {
  const match = useMatch('/app/profesor/:instructorId');
  const instructorId = overrideInstructorId ?? match?.params.instructorId;
  const location = useLocation();
  const navigate = useNavigate();
  const navState = (location.state ?? null) as {
    fromResults?: boolean;
    subjectName?: string;
    subjectColorHex?: string;
  } | null;
  const fromResults =
    overrideFromResults !== undefined
      ? overrideFromResults
      : Boolean(navState?.fromResults);
  const contextSubjectName =
    overrideSubjectName !== undefined ? overrideSubjectName : navState?.subjectName;
  const contextColorHex =
    overrideSubjectColorHex !== undefined
      ? overrideSubjectColorHex
      : navState?.subjectColorHex;

  const themeStyle = contextColorHex
    ? ({
        '--bg-surface': `color-mix(in srgb, ${contextColorHex} 14%, #181715)`,
        '--bg-elevated': `color-mix(in srgb, ${contextColorHex} 22%, #201f1c)`,
        '--border-hairline': `color-mix(in srgb, ${contextColorHex} 34%, #2f2d29)`,
      } as React.CSSProperties)
    : undefined;
  const {
    generator,
    compareProfessorIds,
    profileWidgetOrder,
    setProfileWidgetOrder,
    resetProfileWidgetOrder,
    toggleForceInstructor,
    toggleBlockInstructor,
    toggleCompareProfessor,
    triggerSyncPulse,
  } = useAppStore();

  const [profile, setProfile] = useState<ProfessorFullProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [reviews, setReviews] = useState<CommunityReview[]>([]);
  const [reviewsStatus, setReviewsStatus] = useState<'loading' | 'ready' | 'offline'>('loading');

  // Review modal state
  const [reviewModalOpen, setReviewModalOpen] = useState(false);
  const [expandedMetrics, setExpandedMetrics] = useState<Set<string>>(() => new Set());
  const [prosExpanded, setProsExpanded] = useState(false);
  const [consExpanded, setConsExpanded] = useState(false);
  const toggleMetric = (key: string) => {
    setExpandedMetrics((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const [activeQualityKey, setActiveQualityKey] = useState<string | null>(null);
  const [activeDiffKey, setActiveDiffKey] = useState<string | null>(null);
  const [qualityExpanded, setQualityExpanded] = useState(false);
  const [diffExpanded, setDiffExpanded] = useState(false);
  const [expandedEvalItems, setExpandedEvalItems] = useState<Set<number>>(() => new Set());
  const touchStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const touchMovedRef = useRef(false);

  const handleCardTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    if (!t) return;
    touchStartPosRef.current = { x: t.clientX, y: t.clientY };
    touchMovedRef.current = false;
  };

  const handleCardTouchMove = (e: React.TouchEvent) => {
    if (!touchStartPosRef.current) return;
    const t = e.touches[0];
    if (!t) return;
    const dx = Math.abs(t.clientX - touchStartPosRef.current.x);
    const dy = Math.abs(t.clientY - touchStartPosRef.current.y);
    if (dx > 10 || dy > 10) {
      touchMovedRef.current = true;
    }
  };

  const consumeTapCheck = (): boolean => {
    const moved = touchMovedRef.current;
    touchMovedRef.current = false;
    touchStartPosRef.current = null;
    return !moved;
  };
  const metricBarColor = (val: number | null) => {
    if (val === null) return 'bg-[var(--border-hairline)]';
    if (val >= 8) return 'bg-[var(--subject-2-sage)]';
    if (val >= 6) return 'bg-[var(--accent-gold)]';
    return 'bg-[var(--subject-5-terracotta)]';
  };
  const [rQuality, setRQuality] = useState(8);
  const [rAccess, setRAccess] = useState(7);
  const [rAttendance, setRAttendance] = useState<'si' | 'no'>('no');
  const [rGrade, setRGrade] = useState('');
  const [rInterest, setRInterest] = useState('');
  const [rComment, setRComment] = useState('');
  const [rSubmitting, setRSubmitting] = useState(false);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  useEffect(() => {
    if (!instructorId) {
      setError('Identificador de profesor no válido.');
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    vaultClient
      .getProfessorProfile(instructorId)
      .then((res) => {
        if (cancelled) return;
        if (!res) {
          setError('No se encontró el perfil de este profesor en la facultad actual.');
        } else {
          setProfile(res);
        }
      })
      .catch(() => {
        if (!cancelled) setError('No se pudo cargar el perfil en este momento.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [instructorId]);

  useEffect(() => {
    if (!instructorId) return;
    let cancelled = false;
    setReviewsStatus('loading');
    fetch(`/api/reviews/${encodeURIComponent(instructorId)}`)
      .then((res) => {
        if (!res.ok) throw new Error('offline');
        return res.json();
      })
      .then((data) => {
        if (!cancelled) {
          setReviews(Array.isArray(data?.reviews) ? data.reviews : []);
          setReviewsStatus('ready');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setReviews([]);
          setReviewsStatus('offline');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [instructorId]);

  const parsedEvaluation = useMemo(
    () => parseExpectedEvaluation(profile?.ai?.expected_evaluation),
    [profile?.ai?.expected_evaluation]
  );

  const [liveWidgetOrder, setLiveWidgetOrder] = useState<ProfileWidgetId[] | null>(null);
  const displayedWidgetOrder = liveWidgetOrder ?? profileWidgetOrder;

  const isCustomOrder = !ordersEqual(profileWidgetOrder, DEFAULT_PROFILE_WIDGET_ORDER);

  const handleDragOver = (event: { active: { id: string | number }; over: { id: string | number } | null }) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    setLiveWidgetOrder((prev) => {
      const current = prev ?? profileWidgetOrder;
      const oldIndex = current.indexOf(active.id as ProfileWidgetId);
      const newIndex = current.indexOf(over.id as ProfileWidgetId);
      if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) return current;
      return arrayMove(current, oldIndex, newIndex);
    });
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const finalOrder = liveWidgetOrder;
    setLiveWidgetOrder(null);
    if (finalOrder && !ordersEqual(finalOrder, profileWidgetOrder)) {
      setProfileWidgetOrder(finalOrder);
      triggerSyncPulse();
      return;
    }
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = profileWidgetOrder.indexOf(active.id as ProfileWidgetId);
    const newIndex = profileWidgetOrder.indexOf(over.id as ProfileWidgetId);
    if (oldIndex < 0 || newIndex < 0) return;
    setProfileWidgetOrder(arrayMove(profileWidgetOrder, oldIndex, newIndex));
    triggerSyncPulse();
  };

  const wordCount = countWords(rComment);
  const charCount = rComment.trim().length;
  const canSubmitReview = wordCount >= 20 && charCount >= 100 && !rSubmitting;

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmitReview || !instructorId) return;
    setRSubmitting(true);
    try {
      const res = await fetch(`/api/reviews/${encodeURIComponent(instructorId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          quality: rQuality,
          accessibility: rAccess,
          attendance: rAttendance === 'si',
          grade: rGrade || undefined,
          interest: rInterest || undefined,
          comment: rComment.trim(),
        }),
      });
      if (!res.ok) throw new Error('unavailable');
      toast.success('Reseña enviada de forma anónima. Gracias por aportar.');
      setReviewModalOpen(false);
      setRComment('');
    } catch {
      toast.info(
        'El servicio de reseñas comunitarias está temporalmente sin conexión. Intenta más tarde.'
      );
    } finally {
      setRSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="mx-auto flex max-w-5xl flex-col items-center justify-center gap-3 px-4 py-24 text-sm text-[var(--text-secondary)]">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-[var(--border-hairline)] border-t-[var(--accent-gold)]" />
        <span>Cargando perfil del profesor…</span>
      </div>
    );
  }

  if (error || !profile) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-20 text-center">
        <p className="font-display text-2xl text-[var(--text-primary)]">
          {error ?? 'Profesor no encontrado'}
        </p>
        <Link
          to="/app/catalogo"
          className="mt-5 inline-flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.5} />
          Volver al catálogo
        </Link>
      </div>
    );
  }

  const id = String(profile.instructor.id);
  const isForced = generator.whitelistInstructorIds.includes(id);
  const isBlocked = generator.blacklistInstructorIds.includes(id);
  const isCompared = compareProfessorIds.includes(id);

  const realScore = profile.scoring?.real_score ?? null;
  const aiQuality = profile.ai?.professor_score ?? null;
  const aiDifficulty = profile.ai?.difficulty_score ?? null;
  const attendanceScore = profile.ai?.mandatory_attendance_score ?? null;

  const pros = (profile.ai?.advantages ?? []).slice(0, 10);
  const cons = (profile.ai?.disadvantages ?? []).slice(0, 10);

  const aiBadge = (
    <span
      className="inline-flex shrink-0 items-center rounded-full border border-[var(--accent-gold)]/35 bg-[var(--accent-gold-muted)] px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-[var(--accent-gold)]"
      title="Generado con IA a partir de reseñas"
    >
      IA
    </span>
  );

  const renderWidgetBody = (widgetId: ProfileWidgetId): React.ReactNode => {
    switch (widgetId) {
      case 'summary':
        return (
          <>
            <div className="mb-2.5 flex items-center gap-2 pr-8">
              <BarChart3 className="h-4 w-4 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.5} />
              <h2 className="font-display text-base sm:text-lg font-semibold text-[var(--text-primary)]">
                Resumen del profesor
              </h2>
              <span className="hidden sm:inline text-[10px] text-[var(--text-muted)]">
                · Métricas agregadas de MisProfesores.com
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div className="flex flex-col items-center justify-center gap-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-2 text-center sm:flex-row sm:justify-start sm:gap-2.5 sm:px-3 sm:text-left">
                <Star className="h-4 w-4 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.6} />
                <div className="min-w-0">
                  <p className="text-[10px] text-[var(--text-secondary)]">
                    <span className="sm:hidden">Calif.</span>
                    <span className="hidden sm:inline">Calif. bruta</span>
                  </p>
                  <p className="font-mono text-lg font-semibold leading-tight tabular-nums text-[var(--text-primary)]">
                    {formatScore(profile.mp?.global_score ?? null)}
                  </p>
                </div>
              </div>
              <div className="flex flex-col items-center justify-center gap-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-2 text-center sm:flex-row sm:justify-start sm:gap-2.5 sm:px-3 sm:text-left">
                <MessageSquareText className="h-4 w-4 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.6} />
                <div className="min-w-0">
                  <p className="text-[10px] text-[var(--text-secondary)]">Reseñas</p>
                  <p className="font-mono text-lg font-semibold leading-tight tabular-nums text-[var(--text-primary)]">
                    {profile.mp?.total_ratings ?? profile.scoring?.rating_count ?? 0}
                  </p>
                </div>
              </div>
              <div className="flex flex-col items-center justify-center gap-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-2 text-center sm:flex-row sm:justify-start sm:gap-2.5 sm:px-3 sm:text-left">
                <ThumbsUp
                  className={cn(
                    'h-4 w-4 shrink-0 transition-colors',
                    profile.mp?.recommendation_percentage === null ||
                      profile.mp?.recommendation_percentage === undefined
                      ? 'text-[var(--text-muted)]'
                      : profile.mp.recommendation_percentage >= 75
                        ? 'text-[var(--subject-2-sage)]'
                        : profile.mp.recommendation_percentage >= 50
                          ? 'text-[var(--accent-gold)]'
                          : 'text-[var(--subject-5-terracotta)]'
                  )}
                  strokeWidth={1.6}
                />
                <div className="min-w-0">
                  <p className="text-[10px] text-[var(--text-secondary)]">
                    <span className="sm:hidden">Recom.</span>
                    <span className="hidden sm:inline">Recomienda</span>
                  </p>
                  <p className="font-mono text-lg font-semibold leading-tight tabular-nums text-[var(--text-primary)]">
                    {profile.mp?.recommendation_percentage !== null &&
                    profile.mp?.recommendation_percentage !== undefined
                      ? `${Math.round(profile.mp.recommendation_percentage)}%`
                      : '—'}
                  </p>
                </div>
              </div>
            </div>
          </>
        );

      case 'top10': {
        const canExpandPros = pros.length > 3;
        const canExpandCons = cons.length > 3;
        return (
          <>
            <div className="mb-2 flex items-center gap-2">
              <ListChecks className="h-4 w-4 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.5} />
              <h2 className="font-display text-base sm:text-lg font-semibold text-[var(--text-primary)]">
                Ventajas y desventajas
              </h2>
              {aiBadge}
            </div>
            <div className="grid grid-cols-1 items-stretch gap-2.5 md:grid-cols-2">
              <div
                role={canExpandPros ? 'button' : undefined}
                tabIndex={canExpandPros ? 0 : undefined}
                aria-expanded={canExpandPros ? prosExpanded : undefined}
                onTouchStart={canExpandPros ? handleCardTouchStart : undefined}
                onTouchMove={canExpandPros ? handleCardTouchMove : undefined}
                onClick={
                  canExpandPros
                    ? () => {
                        if (!consumeTapCheck()) return;
                        const next = !prosExpanded;
                        setProsExpanded(next);
                        if (typeof window !== 'undefined' && window.innerWidth >= 768 && canExpandCons) {
                          setConsExpanded(next);
                        }
                      }
                    : undefined
                }
                onKeyDown={
                  canExpandPros
                    ? (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          const next = !prosExpanded;
                          setProsExpanded(next);
                          if (typeof window !== 'undefined' && window.innerWidth >= 768 && canExpandCons) {
                            setConsExpanded(next);
                          }
                        }
                      }
                    : undefined
                }
                className={cn(
                  'flex h-full flex-col rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5 sm:p-3.5 transition-colors',
                  canExpandPros && 'cursor-pointer hover:border-[var(--subject-2-sage)]/50'
                )}
              >
                <div className="mb-2 flex items-center justify-between border-b border-[var(--border-hairline)] pb-1">
                  <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--subject-2-sage)]">
                    <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                    Ventajas
                  </h3>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                      {pros.length}
                    </span>
                    {canExpandPros && (
                      <ChevronDown
                        className={cn(
                          'h-3.5 w-3.5 text-[var(--text-muted)] transition-transform duration-200',
                          prosExpanded && 'rotate-180'
                        )}
                        strokeWidth={1.75}
                      />
                    )}
                  </div>
                </div>
                {pros.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)]">Sin datos suficientes todavía.</p>
                ) : (
                  <ol className="flex-1 space-y-1.5 text-xs leading-snug text-[var(--text-secondary)]">
                    {pros.slice(0, 3).map((item, idx) => (
                      <li key={idx} className="grid grid-cols-[1.1rem_1fr] items-start gap-1.5">
                        <span className="mt-0.5 font-mono text-[10px] font-semibold text-[var(--subject-2-sage)] tabular-nums text-right">
                          {idx + 1}.
                        </span>
                        <span className="text-justify">{item}</span>
                      </li>
                    ))}
                    <AnimatePresence initial={false}>
                      {prosExpanded && pros.length > 3 && (
                        <motion.div
                          key="pros-extra"
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: 'auto', opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
                          className="overflow-hidden space-y-1.5"
                        >
                          {pros.slice(3).map((item, idx) => (
                            <li key={idx + 3} className="grid grid-cols-[1.1rem_1fr] items-start gap-1.5">
                              <span className="mt-0.5 font-mono text-[10px] font-semibold text-[var(--subject-2-sage)] tabular-nums text-right">
                                {idx + 4}.
                              </span>
                              <span className="text-justify">{item}</span>
                            </li>
                          ))}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </ol>
                )}
              </div>

              <div
                role={canExpandCons ? 'button' : undefined}
                tabIndex={canExpandCons ? 0 : undefined}
                aria-expanded={canExpandCons ? consExpanded : undefined}
                onTouchStart={canExpandCons ? handleCardTouchStart : undefined}
                onTouchMove={canExpandCons ? handleCardTouchMove : undefined}
                onClick={
                  canExpandCons
                    ? () => {
                        if (!consumeTapCheck()) return;
                        const next = !consExpanded;
                        setConsExpanded(next);
                        if (typeof window !== 'undefined' && window.innerWidth >= 768 && canExpandPros) {
                          setProsExpanded(next);
                        }
                      }
                    : undefined
                }
                onKeyDown={
                  canExpandCons
                    ? (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          const next = !consExpanded;
                          setConsExpanded(next);
                          if (typeof window !== 'undefined' && window.innerWidth >= 768 && canExpandPros) {
                            setProsExpanded(next);
                          }
                        }
                      }
                    : undefined
                }
                className={cn(
                  'flex h-full flex-col rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5 sm:p-3.5 transition-colors',
                  canExpandCons && 'cursor-pointer hover:border-[var(--subject-5-terracotta)]/50'
                )}
              >
                <div className="mb-2 flex items-center justify-between border-b border-[var(--border-hairline)] pb-1">
                  <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--subject-5-terracotta)]">
                    <X className="h-3.5 w-3.5" strokeWidth={2} />
                    Desventajas
                  </h3>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                      {cons.length}
                    </span>
                    {canExpandCons && (
                      <ChevronDown
                        className={cn(
                          'h-3.5 w-3.5 text-[var(--text-muted)] transition-transform duration-200',
                          consExpanded && 'rotate-180'
                        )}
                        strokeWidth={1.75}
                      />
                    )}
                  </div>
                </div>
                {cons.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)]">Sin datos suficientes todavía.</p>
                ) : (
                  <ol className="flex-1 space-y-1.5 text-xs leading-snug text-[var(--text-secondary)]">
                    {cons.slice(0, 3).map((item, idx) => (
                      <li key={idx} className="grid grid-cols-[1.1rem_1fr] items-start gap-1.5">
                        <span className="mt-0.5 font-mono text-[10px] font-semibold text-[var(--subject-5-terracotta)] tabular-nums text-right">
                          {idx + 1}.
                        </span>
                        <span className="text-justify">{item}</span>
                      </li>
                    ))}
                    <AnimatePresence initial={false}>
                      {consExpanded && cons.length > 3 && (
                        <motion.div
                          key="cons-extra"
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: 'auto', opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
                          className="overflow-hidden space-y-1.5"
                        >
                          {cons.slice(3).map((item, idx) => (
                            <li key={idx + 3} className="grid grid-cols-[1.1rem_1fr] items-start gap-1.5">
                              <span className="mt-0.5 font-mono text-[10px] font-semibold text-[var(--subject-5-terracotta)] tabular-nums text-right">
                                {idx + 4}.
                              </span>
                              <span className="text-justify">{item}</span>
                            </li>
                          ))}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </ol>
                )}
              </div>
            </div>
          </>
        );
      }

      case 'evaluation': {
        const evalColors = [
          '#d4a359',
          '#a7b89e',
          '#8fa8be',
          '#d48c82',
          '#b4a7c7',
          '#92b8b1',
        ];
        const sortedEvalItems = [...parsedEvaluation.items].sort((a, b) => {
          const pa = parseFloat((a.percentage || '0').replace(/[^0-9.]/g, '')) || 0;
          const pb = parseFloat((b.percentage || '0').replace(/[^0-9.]/g, '')) || 0;
          return pb - pa;
        });
        const totalPct = sortedEvalItems.reduce(
          (sum, it) => sum + (parseFloat((it.percentage || '0').replace(/[^0-9.]/g, '')) || 0),
          0
        );

        const detailIndices = sortedEvalItems
          .map((it, idx) => (it.detail ? idx : -1))
          .filter((idx) => idx >= 0);
        const allEvalOpen =
          detailIndices.length > 0 && detailIndices.every((idx) => expandedEvalItems.has(idx));
        const canExpandEval = detailIndices.length > 0;

        const toggleAllEvalItems = () => {
          if (allEvalOpen) {
            setExpandedEvalItems(new Set());
          } else {
            setExpandedEvalItems(new Set(detailIndices));
          }
        };

        const toggleEvalItem = (idx: number) => {
          setExpandedEvalItems((prev) => {
            if (prev.size === 1 && prev.has(idx)) {
              return new Set();
            }
            return new Set([idx]);
          });
        };

        return (
          <>
            {canExpandEval ? (
              <button
                type="button"
                onClick={toggleAllEvalItems}
                aria-expanded={allEvalOpen}
                className="mb-2.5 flex w-full cursor-pointer items-center justify-between gap-3 text-left focus:outline-none"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <ClipboardList className="h-4 w-4 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.6} />
                  <h2 className="font-display text-base sm:text-lg font-semibold text-[var(--text-primary)] truncate">
                    Forma de evaluación
                  </h2>
                  {aiBadge}
                </div>
                <ChevronDown
                  className={cn(
                    'h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform duration-200',
                    allEvalOpen && 'rotate-180'
                  )}
                  strokeWidth={1.75}
                />
              </button>
            ) : (
              <div className="mb-2.5 flex items-center gap-2">
                <ClipboardList className="h-4 w-4 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.6} />
                <h2 className="font-display text-base sm:text-lg font-semibold text-[var(--text-primary)] truncate">
                  Forma de evaluación
                </h2>
                {aiBadge}
              </div>
            )}

            {sortedEvalItems.length === 0 && !parsedEvaluation.summary ? (
              <p className="text-xs text-[var(--text-muted)]">
                Sin información suficiente sobre la forma de evaluación todavía.
              </p>
            ) : (
              <div className="space-y-2.5">
                {/* Proportional stacked bar across evaluation components */}
                {sortedEvalItems.length > 0 && totalPct > 0 && (
                  <div className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)] gap-[1.5px]">
                    {sortedEvalItems.map((item, idx) => {
                      const pct = parseFloat((item.percentage || '0').replace(/[^0-9.]/g, '')) || 0;
                      if (pct <= 0) return null;
                      return (
                        <div
                          key={`bar-${item.title}-${idx}`}
                          title={`${item.title}: ${item.percentage}`}
                          className="h-full transition-all first:rounded-l-full last:rounded-r-full"
                          style={{
                            width: `${(pct / Math.max(totalPct, 100)) * 100}%`,
                            backgroundColor: evalColors[idx % evalColors.length],
                          }}
                        />
                      );
                    })}
                  </div>
                )}

                {sortedEvalItems.length > 0 && (
                  <ul className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 list-none pl-0">
                    {sortedEvalItems.map((item, idx) => {
                      const dotColor = evalColors[idx % evalColors.length];
                      const hasDetail = Boolean(item.detail);
                      const isOpen = expandedEvalItems.has(idx);
                      return (
                        <li
                          key={`${item.title}-${idx}`}
                          role={hasDetail ? 'button' : undefined}
                          tabIndex={hasDetail ? 0 : undefined}
                          aria-expanded={hasDetail ? isOpen : undefined}
                          onTouchStart={hasDetail ? handleCardTouchStart : undefined}
                          onTouchMove={hasDetail ? handleCardTouchMove : undefined}
                          onClick={
                            hasDetail
                              ? () => {
                                  if (consumeTapCheck()) toggleEvalItem(idx);
                                }
                              : undefined
                          }
                          onKeyDown={
                            hasDetail
                              ? (e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    toggleEvalItem(idx);
                                  }
                                }
                              : undefined
                          }
                          className={cn(
                            'rounded-xl border px-2.5 py-2 transition-colors',
                            isOpen
                              ? 'border-[var(--accent-gold)]/60 bg-[var(--accent-gold-muted)]'
                              : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)]',
                            hasDetail && 'cursor-pointer hover:border-[var(--accent-gold)]/50'
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span
                                className="h-2 w-2 shrink-0 rounded-full"
                                style={{ backgroundColor: dotColor }}
                              />
                              <span className="text-[11.5px] sm:text-xs font-semibold text-[var(--text-primary)] leading-snug">
                                {item.title}
                              </span>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {item.percentage && (
                                <span className="font-mono text-xs sm:text-sm font-bold tabular-nums leading-none text-[var(--text-primary)]">
                                  {item.percentage}
                                </span>
                              )}
                              {hasDetail && (
                                <ChevronDown
                                  className={cn(
                                    'h-3.5 w-3.5 text-[var(--text-muted)] transition-transform duration-200',
                                    isOpen && 'rotate-180'
                                  )}
                                  strokeWidth={1.75}
                                />
                              )}
                            </div>
                          </div>
                          <AnimatePresence initial={false}>
                            {isOpen && item.detail && (
                              <motion.div
                                key={`eval-detail-${idx}`}
                                initial={{ height: 0, opacity: 0 }}
                                animate={{ height: 'auto', opacity: 1 }}
                                exit={{ height: 0, opacity: 0 }}
                                transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                                className="overflow-hidden"
                              >
                                <p className="mt-1.5 pl-3.5 text-[11px] leading-snug text-[var(--text-secondary)]">
                                  {item.detail}
                                </p>
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </li>
                      );
                    })}
                  </ul>
                )}

                {parsedEvaluation.summary && (
                  <p className="rounded-xl border border-[var(--border-hairline)]/80 bg-[var(--bg-canvas)]/60 px-3 py-2 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                    {parsedEvaluation.summary}
                  </p>
                )}
              </div>
            )}
          </>
        );
      }

      case 'attendance': {
        const attOpen = expandedMetrics.has('attendance');
        const attReason = profile.ai?.mandatory_attendance_reason ?? null;
        return (
          <>
            {attReason ? (
              <button
                type="button"
                onClick={() => toggleMetric('attendance')}
                aria-expanded={attOpen}
                className="flex w-full cursor-pointer flex-col text-left focus:outline-none"
              >
                <div className="flex w-full items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <CalendarCheck className="h-4 w-4 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.5} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <h2 className="font-display text-base sm:text-lg font-semibold text-[var(--text-primary)] leading-tight">
                          Asistencia
                        </h2>
                        {aiBadge}
                      </div>
                      <p className="text-[10px] text-[var(--text-secondary)]">
                        Informativa, no cuenta para la puntuación del profesor
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
                      {formatScore(attendanceScore)}
                    </span>
                    <ChevronDown
                      className={cn(
                        'h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform duration-200',
                        attOpen && 'rotate-180'
                      )}
                      strokeWidth={1.75}
                    />
                  </div>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                  <div
                    className={cn('h-full rounded-full transition-all duration-300', metricBarColor(attendanceScore))}
                    style={{ width: `${Math.max(0, Math.min(100, (attendanceScore ?? 0) * 10))}%` }}
                  />
                </div>
              </button>
            ) : (
              <div>
                <div className="flex w-full items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <CalendarCheck className="h-4 w-4 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.5} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <h2 className="font-display text-base sm:text-lg font-semibold text-[var(--text-primary)] leading-tight">
                          Asistencia
                        </h2>
                        {aiBadge}
                      </div>
                      <p className="text-[10px] text-[var(--text-secondary)]">
                        Informativa, no cuenta para la puntuación del profesor
                      </p>
                    </div>
                  </div>
                  <span className="shrink-0 font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
                    {formatScore(attendanceScore)}
                  </span>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                  <div
                    className={cn('h-full rounded-full transition-all duration-300', metricBarColor(attendanceScore))}
                    style={{ width: `${Math.max(0, Math.min(100, (attendanceScore ?? 0) * 10))}%` }}
                  />
                </div>
              </div>
            )}
            <AnimatePresence initial={false}>
              {attReason && attOpen && (
                <motion.div
                  key="att-reason"
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                  className="overflow-hidden"
                >
                  <p className="mt-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                    {attReason}
                  </p>
                </motion.div>
              )}
            </AnimatePresence>
          </>
        );
      }

      case 'cedula':
        return (
          <>
            <div className="mb-2.5 flex items-center gap-2 pr-8">
              <Award className="h-4 w-4 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.5} />
              <div className="min-w-0">
                <h2 className="font-display text-base sm:text-lg font-semibold leading-tight text-[var(--text-primary)]">
                  Cédula profesional
                </h2>
                <p className="text-[10px] text-[var(--text-secondary)]">
                  Informativa, puede errar debido a homónimos
                </p>
              </div>
            </div>
            {profile.cedulas.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">Sin registro verificado en SEP.</p>
            ) : profile.cedulas.length === 1 ? (
              (() => {
                const c = profile.cedulas[0];
                return (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-xs">
                      <div className="min-w-0">
                        <p className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                          Número de cédula
                        </p>
                        <p className="mt-0.5 inline-flex items-center gap-1.5 font-mono text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                          <Hash className="h-3.5 w-3.5 text-[var(--accent-gold)]" strokeWidth={1.5} />
                          {c.cedula_number}
                        </p>
                      </div>
                      {c.year_issued && (
                        <div className="shrink-0 text-right">
                          <p className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                            Año
                          </p>
                          <p className="mt-0.5 inline-flex items-center gap-1 font-mono text-sm font-medium tabular-nums text-[var(--text-secondary)]">
                            <Calendar className="h-3.5 w-3.5" strokeWidth={1.5} />
                            {c.year_issued}
                          </p>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-col justify-center space-y-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-xs">
                      {c.profession && (
                        <p className="flex items-start gap-1.5 font-medium text-[var(--text-primary)]">
                          <GraduationCap className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.5} />
                          <span>{c.profession}</span>
                        </p>
                      )}
                      {c.institution && (
                        <p className="flex items-start gap-1.5 text-[var(--text-secondary)]">
                          <Building2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" strokeWidth={1.5} />
                          <span>{c.institution}</span>
                        </p>
                      )}
                    </div>
                  </div>
                );
              })()
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {profile.cedulas.map((c, idx) => (
                  <div
                    key={`${c.cedula_number}-${idx}`}
                    className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                        <Hash className="h-3 w-3 text-[var(--accent-gold)]" strokeWidth={1.5} />
                        {c.cedula_number}
                      </span>
                      {c.year_issued && (
                        <span className="inline-flex items-center gap-1 font-mono tabular-nums text-[var(--text-secondary)]">
                          <Calendar className="h-3 w-3" strokeWidth={1.5} />
                          {c.year_issued}
                        </span>
                      )}
                    </div>
                    {c.profession && (
                      <p className="flex items-center gap-1.5 text-[var(--text-primary)]">
                        <GraduationCap className="h-3 w-3 shrink-0 text-[var(--text-muted)]" strokeWidth={1.5} />
                        <span>{c.profession}</span>
                      </p>
                    )}
                    {c.institution && (
                      <p className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                        <Building2 className="h-3 w-3 shrink-0 text-[var(--text-muted)]" strokeWidth={1.5} />
                        <span>{c.institution}</span>
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </>
        );

      case 'ai_quality': {
        const activePillar = QUALITY_PILLARS.find((p) => p.scoreKey === activeQualityKey) ?? null;
        const activeReason = activePillar ? (profile.ai?.[activePillar.reasonKey] ?? null) : null;
        const activeScore = activePillar ? (profile.ai?.[activePillar.scoreKey] ?? null) : null;
        return (
          <>
            <button
              type="button"
              onClick={() => setQualityExpanded((prev) => !prev)}
              aria-expanded={qualityExpanded}
              className="flex w-full cursor-pointer flex-col text-left focus:outline-none"
            >
              <div className="flex w-full items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.5} />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <h2 className="font-display text-base sm:text-lg font-semibold text-[var(--text-primary)] leading-tight truncate">
                        Calidad de profesor
                      </h2>
                      {aiBadge}
                    </div>
                    <p className="text-[10px] text-[var(--text-secondary)]">
                      <strong>Mayor = mejor</strong>
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
                    {formatScore(aiQuality)}
                  </span>
                  <ChevronDown
                    className={cn(
                      'h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform duration-200',
                      qualityExpanded && 'rotate-180'
                    )}
                    strokeWidth={1.75}
                  />
                </div>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                <div
                  className={cn('h-full rounded-full transition-all duration-300', metricBarColor(aiQuality))}
                  style={{ width: `${Math.max(0, Math.min(100, (aiQuality ?? 0) * 10))}%` }}
                />
              </div>
            </button>

            <AnimatePresence initial={false}>
              {qualityExpanded && (
                <motion.div
                  key="quality-panel"
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }}
                  className="overflow-hidden"
                >
                  <div className="mt-3 space-y-2">
                    <p className="text-[10px] text-[var(--text-muted)]">
                      Toca un pilar para ver más detalles
                    </p>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {QUALITY_PILLARS.map((p) => {
                        const PIcon = p.icon;
                        const score = profile.ai?.[p.scoreKey] ?? null;
                        const reason = profile.ai?.[p.reasonKey] ?? null;
                        const isSelected = activeQualityKey === p.scoreKey;
                        return (
                          <button
                            key={p.scoreKey}
                            type="button"
                            onClick={() =>
                              reason &&
                              setActiveQualityKey((prev) => (prev === p.scoreKey ? null : p.scoreKey))
                            }
                            className={cn(
                              'flex min-w-0 flex-col rounded-lg border px-2.5 py-2 text-left transition-colors',
                              isSelected
                                ? 'border-[var(--accent-gold)] bg-[var(--accent-gold-muted)]'
                                : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)]',
                              reason && 'hover:border-[var(--accent-gold)]/60 cursor-pointer'
                            )}
                          >
                            <div className="flex w-full min-w-0 items-center justify-between gap-2">
                              <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-[var(--text-primary)]">
                                <PIcon className="h-3.5 w-3.5 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.6} />
                                <span className="truncate">{p.label}</span>
                              </span>
                              <span className="shrink-0 font-mono text-xs font-semibold tabular-nums text-[var(--text-primary)]">
                                {formatScore(score)}
                              </span>
                            </div>
                            <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-[var(--bg-surface)]">
                              <div
                                className={cn('h-full rounded-full', metricBarColor(score))}
                                style={{ width: `${Math.max(0, Math.min(100, (score ?? 0) * 10))}%` }}
                              />
                            </div>
                          </button>
                        );
                      })}
                    </div>
                    <AnimatePresence mode="wait" initial={false}>
                      {activePillar && activeReason && (
                        <motion.div
                          key={activePillar.scoreKey}
                          initial={{ opacity: 0, y: -4 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -4 }}
                          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                          className="rounded-lg border border-[var(--accent-gold)]/40 bg-[var(--bg-elevated)] px-3 py-2"
                        >
                          <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                            <activePillar.icon className="h-3.5 w-3.5 text-[var(--accent-gold)]" strokeWidth={1.6} />
                            {activePillar.label}
                            <span className="font-mono text-[var(--text-primary)] tabular-nums">
                              {formatScore(activeScore)}
                            </span>
                          </div>
                          <p className="text-[11px] leading-snug text-[var(--text-secondary)]">
                            {activeReason}
                          </p>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </>
        );
      }

      case 'ai_difficulty': {
        const activePillar = DIFFICULTY_PILLARS.find((p) => p.scoreKey === activeDiffKey) ?? null;
        const activeReason = activePillar ? (profile.ai?.[activePillar.reasonKey] ?? null) : null;
        const activeScore = activePillar ? (profile.ai?.[activePillar.scoreKey] ?? null) : null;
        return (
          <>
            <button
              type="button"
              onClick={() => setDiffExpanded((prev) => !prev)}
              aria-expanded={diffExpanded}
              className="flex w-full cursor-pointer flex-col text-left focus:outline-none"
            >
              <div className="flex w-full items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2">
                  <Gauge className="h-4 w-4 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.5} />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <h2 className="font-display text-base sm:text-lg font-semibold text-[var(--text-primary)] leading-tight truncate">
                        Facilidad de la clase
                      </h2>
                      {aiBadge}
                    </div>
                    <p className="text-[10px] text-[var(--text-secondary)]">
                      <strong>Mayor = más fácil</strong>
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
                    {formatScore(aiDifficulty)}
                  </span>
                  <ChevronDown
                    className={cn(
                      'h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform duration-200',
                      diffExpanded && 'rotate-180'
                    )}
                    strokeWidth={1.75}
                  />
                </div>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                <div
                  className={cn('h-full rounded-full transition-all duration-300', metricBarColor(aiDifficulty))}
                  style={{ width: `${Math.max(0, Math.min(100, (aiDifficulty ?? 0) * 10))}%` }}
                />
              </div>
            </button>

            <AnimatePresence initial={false}>
              {diffExpanded && (
                <motion.div
                  key="diff-panel"
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }}
                  className="overflow-hidden"
                >
                  <div className="mt-3 space-y-2">
                    <p className="text-[10px] text-[var(--text-muted)]">
                      Toca un pilar para ver más detalles
                    </p>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                      {DIFFICULTY_PILLARS.map((p) => {
                        const PIcon = p.icon;
                        const score = profile.ai?.[p.scoreKey] ?? null;
                        const reason = profile.ai?.[p.reasonKey] ?? null;
                        const isSelected = activeDiffKey === p.scoreKey;
                        return (
                          <button
                            key={p.scoreKey}
                            type="button"
                            onClick={() =>
                              reason &&
                              setActiveDiffKey((prev) => (prev === p.scoreKey ? null : p.scoreKey))
                            }
                            className={cn(
                              'flex min-w-0 flex-col rounded-lg border px-2.5 py-2 text-left transition-colors',
                              isSelected
                                ? 'border-[var(--accent-gold)] bg-[var(--accent-gold-muted)]'
                                : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)]',
                              reason && 'hover:border-[var(--accent-gold)]/60 cursor-pointer'
                            )}
                          >
                            <div className="flex w-full min-w-0 items-center justify-between gap-1.5">
                              <PIcon className="h-3.5 w-3.5 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.6} />
                              <span className="shrink-0 font-mono text-xs font-semibold tabular-nums text-[var(--text-primary)]">
                                {formatScore(score)}
                              </span>
                            </div>
                            <span className="mt-1 truncate text-[11px] font-medium text-[var(--text-secondary)]">
                              {p.label}
                            </span>
                            <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-[var(--bg-surface)]">
                              <div
                                className={cn('h-full rounded-full', metricBarColor(score))}
                                style={{ width: `${Math.max(0, Math.min(100, (score ?? 0) * 10))}%` }}
                              />
                            </div>
                          </button>
                        );
                      })}
                    </div>
                    <AnimatePresence mode="wait" initial={false}>
                      {activePillar && activeReason && (
                        <motion.div
                          key={activePillar.scoreKey}
                          initial={{ opacity: 0, y: -4 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -4 }}
                          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                          className="rounded-lg border border-[var(--accent-gold)]/40 bg-[var(--bg-elevated)] px-3 py-2"
                        >
                          <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                            <activePillar.icon className="h-3.5 w-3.5 text-[var(--accent-gold)]" strokeWidth={1.6} />
                            {activePillar.label}
                            <span className="font-mono text-[var(--text-primary)] tabular-nums">
                              {formatScore(activeScore)}
                            </span>
                          </div>
                          <p className="text-[11px] leading-snug text-[var(--text-secondary)]">
                            {activeReason}
                          </p>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </>
        );
      }

      case 'reviews':
        return (
          <>
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 pr-8">
              <div className="flex items-center gap-2 min-w-0">
                <MessageSquareText className="h-4 w-4 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.5} />
                <div className="min-w-0">
                  <h2 className="font-display text-base sm:text-lg font-semibold text-[var(--text-primary)]">
                    Reseñas sitio
                  </h2>
                  <p className="text-[11px] text-[var(--text-secondary)]">
                    100% anónimas · Sin nombre ni correo público.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReviewModalOpen(true)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent-ivory)] px-3 py-1.5 text-xs font-semibold text-[var(--text-on-ivory)] hover:opacity-90"
              >
                <MessageSquarePlus className="h-3.5 w-3.5" strokeWidth={1.5} />
                Escribir reseña
              </button>
            </div>

            {reviewsStatus === 'loading' ? (
              <p className="text-xs text-[var(--text-secondary)]">
                Cargando reseñas de la comunidad…
              </p>
            ) : reviewsStatus === 'offline' ? (
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--text-secondary)]">
                Las reseñas comunitarias no están disponibles en modo local o sin conexión.
              </div>
            ) : reviews.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">
                Aún no hay reseñas comunitarias para este profesor. Sé el primero en aportar.
              </p>
            ) : (
              <div className="space-y-2">
                {reviews.map((rev) => (
                  <div
                    key={rev.id}
                    className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2"
                  >
                    <div className="mb-1 flex flex-wrap items-center gap-3 text-[11px]">
                      <span className="font-mono tabular-nums text-[var(--text-primary)]">
                        Calidad: {rev.quality}/10
                      </span>
                      <span className="font-mono tabular-nums text-[var(--text-primary)]">
                        Accesibilidad: {rev.accessibility}/10
                      </span>
                      <span className="text-[var(--text-secondary)]">
                        Asistencia: {rev.attendance ? 'Sí' : 'No'}
                      </span>
                    </div>
                    <p className="text-xs leading-relaxed text-[var(--text-primary)]">
                      {rev.comment}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </>
        );
    }
  };

  return (
    <div style={themeStyle} className="mx-auto max-w-5xl space-y-2.5 px-3 py-3 pb-16 sm:px-6 sm:py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.5} />
            {fromResults ? 'Volver al horario' : 'Volver al catálogo'}
          </button>
        ) : fromResults ? (
          <button
            type="button"
            onClick={() => navigate('/app/generador/resultados')}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.5} />
            Volver al horario
          </button>
        ) : (
          <Link
            to="/app/catalogo"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.5} />
            Volver al catálogo
          </Link>
        )}

        {isCustomOrder && (
          <button
            type="button"
            onClick={() => {
              resetProfileWidgetOrder();
              triggerSyncPulse();
              toast.success('Orden de secciones restablecido.');
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] hover:border-[var(--accent-gold)] hover:text-[var(--text-primary)]"
          >
            <RotateCcw className="h-3 w-3" strokeWidth={1.5} />
            Restablecer orden
          </button>
        )}
      </div>

      {/* 1. Hero Card — Compact side-by-side layout with star on the right & uniform 3-col actions */}
      <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3.5 sm:p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            {contextSubjectName && (
              <p
                className="mb-0.5 text-xs sm:text-sm font-bold uppercase tracking-wide truncate"
                style={{ color: contextColorHex || 'var(--accent-gold)' }}
              >
                {contextSubjectName}
              </p>
            )}
            <h1 className="font-display text-xl sm:text-3xl font-semibold text-[var(--text-primary)] leading-tight">
              {profile.instructor.full_name}
            </h1>
            <p className="mt-0.5 text-[11px] sm:text-xs text-[var(--text-secondary)]">
              {profile.subjectIds.length} materia{profile.subjectIds.length === 1 ? '' : 's'} ·{' '}
              {profile.groupCodes.length} grupo{profile.groupCodes.length === 1 ? '' : 's'}
              {profile.isHelper ? ' · Ayudante' : ''}
            </p>
          </div>

          <div className="shrink-0">
            <DynamicStar score={realScore} size="lg" label="NPMLE" />
          </div>
        </div>

        <div className="mt-3 grid grid-cols-3 gap-2 sm:flex sm:w-auto sm:flex-wrap">
          <button
            type="button"
            onClick={() => {
              toggleForceInstructor(id);
              triggerSyncPulse();
            }}
            className={cn(
              'inline-flex h-9 items-center justify-center gap-1 rounded-lg border px-2 sm:px-3 text-[11px] sm:text-xs font-medium whitespace-nowrap transition-colors cursor-pointer',
              isForced
                ? 'border-[var(--subject-2-sage)] bg-[var(--subject-2-sage)]/15 text-[var(--subject-2-sage)]'
                : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[var(--accent-gold)]'
            )}
          >
            <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
            <span>{isForced ? 'Forzado' : 'Forzar'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              toggleBlockInstructor(id);
              triggerSyncPulse();
            }}
            className={cn(
              'inline-flex h-9 items-center justify-center gap-1 rounded-lg border px-2 sm:px-3 text-[11px] sm:text-xs font-medium whitespace-nowrap transition-colors cursor-pointer',
              isBlocked
                ? 'border-[var(--subject-5-terracotta)] bg-[var(--subject-5-terracotta)]/15 text-[var(--subject-5-terracotta)]'
                : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[var(--subject-5-terracotta)]'
            )}
          >
            <Ban className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
            <span>{isBlocked ? 'Bloqueado' : 'Bloquear'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (!isCompared && compareProfessorIds.length >= 2) {
                toast.info('Solo puedes comparar hasta 2 profesores a la vez.');
                return;
              }
              toggleCompareProfessor(id);
            }}
            className={cn(
              'inline-flex h-9 items-center justify-center gap-1 rounded-lg border px-2 sm:px-3 text-[11px] sm:text-xs font-medium whitespace-nowrap transition-colors cursor-pointer',
              isCompared
                ? 'border-[var(--accent-gold)] bg-[var(--accent-gold-muted)] text-[var(--accent-gold)]'
                : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[var(--accent-gold)]'
            )}
          >
            <Scale className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
            <span>{isCompared ? 'Comparado' : 'Comparar'}</span>
          </button>
        </div>
      </section>

      {/* Sections 2–9: Globally reorderable drag-and-drop widgets */}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        autoScroll={{ acceleration: 18, threshold: { x: 0, y: 0.22 } }}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
      >
        <SortableContext
          items={displayedWidgetOrder}
          strategy={verticalListSortingStrategy}
        >
          <div className="space-y-2.5">
            {displayedWidgetOrder
              .filter((widgetId) => widgetId !== 'reviews')
              .map((widgetId) => (
                <SortableWidget
                  key={widgetId}
                  id={widgetId}
                  label={WIDGET_LABELS[widgetId]}
                >
                  {renderWidgetBody(widgetId)}
                </SortableWidget>
              ))}
          </div>
        </SortableContext>
      </DndContext>

      {/* Review Modal */}
      {reviewModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Escribir reseña anónima"
          onClick={() => setReviewModalOpen(false)}
        >
          <form
            onSubmit={handleSubmitReview}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5"
          >
            <div className="mb-4 flex items-center justify-between">
              <h3 className="font-display text-xl font-semibold text-[var(--text-primary)]">
                Escribir reseña
              </h3>
              <button
                type="button"
                onClick={() => setReviewModalOpen(false)}
                className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
              >
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>

            <div className="mb-4 flex items-start gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3 text-xs text-[var(--text-secondary)]">
              <ShieldCheck
                className="mt-0.5 h-4 w-4 shrink-0 text-[var(--subject-2-sage)]"
                strokeWidth={1.5}
              />
              <span>
                Tu reseña es completamente anónima. Evita incluir datos personales tuyos o del
                docente.
              </span>
            </div>

            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-[var(--text-secondary)]">Calidad (1–10)</span>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={rQuality}
                    onChange={(e) => setRQuality(Number(e.target.value))}
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 font-mono text-sm tabular-nums text-[var(--text-primary)]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[var(--text-secondary)]">Accesibilidad (1–10)</span>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={rAccess}
                    onChange={(e) => setRAccess(Number(e.target.value))}
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 font-mono text-sm tabular-nums text-[var(--text-primary)]"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="space-y-1">
                  <span className="text-[var(--text-secondary)]">¿Toma asistencia?</span>
                  <select
                    value={rAttendance}
                    onChange={(e) => setRAttendance(e.target.value as 'si' | 'no')}
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  >
                    <option value="no">No</option>
                    <option value="si">Sí</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[var(--text-secondary)]">Calif. (opcional)</span>
                  <input
                    type="text"
                    value={rGrade}
                    onChange={(e) => setRGrade(e.target.value)}
                    placeholder="Ej. 9 o 10"
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[var(--text-secondary)]">Interés (opcional)</span>
                  <input
                    type="text"
                    value={rInterest}
                    onChange={(e) => setRInterest(e.target.value)}
                    placeholder="Alto / Medio / Bajo"
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--text-secondary)]">
                    Tu experiencia (mín. 20 palabras y 100 caracteres)
                  </span>
                  <span
                    className={cn(
                      'font-mono text-[11px] tabular-nums',
                      wordCount >= 20 && charCount >= 100
                        ? 'text-[var(--subject-2-sage)]'
                        : 'text-[var(--text-muted)]'
                    )}
                  >
                    {wordCount} pal · {charCount} car
                  </span>
                </div>
                <textarea
                  rows={4}
                  value={rComment}
                  onChange={(e) => setRComment(e.target.value)}
                  placeholder="Describe cómo explica, cómo evalúa y qué consejos darías a futuros estudiantes…"
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-gold)] focus:outline-none"
                />
              </label>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReviewModalOpen(false)}
                className="rounded-lg border border-[var(--border-hairline)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={!canSubmitReview}
                className="rounded-lg bg-[var(--accent-ivory)] px-4 py-2 text-xs font-semibold text-[var(--text-on-ivory)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {rSubmitting ? 'Enviando…' : 'Publicar reseña'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
