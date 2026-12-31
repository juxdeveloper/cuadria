import React, { useEffect, useState } from 'react';
import { cn } from '../../lib/utils';

const footerListeners = new Set<(visible: boolean) => void>();
let currentMainFooterVisible = false;

export function notifyMainFooterVisibility(visible: boolean): void {
  if (currentMainFooterVisible === visible) return;
  currentMainFooterVisible = visible;
  footerListeners.forEach((listener) => listener(visible));
}

export function useMainFooterVisible(): boolean {
  const [visible, setVisible] = useState(currentMainFooterVisible);

  useEffect(() => {
    setVisible(currentMainFooterVisible);
    const handler = (next: boolean) => setVisible(next);
    footerListeners.add(handler);
    return () => {
      footerListeners.delete(handler);
    };
  }, []);

  return visible;
}

const InstagramIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <rect x="2" y="2" width="20" height="20" rx="5" />
    <circle cx="12" cy="12" r="4.5" />
    <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
  </svg>
);

const GithubIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.4 5.4 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65S8.93 17.38 9 18v4" />
    <path d="M9 18c-4.51 2-5-2-7-2" />
  </svg>
);

export interface CompactFooterProps {
  /** Explicitly hide or show the compact footer. When omitted, auto-hides while GlobalFooter is visible. */
  hidden?: boolean;
  className?: string;
}

export const CompactFooter: React.FC<CompactFooterProps> = ({
  hidden,
  className,
}) => {
  const mainFooterVisible = useMainFooterVisible();
  const isHidden = hidden !== undefined ? hidden : mainFooterVisible;

  return (
    <aside
      aria-label="Enlaces rápidos"
      aria-hidden={isHidden}
      className={cn(
        'fixed right-3 bottom-3 z-30 inline-flex h-9 items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1.5 text-xs text-[var(--text-secondary)] transition-all duration-150',
        isHidden
          ? 'pointer-events-none translate-y-3 opacity-0'
          : 'translate-y-0 opacity-100',
        className
      )}
    >
      <a
        href="https://instagram.com/juxdeveloper"
        target="_blank"
        rel="noopener noreferrer"
        tabIndex={isHidden ? -1 : undefined}
        aria-label="Instagram @juxdeveloper"
        title="Instagram @juxdeveloper"
        className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--accent-gold)]"
      >
        <InstagramIcon className="h-3.5 w-3.5" />
      </a>

      <span aria-hidden="true" className="h-3.5 w-px bg-[var(--border-hairline)]" />

      <a
        href="https://github.com/juxdeveloper/cuadria"
        target="_blank"
        rel="noopener noreferrer"
        tabIndex={isHidden ? -1 : undefined}
        aria-label="Starme en GitHub"
        title="Starme en GitHub"
        className="inline-flex h-7 items-center gap-1.5 rounded-full px-2 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--accent-gold)]"
      >
        <GithubIcon className="h-3.5 w-3.5 shrink-0" />
        <span className="leading-none">Starme</span>
      </a>
    </aside>
  );
};
