import React, { useEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { cn } from '../../lib/utils';
import { notifyMainFooterVisibility } from './CompactFooter';

export interface GlobalFooterProps {
  className?: string;
  /** Called whenever the global footer enters or leaves the viewport. */
  onVisibilityChange?: (isVisible: boolean) => void;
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

export const GlobalFooter: React.FC<GlobalFooterProps> = ({
  className,
  onVisibilityChange,
}) => {
  const footerRef = useRef<HTMLElement>(null);
  const location = useLocation();
  const isLanding = location.pathname === '/' || location.pathname === '/welcome';

  useEffect(() => {
    const el = footerRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        const visible = entry.isIntersecting;
        notifyMainFooterVisibility(visible);
        onVisibilityChange?.(visible);
      },
      { threshold: 0, rootMargin: '0px 0px 48px 0px' }
    );

    observer.observe(el);
    return () => {
      observer.disconnect();
      notifyMainFooterVisibility(false);
      onVisibilityChange?.(false);
    };
  }, [onVisibilityChange]);

  return (
    <footer
      ref={footerRef}
      className={cn(
        'w-full border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)] py-4',
        className
      )}
    >
      <div className="mx-auto flex max-w-[1440px] flex-col items-center justify-between gap-3 px-4 text-xs text-[var(--text-secondary)] sm:px-6 lg:flex-row">
        {/* Legal links */}
        <nav aria-label="Enlaces legales" className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5">
          <Link to="/terminos" className="hover:text-[var(--text-primary)]">
            Términos y Condiciones
          </Link>
          <Link to="/privacidad" className="hover:text-[var(--text-primary)]">
            Aviso de Privacidad
          </Link>
          <Link
            to="/creditos"
            onClick={(e) => {
              if (!isLanding) return;
              const target = document.getElementById('creditos');
              if (target) {
                e.preventDefault();
                target.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }
            }}
            className="hover:text-[var(--text-primary)]"
          >
            Créditos
          </Link>
        </nav>

        {/* Creator & GitHub */}
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
          <a
            href="https://instagram.com/juxdeveloper"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <span>Hecho con ambición por</span>
            <InstagramIcon className="h-3.5 w-3.5 text-[var(--accent-gold)]" />
            <span className="font-medium text-[var(--text-primary)]">@juxdeveloper</span>
          </a>

          <a
            href="https://github.com/juxdeveloper/cuadria"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 font-medium text-[var(--text-primary)] hover:border-[var(--accent-gold)]"
          >
            <GithubIcon className="h-3.5 w-3.5 text-[var(--accent-gold)]" />
            <span>Starme</span>
          </a>
        </div>

        {/* Copyright */}
        <p className="text-center text-[var(--text-muted)]">
          © 2026 Cuadria · Todos los derechos reservados
        </p>
      </div>
    </footer>
  );
};
