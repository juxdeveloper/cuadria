import React from 'react';
import { ArrowLeft, ArrowRight, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface PhaseNavFooterProps {
  onBack?: () => void;
  backLabel?: string;
  backDisabled?: boolean;
  onNext: () => void;
  nextLabel?: string;
  nextDisabled?: boolean;
  nextLoading?: boolean;
  nextLoadingLabel?: string;
  extraRight?: React.ReactNode;
  className?: string;
}

/**
 * Standardized bottom navigation bar shared by generator Phases 1–4.
 * Always places "Anterior" on the left and "Siguiente" on the right
 * directly above the persistent PhaseProgressBar.
 */
export const PhaseNavFooter: React.FC<PhaseNavFooterProps> = ({
  onBack,
  backLabel = 'Anterior',
  backDisabled = false,
  onNext,
  nextLabel = 'Siguiente',
  nextDisabled = false,
  nextLoading = false,
  nextLoadingLabel = 'Cargando…',
  extraRight,
  className,
}) => {
  return (
    <div
      className={cn(
        'shrink-0 w-full border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 py-2.5 sm:px-6',
        className
      )}
    >
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-3">
        {onBack ? (
          <button
            type="button"
            onClick={onBack}
            disabled={backDisabled}
            className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 text-xs sm:text-sm font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" strokeWidth={1.6} />
            <span>{backLabel}</span>
          </button>
        ) : (
          <div aria-hidden="true" className="h-10 shrink-0" />
        )}

        <div className="flex items-center gap-2.5 min-w-0">
          {extraRight}
          <button
            type="button"
            onClick={onNext}
            disabled={nextDisabled || nextLoading}
            className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl bg-[var(--accent-ivory)] px-5 text-xs sm:text-sm font-semibold text-[var(--text-on-ivory)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
          >
            {nextLoading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} />
                <span>{nextLoadingLabel}</span>
              </>
            ) : (
              <>
                <span>{nextLabel}</span>
                <ArrowRight className="h-4 w-4" strokeWidth={1.75} />
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
