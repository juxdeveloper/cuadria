import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { X, Award, Scale, CheckCircle2, AlertCircle, ExternalLink } from 'lucide-react';
import { vaultClient, type ProfessorFullProfile } from '@/lib/vaultClient';
import { formatScore } from '@/lib/utils';
import { DynamicStar } from '@/components/ui/DynamicStar';

export interface ProfessorCompareModalProps {
  open: boolean;
  onClose: () => void;
  instructorIds: string[];
  onRemoveProfessor?: (instructorId: string) => void;
}

export const ProfessorCompareModal: React.FC<ProfessorCompareModalProps> = ({
  open,
  onClose,
  instructorIds,
  onRemoveProfessor,
}) => {
  const [profiles, setProfiles] = useState<ProfessorFullProfile[]>([]);
  const [loading, setLoading] = useState(false);
  const topScrollRef = useRef<HTMLDivElement | null>(null);
  const bottomScrollRef = useRef<HTMLDivElement | null>(null);
  const syncingScrollRef = useRef<'top' | 'bottom' | null>(null);

  const handleSyncedScroll = (source: 'top' | 'bottom') => () => {
    if (syncingScrollRef.current && syncingScrollRef.current !== source) return;
    const srcEl = source === 'top' ? topScrollRef.current : bottomScrollRef.current;
    const dstEl = source === 'top' ? bottomScrollRef.current : topScrollRef.current;
    if (!srcEl || !dstEl) return;
    syncingScrollRef.current = source;
    dstEl.scrollTop = srcEl.scrollTop;
    requestAnimationFrame(() => {
      syncingScrollRef.current = null;
    });
  };

  useEffect(() => {
    if (!open || instructorIds.length === 0) {
      setProfiles([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    Promise.all(instructorIds.slice(0, 2).map((id) => vaultClient.getProfessorProfile(id)))
      .then((results) => {
        if (!cancelled) {
          setProfiles(results.filter((p): p is ProfessorFullProfile => p !== null));
        }
      })
      .catch(() => {
        if (!cancelled) setProfiles([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, instructorIds]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  const getRealScore = (p: ProfessorFullProfile) => p.scoring?.real_score ?? null;
  const getAiGlobal = (p: ProfessorFullProfile) => p.ai?.global_score ?? null;
  const getAiQuality = (p: ProfessorFullProfile) => p.ai?.professor_score ?? null;
  const getAiDifficulty = (p: ProfessorFullProfile) => p.ai?.difficulty_score ?? null;
  const getAttendance = (p: ProfessorFullProfile) => p.ai?.mandatory_attendance_score ?? null;

  const metrics: Array<{
    key: string;
    label: string;
    hint?: string;
    render: (p: ProfessorFullProfile) => React.ReactNode;
  }> = [
    {
      key: 'npmle',
      label: 'NPMLE (Score real)',
      hint: '0–10, mayor = mejor',
      render: (p) => (
        <div className="flex items-center gap-2.5">
          <DynamicStar score={getRealScore(p)} size="sm" />
          <span className="text-xs text-[var(--text-secondary)]">
            {p.scoring?.rating_count ?? p.mp?.total_ratings ?? 0} reseñas
          </span>
        </div>
      ),
    },
    {
      key: 'ai_global',
      label: 'IA Global',
      hint: '0–10, mayor = mejor',
      render: (p) => (
        <span className="font-display text-lg font-semibold text-[var(--text-primary)] tabular-nums">
          {formatScore(getAiGlobal(p))}
        </span>
      ),
    },
    {
      key: 'ai_quality',
      label: 'IA Calidad docente',
      hint: '0–10, mayor = mejor',
      render: (p) => (
        <span className="font-display text-base font-medium text-[var(--text-primary)] tabular-nums">
          {formatScore(getAiQuality(p))}
        </span>
      ),
    },
    {
      key: 'ai_difficulty',
      label: 'IA Accesibilidad',
      hint: 'mayor = más fácil',
      render: (p) => (
        <span className="font-display text-base font-medium text-[var(--text-primary)] tabular-nums">
          {formatScore(getAiDifficulty(p))}
        </span>
      ),
    },
    {
      key: 'attendance',
      label: 'Asistencia obligatoria',
      hint: 'No afecta el promedio',
      render: (p) => (
        <span className="font-mono text-sm text-[var(--text-secondary)] tabular-nums">
          {formatScore(getAttendance(p))}
        </span>
      ),
    },
    {
      key: 'mp',
      label: 'MisProfesores (bruto)',
      render: (p) => (
        <div className="text-sm">
          <span className="font-mono text-[var(--text-primary)] tabular-nums">
            {formatScore(p.mp?.global_score ?? null)}
          </span>
          {p.mp?.recommendation_percentage !== null &&
            p.mp?.recommendation_percentage !== undefined && (
              <span className="ml-2 text-xs text-[var(--text-secondary)]">
                ({Math.round(p.mp.recommendation_percentage)}% rec.)
              </span>
            )}
        </div>
      ),
    },
    {
      key: 'cedula',
      label: 'Cédula SEP',
      render: (p) => {
        const latest = p.cedulas[0];
        if (!latest) {
          return <span className="text-xs text-[var(--text-muted)]">Sin registro verificado</span>;
        }
        return (
          <div className="space-y-0.5 text-xs">
            <div className="flex items-center gap-1.5 font-mono text-[var(--text-primary)]">
              <Award className="h-3.5 w-3.5 text-[var(--accent-gold)]" strokeWidth={1.5} />
              <span>{latest.cedula_number}</span>
              {latest.year_issued && (
                <span className="text-[var(--text-secondary)]">({latest.year_issued})</span>
              )}
            </div>
            {latest.profession && (
              <p className="text-[var(--text-secondary)] line-clamp-2">{latest.profession}</p>
            )}
            {latest.institution && (
              <p className="text-[var(--text-muted)] line-clamp-1">{latest.institution}</p>
            )}
          </div>
        );
      },
    },
    {
      key: 'pros',
      label: 'Top 3 ventajas',
      render: (p) => {
        const pros = (p.ai?.advantages ?? []).slice(0, 3);
        if (pros.length === 0) {
          return <span className="text-xs text-[var(--text-muted)]">Sin datos suficientes</span>;
        }
        return (
          <ul className="space-y-1.5 text-xs text-[var(--text-secondary)]">
            {pros.map((item, idx) => (
              <li key={idx} className="flex items-start gap-1.5">
                <CheckCircle2
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-open)]"
                  strokeWidth={1.5}
                />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        );
      },
    },
    {
      key: 'cons',
      label: 'Top 3 desventajas',
      render: (p) => {
        const cons = (p.ai?.disadvantages ?? []).slice(0, 3);
        if (cons.length === 0) {
          return <span className="text-xs text-[var(--text-muted)]">Sin datos suficientes</span>;
        }
        return (
          <ul className="space-y-1.5 text-xs text-[var(--text-secondary)]">
            {cons.map((item, idx) => (
              <li key={idx} className="flex items-start gap-1.5">
                <AlertCircle
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-conflict)]"
                  strokeWidth={1.5}
                />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        );
      },
    },
  ];

  const renderMobilePane = (
    p: ProfessorFullProfile,
    refObj: React.RefObject<HTMLDivElement | null>,
    source: 'top' | 'bottom'
  ) => (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
      <div className="shrink-0 flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2">
        <Link
          to={`/app/profesor/${String(p.instructor.id)}`}
          onClick={onClose}
          className="min-w-0 inline-flex items-center gap-1.5 font-display text-sm font-semibold text-[var(--text-primary)] hover:text-[var(--accent-gold)]"
        >
          <span className="truncate">{p.instructor.full_name}</span>
          <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-60" strokeWidth={1.5} />
        </Link>
        {onRemoveProfessor && (
          <button
            type="button"
            onClick={() => onRemoveProfessor(String(p.instructor.id))}
            className="shrink-0 rounded-md border border-[var(--border-hairline)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--status-conflict)]"
          >
            Quitar
          </button>
        )}
      </div>
      <div
        ref={refObj}
        onScroll={handleSyncedScroll(source)}
        className="flex-1 min-h-0 overflow-y-auto px-3 divide-y divide-[var(--border-hairline)]"
      >
        {metrics.map((m) => (
          <div key={m.key} className="py-2.5 min-h-[72px]">
            <div className="mb-1 flex items-baseline justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--accent-gold)]">
                {m.label}
              </span>
              {m.hint && (
                <span className="text-[10px] text-[var(--text-muted)] truncate">{m.hint}</span>
              )}
            </div>
            {m.render(p)}
          </div>
        ))}
      </div>
    </div>
  );

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 p-0 md:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Comparador de profesores"
      onClick={onClose}
    >
      <div
        className="flex h-dvh md:h-auto md:max-h-[90vh] w-full md:max-w-5xl flex-col overflow-hidden rounded-none md:rounded-xl border-0 md:border md:border-[var(--border-hairline)] bg-[var(--bg-surface)]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between border-b border-[var(--border-hairline)] px-4 md:px-5 py-3 md:py-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <Scale className="h-5 w-5 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.5} />
            <div className="min-w-0">
              <h2 className="font-display text-lg md:text-xl font-semibold text-[var(--text-primary)] truncate">
                Comparar profesores
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-lg border border-[var(--border-hairline)] p-2 text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
            aria-label="Cerrar comparador"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-hidden md:overflow-y-auto p-2.5 md:p-5 flex flex-col">
          {loading ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 py-16 text-sm text-[var(--text-secondary)]">
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-[var(--border-hairline)] border-t-[var(--accent-gold)]" />
              <span>Cargando perfiles seleccionados...</span>
            </div>
          ) : profiles.length === 0 ? (
            <div className="flex-1 flex items-center justify-center text-center text-sm text-[var(--text-secondary)] px-4">
              Selecciona profesores en el catálogo para comparar.
            </div>
          ) : (
            <>
              {/* Desktop 2-column table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-[var(--border-hairline)]">
                      <th className="w-44 py-3 pr-4 text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
                        Métrica
                      </th>
                      {profiles.map((p) => (
                        <th key={String(p.instructor.id)} className="px-4 py-3 align-top">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <Link
                                to={`/app/profesor/${String(p.instructor.id)}`}
                                onClick={onClose}
                                className="inline-flex items-center gap-1 font-display text-base font-semibold text-[var(--text-primary)] hover:text-[var(--accent-gold)]"
                              >
                                <span className="truncate">{p.instructor.full_name}</span>
                                <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-60" strokeWidth={1.5} />
                              </Link>
                              <p className="mt-0.5 text-xs font-normal text-[var(--text-muted)]">
                                {p.subjectIds.length} materia{p.subjectIds.length === 1 ? '' : 's'}
                              </p>
                            </div>
                            {onRemoveProfessor && (
                              <button
                                type="button"
                                onClick={() => onRemoveProfessor(String(p.instructor.id))}
                                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                                aria-label={`Quitar a ${p.instructor.full_name}`}
                              >
                                <X className="h-3.5 w-3.5" strokeWidth={1.5} />
                              </button>
                            )}
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)]">
                    {metrics.map((m) => (
                      <tr key={m.key}>
                        <td className="py-3.5 pr-4 align-top">
                          <div className="text-xs font-medium text-[var(--text-primary)]">{m.label}</div>
                          {m.hint && (
                            <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">{m.hint}</div>
                          )}
                        </td>
                        {profiles.map((p) => (
                          <td key={String(p.instructor.id)} className="px-4 py-3.5 align-top">
                            {m.render(p)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile top-and-bottom synchronized view */}
              <div className="md:hidden flex-1 min-h-0 flex flex-col gap-2">
                {profiles[0] && renderMobilePane(profiles[0], topScrollRef, 'top')}
                {profiles[1] ? (
                  renderMobilePane(profiles[1], bottomScrollRef, 'bottom')
                ) : (
                  <div className="flex-1 min-h-0 flex items-center justify-center rounded-xl border border-dashed border-[var(--border-hairline)] px-4 text-center text-xs text-[var(--text-muted)]">
                    Selecciona un segundo profesor para comparar arriba y abajo.
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
