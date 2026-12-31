import React from 'react';
import { Heart, X } from 'lucide-react';
import { CuadriaLogo } from '../ui/CuadriaLogo';

export interface FirstOpenModalProps {
  open: boolean;
  onDismiss: () => void;
}

export const FirstOpenModal: React.FC<FirstOpenModalProps> = ({ open, onDismiss }) => {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="first-open-title"
    >
      <div className="relative w-full max-w-md rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 sm:p-7">
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Cerrar bienvenida"
          className="absolute top-4 right-4 inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
        >
          <X className="h-4 w-4" strokeWidth={1.5} />
        </button>

        <div className="mb-5 flex items-center gap-3">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] font-display text-lg font-semibold text-[var(--accent-gold)]">
            AJ
          </div>
          <div>
            <p className="text-xs font-medium uppercase tracking-[0.06em] text-[var(--accent-gold)]">
              De estudiante para estudiante
            </p>
            <p className="text-sm font-medium text-[var(--text-primary)]">Angel Joseph</p>
          </div>
        </div>

        <h2
          id="first-open-title"
          className="font-display text-2xl font-semibold text-[var(--text-primary)]"
        >
          Bienvenido a Cuadria
        </h2>

        <p className="mt-3 text-sm leading-relaxed text-[var(--text-secondary)]">
          Cuadria es un proyecto independiente, gratuito y libre de anuncios creado para ayudarte a
          armar tu mejor horario en la UNAM con datos claros y sin estrés en inscripciones.
        </p>

        <p className="mt-2.5 text-sm leading-relaxed text-[var(--text-secondary)]">
          Si te ahorra tiempo o te ayuda a evitar un mal semestre, puedes invitarme un café para
          mantener los servidores y el análisis actualizados.
        </p>

        <div className="mt-6 flex flex-col gap-2.5 sm:flex-row-reverse">
          <button
            type="button"
            onClick={onDismiss}
            className="inline-flex h-10 flex-1 items-center justify-center rounded-lg bg-[var(--accent-ivory)] px-4 text-sm font-semibold text-[var(--text-on-ivory)] hover:opacity-90"
          >
            Empezar en Cuadria
          </button>
          <a
            href="https://ko-fi.com/juxdeveloper"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 text-sm font-medium text-[var(--text-primary)] hover:border-[var(--accent-gold)] hover:text-[var(--accent-gold)]"
          >
            <Heart className="h-4 w-4 text-[var(--accent-gold)]" strokeWidth={1.5} />
            <span>Apoyar en Ko-fi</span>
          </a>
        </div>

        <div className="mt-5 flex items-center justify-center border-t border-[var(--border-hairline)] pt-4 opacity-70">
          <CuadriaLogo size="sm" />
        </div>
      </div>
    </div>
  );
};
