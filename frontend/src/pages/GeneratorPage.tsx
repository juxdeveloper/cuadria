import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAppStore } from '@/store/useAppStore';
import {
  PhaseProgressBar,
  type PhaseProgressItem,
} from '@/components/chrome/PhaseProgressBar';
import { Phase1Faculty } from '@/components/generator/Phase1Faculty';
import { Phase2Academic } from '@/components/generator/Phase2Academic';
import { Phase3Courses } from '@/components/generator/Phase3Courses';
import { Phase4Options } from '@/components/generator/Phase4Options';
import { Phase5Results } from '@/components/generator/Phase5Results';
import { InviteOnlyModal } from '@/components/ui/InviteOnlyModal';
import { isEmailWhitelisted, RESTRICTED_FI_COMP_2023_SEM4_IDS } from '@/lib/whitelist';
import type { GeneratorPhase } from '@/types/schema';

const PHASES: PhaseProgressItem[] = [
  { id: 'facultad', label: 'Facultad', shortLabel: 'Facultad' },
  { id: 'academico', label: 'Carrera', shortLabel: 'Carrera' },
  { id: 'materias', label: 'Materias', shortLabel: 'Materias' },
  { id: 'opciones', label: 'Ajustes', shortLabel: 'Ajustes' },
  { id: 'resultados', label: 'Resultados', shortLabel: 'Horarios' },
];

const PHASE_ORDER: GeneratorPhase[] = [
  'facultad',
  'academico',
  'materias',
  'opciones',
  'resultados',
];

function isGeneratorPhase(value: string | undefined): value is GeneratorPhase {
  return (
    value === 'facultad' ||
    value === 'academico' ||
    value === 'materias' ||
    value === 'opciones' ||
    value === 'resultados'
  );
}

