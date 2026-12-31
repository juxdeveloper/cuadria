import React from 'react';
import { Code2, Database, GraduationCap, Heart, Star } from 'lucide-react';
import { cn } from '../../lib/utils';

const InstagramIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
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

const GitHubIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <path d="M12 2C6.48 2 2 6.58 2 12.26c0 4.5 2.87 8.32 6.84 9.67.5.1.68-.22.68-.49 0-.24-.01-.88-.01-1.72-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.5-1.11-1.5-.91-.64.07-.62.07-.62 1 .07 1.53 1.06 1.53 1.06.9 1.57 2.36 1.12 2.94.85.09-.67.35-1.12.63-1.38-2.22-.26-4.56-1.14-4.56-5.07 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.28 2.75 1.05A9.38 9.38 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.94-2.34 4.81-4.57 5.06.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.6.69.49A10.26 10.26 0 0 0 22 12.26C22 6.58 17.52 2 12 2z" />
  </svg>
);

const LinkedInIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <path d="M19 3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14m-.5 15.5v-5.3a3.26 3.26 0 0 0-3.26-3.26c-.85 0-1.84.52-2.28 1.3v-1.11h-2.79v8.37h2.79v-4.93c0-.77.62-1.4 1.39-1.4a1.4 1.4 0 0 1 1.4 1.4v4.93h2.75M6.88 8.56a1.68 1.68 0 0 0 1.68-1.68c0-.93-.75-1.69-1.68-1.69a1.69 1.69 0 0 0-1.69 1.69c0 .93.76 1.68 1.69 1.68m1.39 9.94v-8.37H5.5v8.37h2.77z" />
  </svg>
);

const SOCIAL_BTN_CLASS =
  'inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent-gold)] hover:bg-[var(--bg-elevated)]';

export interface CreditsSectionProps {
  /** Heading tag level: 'h1' for standalone CreditsPage, 'h2' when embedded in LandingPage. */
  headingLevel?: 'h1' | 'h2';
  className?: string;
}

export const CreditsSection: React.FC<CreditsSectionProps> = ({
  headingLevel = 'h1',
  className,
}) => {
  const HeadingTag = headingLevel;

  return (
    <div
      className={cn(
        'mx-auto flex w-full max-w-2xl flex-col items-center px-5 text-center',
        className
      )}
    >
      {/* 1. Display heading */}
      <HeadingTag className="font-display text-3xl font-semibold text-[var(--text-primary)] sm:text-5xl">
        De estudiante para estudiante
      </HeadingTag>

      {/* 2. Creator photo editorial frame */}
      <div className="mt-8 flex h-40 w-40 items-center justify-center rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2 sm:h-44 sm:w-44">
        <div className="flex h-full w-full items-center justify-center rounded-xl border border-[var(--accent-gold)]/40 bg-[var(--bg-elevated)] font-display text-5xl font-semibold text-[var(--accent-gold)]">
          AJ
        </div>
      </div>

      {/* 3. Large creator name */}
      <h3 className="mt-6 font-display text-3xl font-semibold text-[var(--text-primary)] sm:text-4xl">
        Angel Joseph
      </h3>

      {/* 4. Prominent clickable Instagram handle */}
      <a
        href="https://instagram.com/juxdeveloper"
        target="_blank"
        rel="noopener noreferrer"
        className="mt-2 inline-flex items-center gap-2 text-lg font-medium text-[var(--accent-gold)] hover:underline sm:text-xl"
      >
        <InstagramIcon className="h-5 w-5" />
        <span>@juxdeveloper</span>
      </a>

      {/* 5. Ko-fi Donate CTA */}
      <a
        href="https://ko-fi.com/juxdeveloper"
        target="_blank"
        rel="noopener noreferrer"
        className="mt-7 inline-flex h-10 items-center gap-2 rounded-lg bg-[var(--accent-ivory)] px-5 text-sm font-semibold text-[var(--text-on-ivory)] hover:opacity-90"
      >
        <Heart className="h-4 w-4" strokeWidth={1.5} />
        <span>Apoyar en Ko-fi</span>
      </a>

      {/* 6. Compact & consistent social row: GitHub, Starme, LinkedIn */}
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        <a
          href="https://github.com/juxdeveloper"
          target="_blank"
          rel="noopener noreferrer"
          className={SOCIAL_BTN_CLASS}
        >
          <GitHubIcon className="h-3.5 w-3.5 shrink-0" />
          <span>GitHub</span>
        </a>
        <a
          href="https://github.com/juxdeveloper/cuadria"
          target="_blank"
          rel="noopener noreferrer"
          className={SOCIAL_BTN_CLASS}
        >
          <Star className="h-3.5 w-3.5 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.75} />
          <span>Starme</span>
        </a>
        <a
          href="https://linkedin.com/in/angel-joseph-juxdeveloper"
          target="_blank"
          rel="noopener noreferrer"
          className={SOCIAL_BTN_CLASS}
        >
          <LinkedInIcon className="h-3.5 w-3.5 shrink-0" />
          <span>LinkedIn</span>
        </a>
      </div>

      {/* 7. Compact legal & licensing highlights */}
      <section className="mt-12 w-full">
        <div className="grid grid-cols-1 gap-2.5 text-left sm:grid-cols-3">
          <div className="flex flex-col gap-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3.5">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <Code2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.75} />
              <span>Software libre</span>
            </div>
            <p className="text-[11px] leading-snug text-[var(--text-secondary)]">
              Interfaz construida con herramientas de código abierto.
            </p>
          </div>

          <div className="flex flex-col gap-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3.5">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <Database className="h-3.5 w-3.5 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.75} />
              <span>Datos e IA propios</span>
            </div>
            <p className="text-[11px] leading-snug text-[var(--text-secondary)]">
              Compilación y análisis IA exclusivos de sus autores.
            </p>
          </div>

          <div className="flex flex-col gap-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3.5">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <GraduationCap className="h-3.5 w-3.5 shrink-0 text-[var(--accent-gold)]" strokeWidth={1.75} />
              <span>Sin afiliación UNAM</span>
            </div>
            <p className="text-[11px] leading-snug text-[var(--text-secondary)]">
              Proyecto estudiantil independiente, no oficial.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
};
