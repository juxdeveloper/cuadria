import React, { useId } from 'react';
import { cn } from '../../lib/utils';

export interface DynamicStarProps {
  /** Score on a 0–10 scale. Higher is always better. */
  score: number | null | undefined;
  /** Size preset or custom pixel dimension. */
  size?: 'sm' | 'md' | 'lg' | 'xl' | number;
  /** Show numeric score inside the star. Defaults to true. */
  showScore?: boolean;
  /** Optional subtitle below the star. */
  label?: string;
  className?: string;
}

const PRESET_SIZES: Record<'sm' | 'md' | 'lg' | 'xl', { px: number; text: string }> = {
  sm: { px: 46, text: 'text-[11px]' },
  md: { px: 62, text: 'text-[14.5px]' },
  lg: { px: 80, text: 'text-[18px]' },
  xl: { px: 98, text: 'text-[22px]' },
};

// Balanced, symmetrical 5-point editorial star on a crisp 100x100 viewBox
const STAR_PATH =
  'M50 7.5 C52 7.5 53.6 8.6 54.4 10.4 L64.3 31.8 C64.9 33.1 66.1 34 67.5 34.2 L90.6 37.3 C94.6 37.8 96.2 42.8 93.2 45.6 L76.3 61.6 C75.3 62.6 74.8 64.1 75.1 65.5 L79.3 88.7 C80 92.7 75.8 95.8 72.2 93.8 L52 82.6 C50.7 81.9 49.3 81.9 48 82.6 L27.8 93.8 C24.2 95.8 20 92.7 20.7 88.7 L24.9 65.5 C25.2 64.1 24.7 62.6 23.7 61.6 L6.8 45.6 C3.8 42.8 5.4 37.8 9.4 37.3 L32.5 34.2 C33.9 34 35.1 33.1 35.7 31.8 L45.6 10.4 C46.4 8.6 48 7.5 50 7.5 Z';

export const DynamicStar: React.FC<DynamicStarProps> = ({
  score,
  size = 'md',
  showScore = true,
  label,
  className,
}) => {
  const uid = useId().replace(/:/g, '');
  const clipId = `star-clip-${uid}`;
  const gradId = `star-grad-${uid}`;
  const numeric =
    typeof score === 'number' && Number.isFinite(score)
      ? Math.max(0, Math.min(10, score))
      : null;
  const fillPercent = numeric !== null ? (numeric / 10) * 100 : 0;

  const px = typeof size === 'number' ? size : PRESET_SIZES[size].px;
  const textClass =
    typeof size === 'number'
      ? px >= 76
        ? 'text-lg'
        : px >= 54
          ? 'text-sm'
          : 'text-[11px]'
      : PRESET_SIZES[size].text;

  // Vertical fill from bottom (y=95) up to top (y=7) feels natural and keeps numerals legible
  const starTop = 7;
  const starBottom = 95;
  const starHeight = starBottom - starTop;
  const fillHeight = (fillPercent / 100) * starHeight;
  const clipY = starBottom - fillHeight;

  const ariaLabel =
    numeric !== null
      ? `Puntuación ${numeric.toFixed(2)} de 10`
      : 'Sin datos de puntuación';

  const hasHighFill = numeric !== null && fillPercent >= 50;

  return (
    <div
      className={cn('inline-flex flex-col items-center gap-1 select-none', className)}
      aria-label={ariaLabel}
    >
      <div
        className="relative inline-flex items-center justify-center"
        style={{ width: px, height: px }}
      >
        <svg
          viewBox="0 0 100 100"
          width={px}
          height={px}
          className="block overflow-visible"
          shapeRendering="geometricPrecision"
        >
          <defs>
            <clipPath id={clipId}>
              <rect x="0" y={clipY} width="100" height={fillHeight + 5} />
            </clipPath>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#F3D48A" />
              <stop offset="50%" stopColor="#D9A85B" />
              <stop offset="100%" stopColor="#AD7B32" />
            </linearGradient>
          </defs>

          {/* Subtle recessed base */}
          <path
            d={STAR_PATH}
            fill="var(--bg-elevated)"
            stroke="var(--border-hairline)"
            strokeWidth="2.8"
            strokeLinejoin="round"
          />

          {/* Proportional gold fill */}
          {numeric !== null && fillPercent > 0 && (
            <path
              d={STAR_PATH}
              fill={`url(#${gradId})`}
              clipPath={`url(#${clipId})`}
            />
          )}

          {/* Refined outer rim */}
          <path
            d={STAR_PATH}
            fill="none"
            stroke={numeric !== null ? 'rgba(243, 212, 138, 0.72)' : 'var(--border-hairline)'}
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
        </svg>

        {showScore && (
          <span
            className={cn(
              'pointer-events-none absolute inset-0 flex items-center justify-center pt-[7%] font-sans font-extrabold tabular-nums tracking-[-0.04em] leading-none',
              textClass,
              hasHighFill ? 'text-[#161411]' : 'text-[#FAF7F2]'
            )}
            style={
              hasHighFill
                ? { textShadow: '0 1px 0 rgba(255,245,220,0.45)' }
                : { textShadow: '0 1px 4px rgba(0,0,0,0.85), 0 0 2px rgba(0,0,0,0.9)' }
            }
          >
            {numeric !== null ? numeric.toFixed(2) : '—'}
          </span>
        )}
      </div>
      {label && (
        <span className="font-mono text-[10px] font-medium tracking-wide uppercase text-[var(--text-muted)]">
          {label}
        </span>
      )}
    </div>
  );
};