export const GeneratorPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const isGeneratorRoute = location.pathname.startsWith('/app/generador');
  const pathPhase = isGeneratorRoute
    ? location.pathname.replace(/^\/app\/generador\/?/, '').split('/')[0]
    : undefined;

  const activeSchoolSlug = useAppStore((s) => s.activeSchoolSlug);
  const selectedSubjectIds = useAppStore((s) => s.selectedSubjectIds);
  const userEmail = useAppStore((s) => s.userEmail);
  const pendingScheduleTarget = useAppStore((s) => s.pendingScheduleTarget);
  const setCuadrixContext = useAppStore((s) => s.setCuadrixContext);

  const hasBlockedPersisted =
    activeSchoolSlug === 'fingenieria' &&
    !isEmailWhitelisted(userEmail) &&
    selectedSubjectIds.some((id) => RESTRICTED_FI_COMP_2023_SEM4_IDS.has(String(id)));
  const [inviteOpen, setInviteOpen] = useState(false);

  const hasSetupComplete = Boolean(activeSchoolSlug && selectedSubjectIds.length > 0);

  // Remember the last active generator phase while another keep-alive tab is open.
  // If user already chose faculty + subjects, default to 'opciones' (Ajustes) instead of restarting from 'facultad'.
  const lastPhaseRef = useRef<GeneratorPhase>(
    isGeneratorPhase(pathPhase)
      ? pathPhase
      : pendingScheduleTarget
        ? 'resultados'
        : hasSetupComplete
          ? 'opciones'
          : 'facultad'
  );
  if (isGeneratorPhase(pathPhase)) {
    lastPhaseRef.current = pathPhase;
  }

  const currentPhase: GeneratorPhase = isGeneratorPhase(pathPhase)
    ? pathPhase
    : lastPhaseRef.current;

  const currentIdx = Math.max(0, PHASE_ORDER.indexOf(currentPhase));

  // Track which phases have been visited so sliding back/forward is instant
  const [visitedPhases, setVisitedPhases] = useState<Set<GeneratorPhase>>(
    () => new Set<GeneratorPhase>(['facultad', currentPhase])
  );

  useEffect(() => {
    setVisitedPhases((prev) => {
      if (prev.has(currentPhase)) return prev;
      const next = new Set(prev);
      next.add(currentPhase);
      return next;
    });
  }, [currentPhase]);

  // Hide PhaseProgressBar immediately when entering "resultados" for a clean transition

  // Normalize ONLY bare /app/generador (never steal focus from other keep-alive tabs!)
  // and enforce selecting subjects before entering opciones/resultados.
  useEffect(() => {
    if (!isGeneratorRoute) return;
    if (!isGeneratorPhase(pathPhase)) {
      const targetPhase = pendingScheduleTarget
        ? 'resultados'
        : hasSetupComplete && lastPhaseRef.current === 'facultad'
          ? 'opciones'
          : lastPhaseRef.current;
      navigate(`/app/generador/${targetPhase}`, { replace: true });
      return;
    }
    if (
      (pathPhase === 'opciones' || pathPhase === 'resultados') &&
      selectedSubjectIds.length === 0 &&
      !pendingScheduleTarget
    ) {
      navigate(activeSchoolSlug ? '/app/generador/materias' : '/app/generador/facultad', {
        replace: true,
      });
    }
  }, [
    isGeneratorRoute,
    pathPhase,
    pendingScheduleTarget,
    hasSetupComplete,
    selectedSubjectIds.length,
    activeSchoolSlug,
    navigate,
  ]);

  // Update Cuadrix context for Phases 1–4 only when Generator tab is active
  useEffect(() => {
    if (!isGeneratorRoute || currentPhase === 'resultados') return;
    setCuadrixContext({
      route: `/app/generador/${currentPhase}`,
      schoolSlug: activeSchoolSlug,
      offeringIds: [],
    });
  }, [isGeneratorRoute, currentPhase, activeSchoolSlug, setCuadrixContext]);

  // Intercept non-whitelisted users who already had restricted subjects persisted
  useEffect(() => {
    if (
      isGeneratorRoute &&
      hasBlockedPersisted &&
      (currentPhase === 'opciones' || currentPhase === 'resultados')
    ) {
      setInviteOpen(true);
      navigate('/app/generador/materias', { replace: true });
    }
  }, [isGeneratorRoute, hasBlockedPersisted, currentPhase, navigate]);

  const goToPhase = useCallback(
    (phase: GeneratorPhase) => {
      if (phase === currentPhase) return;
      if (
        hasBlockedPersisted &&
        (phase === 'opciones' || phase === 'resultados')
      ) {
        setInviteOpen(true);
        return;
      }
      navigate(`/app/generador/${phase}`);
    },
    [currentPhase, hasBlockedPersisted, navigate]
  );

  const isResultsPhase = currentPhase === 'resultados';

  return (
    <div className="relative h-full md:h-[calc(100dvh-56px)] w-full overflow-hidden flex flex-col bg-[var(--bg-canvas)]">
      {/* Horizontal sliding viewport for all 5 generator phases (matches tab-switch feel) */}
      <div className="relative flex-1 min-h-0 overflow-hidden">
        <div
          className="flex h-full w-[500%] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform"
          style={{ transform: `translateX(-${currentIdx * 20}%)` }}
        >
          <div className="h-full min-h-0 w-1/5 shrink-0 overflow-hidden">
            {visitedPhases.has('facultad') && (
              <Phase1Faculty onAdvance={() => goToPhase('academico')} />
            )}
          </div>

          <div className="h-full min-h-0 w-1/5 shrink-0 overflow-hidden">
            {visitedPhases.has('academico') && (
              <Phase2Academic
                onBack={() => goToPhase('facultad')}
                onAdvance={() => goToPhase('materias')}
              />
            )}
          </div>

          <div className="h-full min-h-0 w-1/5 shrink-0 overflow-hidden">
            {visitedPhases.has('materias') && (
              <Phase3Courses
                onBack={() => goToPhase('academico')}
                onAdvance={() => goToPhase('opciones')}
              />
            )}
          </div>

          <div className="h-full min-h-0 w-1/5 shrink-0 overflow-hidden">
            {visitedPhases.has('opciones') && (
              <Phase4Options
                onBack={() => goToPhase('materias')}
                onGenerate={() => goToPhase('resultados')}
              />
            )}
          </div>

          <div className="h-full min-h-0 w-1/5 shrink-0 overflow-hidden">
            {visitedPhases.has('resultados') && (
              <Phase5Results onBackToOptions={() => goToPhase('opciones')} />
            )}
          </div>
        </div>
      </div>

      {/* Bottom stationary PhaseProgressBar — hidden immediately on results for zero overlap */}
      <PhaseProgressBar
        currentPhase={currentPhase}
        phases={PHASES}
        variant={isResultsPhase ? 'overlay' : 'bottom'}
        hidden={isResultsPhase}
      />

      <InviteOnlyModal
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        userEmail={userEmail}
      />
    </div>
  );
};

export default GeneratorPage;
