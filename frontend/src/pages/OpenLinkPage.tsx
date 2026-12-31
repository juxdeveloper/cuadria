import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { useAppStore } from '@/store/useAppStore';
import { decodeSharePayload, parseShareHash } from '@/lib/sharing';
import type { SchoolSlug } from '@/types/schema';

const PENDING_HASH_KEY = 'cuadria_pending_hash';
const LEGACY_PENDING_HASH_KEY = 'cuadria_pending_share_hash';

interface SharedSchedulePayload {
  name?: string;
  schoolSlug?: SchoolSlug;
  school?: SchoolSlug;
  optionIndex?: number;
  opt?: number;
  offeringIds?: string[];
  o?: string[];
  configSnapshot?: Record<string, unknown>;
  cfg?: Record<string, unknown>;
}

interface SharedPresetPayload {
  name?: string;
  schoolSlug?: SchoolSlug;
  configSnapshot?: Record<string, unknown>;
  config?: {
    schoolSlug?: SchoolSlug;
    subjectIds?: string[];
    subjectPriorityTiers?: string[][];
    onlyWithQuota?: boolean;
  };
}

interface SharedRankingPayload {
  subjectId?: string;
  instructorIds?: string[];
}

export const OpenLinkPage: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const {
    isUnlocked,
    activeSchoolSlug,
    setActiveSchoolSlug,
    setPendingScheduleTarget,
    applyConfigSnapshot,
    saveList,
    setManualRanking,
    clearSubjects,
    addSubject,
    setSubjectTiers,
    updateGenerator,
    triggerSyncPulse,
  } = useAppStore();

  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const rawHash =
      location.hash ||
      sessionStorage.getItem(PENDING_HASH_KEY) ||
      sessionStorage.getItem(LEGACY_PENDING_HASH_KEY) ||
      '';
    const parsed = parseShareHash(rawHash);

    if (!parsed) {
      setError('El enlace compartido no es válido o está incompleto.');
      return;
    }

    if (!isUnlocked) {
      sessionStorage.setItem(PENDING_HASH_KEY, rawHash);
      toast.info('Inicia sesión para importar este enlace compartido.');
      navigate('/login', { replace: true });
      return;
    }

    const clearPending = () => {
      sessionStorage.removeItem(PENDING_HASH_KEY);
      sessionStorage.removeItem(LEGACY_PENDING_HASH_KEY);
    };

    try {
      if (parsed.prefix === 's') {
        const data = decodeSharePayload<SharedSchedulePayload>(parsed.encoded);
        const resolvedConfigSnapshot = data.configSnapshot ?? data.cfg;
        const resolvedOptionIndex = data.optionIndex ?? data.opt;
        const resolvedOfferingIds = data.offeringIds ?? data.o;
        const snapSlug =
          resolvedConfigSnapshot &&
          typeof resolvedConfigSnapshot.activeSchoolSlug === 'string'
            ? (resolvedConfigSnapshot.activeSchoolSlug as SchoolSlug)
            : null;
        const targetSlug =
          data.schoolSlug ?? data.school ?? snapSlug ?? activeSchoolSlug ?? 'fingenieria';
        const optionIndex =
          typeof resolvedOptionIndex === 'number' && Number.isFinite(resolvedOptionIndex)
            ? Math.max(1, Math.floor(resolvedOptionIndex))
            : 1;

        if (resolvedConfigSnapshot) {
          applyConfigSnapshot(resolvedConfigSnapshot);
        } else if (Array.isArray(resolvedOfferingIds) && resolvedOfferingIds.length > 0) {
          // Backward compatibility for legacy #s= links without configSnapshot
          saveList(data.name || 'Horario compartido', resolvedOfferingIds, targetSlug);
        }

        setActiveSchoolSlug(targetSlug);
        setPendingScheduleTarget({
          schoolSlug: targetSlug,
          optionIndex,
          source: 'share',
        });
        triggerSyncPulse();
        toast.success(
          data.name
            ? `Abriendo "${data.name}" (Opción #${optionIndex}).`
            : `Abriendo horario compartido (Opción #${optionIndex}).`
        );
        clearPending();
        navigate('/app/generador/resultados', { replace: true });
        return;
      }

      if (parsed.prefix === 'p') {
        const data = decodeSharePayload<SharedPresetPayload>(parsed.encoded);
        if (data.configSnapshot) {
          applyConfigSnapshot(data.configSnapshot);
          const snapSlug =
            typeof data.configSnapshot.activeSchoolSlug === 'string'
              ? (data.configSnapshot.activeSchoolSlug as SchoolSlug)
              : null;
          if (data.schoolSlug ?? snapSlug) {
            setActiveSchoolSlug((data.schoolSlug ?? snapSlug)!);
          }
        } else {
          const slug = data.schoolSlug ?? data.config?.schoolSlug;
          if (slug) setActiveSchoolSlug(slug);
          if (Array.isArray(data.config?.subjectIds)) {
            clearSubjects();
            for (const sid of data.config.subjectIds) {
              addSubject(sid);
            }
          }
          if (Array.isArray(data.config?.subjectPriorityTiers)) {
            setSubjectTiers(data.config.subjectPriorityTiers);
          }
          if (typeof data.config?.onlyWithQuota === 'boolean') {
            updateGenerator({ onlyWithQuota: data.config.onlyWithQuota });
          }
        }
        triggerSyncPulse();
        toast.success(`Ajuste "${data.name || 'compartido'}" cargado en el Generador.`);
        clearPending();
        navigate('/app/generador/opciones', { replace: true });
        return;
      }

      if (parsed.prefix === 'r') {
        const data = decodeSharePayload<SharedRankingPayload>(parsed.encoded);
        if (data.subjectId && Array.isArray(data.instructorIds)) {
          setManualRanking(data.subjectId, data.instructorIds);
          triggerSyncPulse();
          toast.success('Ranking manual importado correctamente.');
          clearPending();
          navigate('/app/generador/opciones', { replace: true });
          return;
        }
        throw new Error('Ranking inválido');
      }
    } catch {
      clearPending();
      setError('No se pudo leer el contenido del enlace compartido.');
    }
  }, [
    location.hash,
    isUnlocked,
    activeSchoolSlug,
    navigate,
    setActiveSchoolSlug,
    setPendingScheduleTarget,
    applyConfigSnapshot,
    saveList,
    setManualRanking,
    clearSubjects,
    addSubject,
    setSubjectTiers,
    updateGenerator,
    triggerSyncPulse,
  ]);

  if (error) {
    return (
      <div className="mx-auto flex max-w-md flex-col items-center justify-center px-4 py-24 text-center">
        <h1 className="font-display text-2xl font-semibold text-[var(--text-primary)]">
          Enlace no válido
        </h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">{error}</p>
        <button
          type="button"
          onClick={() => navigate('/app/generador/facultad', { replace: true })}
          className="mt-6 rounded-lg bg-[var(--accent-ivory)] px-5 py-2 text-xs font-semibold text-[var(--text-on-ivory)]"
        >
          Ir al Generador
        </button>
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-md flex-col items-center justify-center gap-3 px-4 py-24 text-sm text-[var(--text-secondary)]">
      <div className="h-6 w-6 animate-spin rounded-full border-2 border-[var(--border-hairline)] border-t-[var(--accent-gold)]" />
      <span>Importando enlace compartido…</span>
    </div>
  );
};
