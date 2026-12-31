import React from 'react';
import type { GeneratorPhase } from '../../types/schema';
import { cn } from '../../lib/utils';

export interface PhaseProgressItem {
  id: GeneratorPhase;
  label: string;
  shortLabel?: string;
}

export interface PhaseProgressBarProps {
  currentPhase: GeneratorPhase;
  phases: PhaseProgressItem[];
  variant?: 'bottom' | 'overlay';
  hidden?: boolean;
  onNavigate?: (phase: GeneratorPhase) => void;
  canGoPrev?: boolean;
  canGoNext?: boolean;
  alignRight?: boolean;
  className?: string;
}

/**
 * Non-interactive, icon-free horizontal phase indicator anchored to the bottom
 * of the generator shell (and overlaid with fade-out on the results screen).
 */
export const PhaseProgressBar: React.FC<PhaseProgressBarProps> = ({
  currentPhase,
  phases,
  variant = 'bottom',
  hidden = false,
  className,
}) => {
  const currentIndex = Math.max(
    0,
    phases.findIndex((p) => p.id === currentPhase)
  );
  const pct = phases.length > 0 ? ((currentIndex + 1) / phases.length) * 100 : 0;

  return (
    <div
      role="progressbar"
      aria-label="Progreso del generador"
      aria-valuemin={1}
      aria-valuemax={phases.length}
      aria-valuenow={currentIndex + 1}
      aria-hidden={hidden || undefined}
      className={cn(
        'pointer-events-none select-none w-full shrink-0 border-t border-[var(--border-hairline)] px-3 pt-2 pb-2 sm:px-6 transition-opacity duration-500 ease-out',
        variant === 'overlay'
          ? 'absolute inset-x-0 bottom-0 z-30 bg-[var(--bg-canvas)]/95'
          : 'relative bg-[var(--bg-canvas)]',
        hidden ? 'opacity-0' : 'opacity-100',
        className
      )}
    >
      <div className="mx-auto max-w-5xl space-y-1.5">
        {/* Continuous thin illuminated track */}
        <div className="relative h-[3px] w-full overflow-hidden rounded-full bg-[var(--border-hairline)]">
          <div
            className="h-full rounded-full bg-[var(--accent-gold)] transition-[width] duration-300 ease-out"
            style={{ width: `${pct}%` }}
          />
        </div>

        {/* Clean text-only phase labels (no icons, non-interactive) */}
        <div
          className="grid gap-1 text-center"
          style={{ gridTemplateColumns: `repeat(${phases.length}, minmax(0, 1fr))` }}
        >
          {phases.map((phase, idx) => {
            const isActive = idx === currentIndex;
            const isDone = idx < currentIndex;
            return (
              <span
                key={phase.id}
                className={cn(
                  'truncate text-[10px] tracking-wide transition-colors sm:text-[11px]',
                  isActive
                    ? 'font-semibold text-[var(--accent-gold)]'
                    : isDone
                      ? 'font-medium text-[var(--text-secondary)]'
                      : 'text-[var(--text-muted)]'
                )}
              >
                <span className="sm:hidden">{phase.shortLabel ?? phase.label}</span>
                <span className="hidden sm:inline">{phase.label}</span>
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
};
