import React from 'react';
import { cn } from '../../lib/utils';

export interface CuadriaLogoProps {
  /** Show the "Cuadria" wordmark alongside the SVG mark. Defaults to true. */
  showWordmark?: boolean;
  /** Size preset for the logo mark and wordmark. */
  size?: 'sm' | 'md' | 'lg' | 'xl';
  /** Optional className for the outer wrapper. */
  className?: string;
}

const SIZE_MAP = {
  sm: { icon: 'h-[0.68em] w-auto', text: 'text-lg leading-none', gap: 'gap-2', root: 'text-lg' },
  md: { icon: 'h-[0.68em] w-auto', text: 'text-[1.35rem] leading-none', gap: 'gap-2', root: 'text-[1.35rem]' },
  lg: { icon: 'h-[0.68em] w-auto', text: 'text-3xl sm:text-4xl leading-none', gap: 'gap-2.5', root: 'text-3xl sm:text-4xl' },
  xl: {
    icon: 'h-[0.68em] w-auto',
    text: 'text-[clamp(2.5rem,5vw,4rem)] leading-none',
    gap: 'gap-[0.22em]',
    root: 'text-[clamp(2.5rem,5vw,4rem)]',
  },
} as const;

export const CuadriaLogo: React.FC<CuadriaLogoProps> = ({
  showWordmark = true,
  size = 'md',
  className,
}) => {
  const s = SIZE_MAP[size];

  return (
    <span className={cn('inline-flex items-baseline select-none leading-none', s.root, s.gap, className)}>
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="8 9 32 30"
        fill="none"
        aria-hidden="true"
        style={{ height: '1cap' }}
        className={cn('shrink-0', s.icon)}
      >
        <rect x="8" y="9" width="32" height="7" rx="3.5" fill="#F5F0E6" />
        <rect x="8" y="20.5" width="19" height="7" rx="3.5" fill="#F5F0E6" />
        <circle cx="35.5" cy="24" r="4" fill="#D4A359" />
        <rect x="8" y="32" width="32" height="7" rx="3.5" fill="#F5F0E6" />
      </svg>
      {showWordmark && (
        <span
          data-cuadria-wordmark
          className={cn(
            'font-display font-semibold tracking-[-0.02em] text-[var(--text-primary)]',
            s.text
          )}
        >
          Cuadria
        </span>
      )}
    </span>
  );
};
