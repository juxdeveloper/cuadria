import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { ExternalLink, Lock, X } from 'lucide-react';
import { INVITE_INSTAGRAM_HANDLE, INVITE_INSTAGRAM_URL } from '@/lib/whitelist';

export interface InviteOnlyModalProps {
  open: boolean;
  onClose: () => void;
  userEmail?: string | null;
  subjectName?: string | null;
}

export const InviteOnlyModal: React.FC<InviteOnlyModalProps> = ({
  open,
  onClose,
  userEmail,
  subjectName,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-labelledby="invite-modal-title"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={onClose}
          className="fixed inset-0 z-[120] flex items-end justify-center bg-black/75 p-3 pb-5 sm:items-center sm:p-4"
        >
          <motion.div
            initial={{ opacity: 0, y: 20, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.98 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="relative w-full max-w-[400px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-5 pt-6 pb-5 shadow-2xl shadow-black/70 sm:px-6 sm:pt-7 sm:pb-6"
          >
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar"
              className="absolute top-3 right-3 inline-flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" strokeWidth={1.6} />
            </button>

            <div className="flex flex-col items-center text-center">
              <div className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--accent-gold)]/40 bg-[var(--accent-gold-muted)] text-[var(--accent-gold)]">
                <Lock className="h-5 w-5" strokeWidth={1.7} />
              </div>

              <h2
                id="invite-modal-title"
                className="mt-3.5 font-display text-xl font-semibold text-[var(--text-primary)] sm:text-2xl"
              >
                Acceso bajo invitación
              </h2>

              <p className="mt-2 text-[13px] leading-relaxed text-[var(--text-secondary)] sm:text-sm">
                Las materias y profesores de{' '}
                <span className="font-medium text-[var(--text-primary)]">
                  4° semestre de Ingeniería en Computación (Plan 2023, FI)
                </span>{' '}
                están protegidos por whitelist con tu correo de Google.
              </p>

              {subjectName && (
                <div className="mt-3 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-muted)]">
                  Materia protegida:{' '}
                  <span className="font-medium text-[var(--text-primary)]">{subjectName}</span>
                </div>
              )}

              <p className="mt-3 max-w-full truncate text-[11px] text-[var(--text-muted)] sm:text-xs">
                Cuenta actual:{' '}
                <span className="font-mono text-[var(--text-secondary)]">
                  {userEmail || 'Sin sesión de Google'}
                </span>
              </p>

              <a
                href={INVITE_INSTAGRAM_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-4 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent-ivory)] px-4 text-sm font-semibold text-[var(--text-on-ivory)] transition-opacity hover:opacity-90 active:opacity-80"
              >
                <svg
                  viewBox="0 0 24 24"
                  className="h-4 w-4 shrink-0"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="2" y="2" width="20" height="20" rx="5" ry="5" />
                  <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
                  <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
                </svg>
                <span>Pedir acceso en {INVITE_INSTAGRAM_HANDLE}</span>
                <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-70" strokeWidth={1.8} />
              </a>

              <button
                type="button"
                onClick={onClose}
                className="mt-2 inline-flex h-10 w-full items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-transparent text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
              >
                Cerrar
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
};
