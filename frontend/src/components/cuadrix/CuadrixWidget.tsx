import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, LayoutGroup, motion } from 'motion/react';
import {
  Check,
  History,
  Pencil,
  Plus,
  Send,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  X,
} from 'lucide-react';
import type { CuadrixChatSession, CuadrixContextLog, CuadrixMessage } from '../../types/schema';
import { cn, formatTimeUntilResetCDMX } from '../../lib/utils';
import { trackEvent } from '../../lib/analytics';

export interface CuadrixContextPayload {
  view:
    | 'schedule'
    | 'catalog'
    | 'professor'
    | 'compare_schedules'
    | 'compare_professors'
    | 'general';
  label: string;
  route?: string;
  schoolSlug?: string;
  offeringIds?: string[];
  subjectCode?: string;
  screenSnapshot?: Record<string, unknown>;
  instructorId?: string;
  ids?: string[];
}

export interface CuadrixWidgetProps {
  /** Current screen context sent to Cuadrix RAG. */
  context?: CuadrixContextPayload;
  /** Optional extra offset class override if needed. */
  smartOffset?: boolean;
  /** Optional bearer token provider for authenticated Oracle tunnel calls. */
  getAuthToken?: () => Promise<string | null>;
  /** Optional silent Google session refresher invoked transparently on HTTP 401. */
  onSilentReauth?: () => Promise<string | null>;
  /** Optional reconnect callback (navigates to /login preserving local state). */
  onReconnectLogin?: () => void;
  /** Optional controlled multi-chat sessions (falls back to localStorage when omitted). */
  chats?: CuadrixChatSession[];
  activeChatId?: string | null;
  onCreateChat?: (initialTitle?: string) => string;
  onSelectChat?: (id: string) => void;
  onRenameChat?: (id: string, title: string) => void;
  onDeleteChat?: (id: string) => void;
  onAppendMessage?: (chatId: string, msg: CuadrixMessage) => void;
  onUpdateMessage?: (
    chatId: string,
    msgId: string,
    patch: Partial<CuadrixMessage>
  ) => void;
  onUpdateContextLog?: (chatId: string, log: CuadrixContextLog | undefined) => void;
  /** Optional user avatar details for user message turns. */
  userPhoto?: string | null;
  userName?: string | null;
  /** Optional controlled open state (e.g. triggered from mobile navbar). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

const DAILY_LIMIT = 20;
const STORAGE_KEY = 'cuadria_cuadrix_chats';

const SKILL_SHORT_LABELS: Record<string, string> = {
  landing_guide: 'Inicio',
  faculty_select: 'Facultad',
  academic_preload: 'Académico',
  subject_picker: 'Materias',
  generator_options: 'Ajustes',
  schedule_results: 'Horario',
  schedule_compare: 'Comp. hor',
  catalog_browse: 'Catálogo',
  professor_compare: 'Comp. pro',
  professor_profile: 'Perfil',
  collections_history: 'Colecc.',
  app_help_general: 'Ayuda',
  out_of_scope: 'Guard',
};
const WIN_RECT_KEY = 'cuadria_cuadrix_win_rect';
const DEFAULT_WIN_W = 420;
const DEFAULT_WIN_H = 580;
const MIN_WIN_W = 320;
const MIN_WIN_H = 360;

interface WinRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function clampWinRect(rect: WinRect): WinRect {
  if (typeof window === 'undefined') return rect;
  const maxW = Math.max(MIN_WIN_W, Math.min(960, window.innerWidth - 16));
  const maxH = Math.max(MIN_WIN_H, Math.min(920, window.innerHeight - 16));
  const w = Math.max(MIN_WIN_W, Math.min(maxW, Math.round(rect.w)));
  const h = Math.max(MIN_WIN_H, Math.min(maxH, Math.round(rect.h)));
  const x = Math.max(8, Math.min(Math.max(8, window.innerWidth - w - 8), Math.round(rect.x)));
  const y = Math.max(8, Math.min(Math.max(8, window.innerHeight - h - 8), Math.round(rect.y)));
  return { x, y, w, h };
}

function getDefaultWinRect(): WinRect {
  if (typeof window === 'undefined') {
    return { x: 800, y: 120, w: DEFAULT_WIN_W, h: DEFAULT_WIN_H };
  }
  const w = Math.min(DEFAULT_WIN_W, window.innerWidth - 24);
  const h = Math.min(DEFAULT_WIN_H, window.innerHeight - 76);
  return clampWinRect({
    x: window.innerWidth - w - 12,
    y: window.innerHeight - h - 56,
    w,
    h,
  });
}

function readStoredWinRect(): WinRect {
  if (typeof window === 'undefined') return getDefaultWinRect();
  try {
    const raw = localStorage.getItem(WIN_RECT_KEY);
    if (!raw) return getDefaultWinRect();
    const p = JSON.parse(raw) as Partial<WinRect>;
    if (
      typeof p.x === 'number' &&
      typeof p.y === 'number' &&
      typeof p.w === 'number' &&
      typeof p.h === 'number'
    ) {
      return clampWinRect({ x: p.x, y: p.y, w: p.w, h: p.h });
    }
  } catch {
    // ignore
  }
  return getDefaultWinRect();
}

const CONTEXT_SUGGESTIONS: Record<CuadrixContextPayload['view'], string[]> = {
  schedule: [
    '¿Qué opción me conviene si quiero evitar huecos?',
    '¿Cómo priorizo materias para el mejor horario?',
    'Compara mis opciones por calidad docente',
  ],
  catalog: [
    '¿Qué criterios usa la puntuación global?',
    '¿Cómo interpreto la accesibilidad y dificultad?',
    'Recomiéndame profesores con evaluación clara',
  ],
  professor: [
    'Resume los pros y contras de este profesor',
    '¿Cómo suele evaluar y qué tan estricta es la asistencia?',
    '¿Qué opinan sobre la claridad de sus clases?',
  ],
  compare_schedules: [
    '¿Cuál de estos horarios tiene menos huecos?',
    '¿Qué opción tiene el mejor promedio de profesores?',
    '¿Alguno tiene riesgo de quedarse sin cupo?',
  ],
  compare_professors: [
    'Compara estos profesores en claridad y trato',
    '¿Cuál tiene evaluación más justa?',
    '¿Quién deja menos carga de tareas y proyectos?',
  ],
  general: [
    '¿Cómo me recomiendas armar mi horario este semestre?',
    'Explícame cómo funciona el ranking de profesores',
    '¿Qué significa la cédula profesional SEP en los perfiles?',
  ],
};

function readStoredChats(): CuadrixChatSession[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as CuadrixChatSession[]) : [];
  } catch {
    return [];
  }
}

function writeStoredChats(chats: CuadrixChatSession[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(chats));
  } catch {
    // Ignore quota errors
  }
}

function makeChatId(): string {
  return `chat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function makeMsgId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

function makeTitleFromText(text: string): string {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (clean.length <= 34) return clean || 'Nueva consulta';
  return `${clean.slice(0, 34).trimEnd()}…`;
}

/**
 * Only the main hero/header CuadrixCube passes animated={true} while the chat is open.
 * The floating trigger button and history turn avatars remain completely static.
 */
const CuadrixCube: React.FC<{
  size?: number;
  lookX?: number;
  lookY?: number;
  animated?: boolean;
  blinkOnMount?: boolean;
  className?: string;
}> = ({ size = 44, lookX = 0, lookY = 0, animated = false, blinkOnMount = false, className }) => {
  const [blinking, setBlinking] = useState(false);
  const [idleLook, setIdleLook] = useState({ x: 0, y: 0 });

  useEffect(() => {
    if (!animated) {
      setBlinking(false);
      setIdleLook({ x: 0, y: 0 });
      return;
    }
    let introBlinkStart: ReturnType<typeof setTimeout> | undefined;
    let introBlinkEnd: ReturnType<typeof setTimeout> | undefined;
    let timeoutId: ReturnType<typeof setTimeout>;
    let blinkEndId: ReturnType<typeof setTimeout>;
    let lookTimeoutId: ReturnType<typeof setTimeout>;

    if (blinkOnMount) {
      introBlinkStart = setTimeout(() => {
        setBlinking(true);
        introBlinkEnd = setTimeout(() => setBlinking(false), 150);
      }, 180);
    }

    const scheduleBlink = () => {
      const delay = 3200 + Math.random() * 2800;
      timeoutId = setTimeout(() => {
        setBlinking(true);
        blinkEndId = setTimeout(() => {
          setBlinking(false);
          scheduleBlink();
        }, 140);
      }, delay);
    };

    // Organic lively idle glancing (runs on floating PC button AND inside chat on mobile & PC).
    const scheduleLook = () => {
      const delay = 1400 + Math.random() * 1800;
      lookTimeoutId = setTimeout(() => {
        if (Math.random() < 0.25) {
          setIdleLook({ x: 0, y: 0 });
        } else {
          const rx = Number(((Math.random() - 0.5) * 4.8).toFixed(2));
          const ry = Number(((Math.random() - 0.5) * 3.2).toFixed(2));
          setIdleLook({ x: rx, y: ry });
        }
        scheduleLook();
      }, delay);
    };

    scheduleBlink();
    scheduleLook();
    return () => {
      if (introBlinkStart) clearTimeout(introBlinkStart);
      if (introBlinkEnd) clearTimeout(introBlinkEnd);
      clearTimeout(timeoutId);
      clearTimeout(blinkEndId);
      clearTimeout(lookTimeoutId);
    };
  }, [animated, blinkOnMount]);

  const activeLookX = lookX !== 0 || lookY !== 0 ? lookX : idleLook.x;
  const activeLookY = lookX !== 0 || lookY !== 0 ? lookY : idleLook.y;
  const eyeOffsetX = animated ? Math.max(-2.4, Math.min(2.4, activeLookX)) : 0;
  const eyeOffsetY = animated ? Math.max(-1.6, Math.min(1.6, activeLookY)) : 0;
  const rotY = animated ? Math.max(-10, Math.min(10, activeLookX * 3.8)) : 0;
  const rotX = animated ? Math.max(-8, Math.min(8, -activeLookY * 3.2)) : 0;

  return (
    <span
      className={cn(
        'inline-flex items-center justify-center',
        animated && 'cuadrix-float',
        className
      )}
      style={{
        width: size,
        height: size,
        perspective: '240px',
      }}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 48 48"
        width={size}
        height={size}
        fill="none"
        style={{
          transform: `rotateX(${rotX}deg) rotateY(${rotY}deg)`,
          transition: 'transform 160ms ease-out',
        }}
      >
        {/* Top isometric translucent orange face */}
        <polygon
          points="24,5 41,14 24,23 7,14"
          fill="rgba(255, 169, 77, 0.36)"
          stroke="var(--cuadrix-orange-edge)"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
        {/* Left face */}
        <polygon
          points="7,14 24,23 24,42 7,33"
          fill="rgba(255, 169, 77, 0.24)"
          stroke="var(--cuadrix-orange-edge)"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
        {/* Right face */}
        <polygon
          points="41,14 24,23 24,42 41,33"
          fill="rgba(255, 169, 77, 0.34)"
          stroke="var(--cuadrix-orange-edge)"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
        {/* Front core soft face for expressive eyes */}
        <rect
          x="13"
          y="16.5"
          width="22"
          height="19"
          rx="4"
          fill="rgba(255, 178, 92, 0.72)"
          stroke="var(--cuadrix-orange-edge)"
          strokeWidth="1"
        />
        {/* Solid dark eyes (NO white sclera) */}
        <g transform={`translate(${eyeOffsetX}, ${eyeOffsetY})`}>
          {animated && blinking ? (
            <>
              <rect x="18" y="25.2" width="4" height="1.4" rx="0.7" fill="var(--cuadrix-eye)" />
              <rect x="26" y="25.2" width="4" height="1.4" rx="0.7" fill="var(--cuadrix-eye)" />
            </>
          ) : (
            <>
              <rect x="18.2" y="22.8" width="3.6" height="5.6" rx="1.8" fill="var(--cuadrix-eye)" />
              <rect x="26.2" y="22.8" width="3.6" height="5.6" rx="1.8" fill="var(--cuadrix-eye)" />
            </>
          )}
        </g>
      </svg>
    </span>
  );
};

/**
 * Lightweight, XSS-safe seamless Markdown renderer for Cuadrix replies.
 * Renders tables (with horizontal scroll on mobile), headings, blockquotes,
 * horizontal rules, fenced code blocks, bullet/numbered lists, **bold**,
 * *italic*, ~~strikethrough~~, `code`, and safe [links](url).
 */
function renderInlineMarkdown(line: string, keyPrefix: string): React.ReactNode[] {
  const segments = line.split(/<br\s*\/?>/i);
  if (segments.length > 1) {
    const out: React.ReactNode[] = [];
    segments.forEach((seg, si) => {
      if (si > 0) out.push(<br key={`${keyPrefix}-br-${si}`} />);
      out.push(...renderInlineMarkdown(seg, `${keyPrefix}-s${si}`));
    });
    return out;
  }
  const parts: React.ReactNode[] = [];
  const tokenRe =
    /(\*\*\*[^*]+\*\*\*|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|`[^`]+`|\[[^\]]+\]\((?:https?:\/\/|\/)[^)\s]+\)|\*[^*\n]+\*|(?<!\w)_[^_\n]+_(?!\w))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = tokenRe.exec(line)) !== null) {
    if (match.index > lastIndex) {
      parts.push(line.slice(lastIndex, match.index));
    }
    const tok = match[0];
    if (tok.startsWith('***') && tok.endsWith('***')) {
      parts.push(
        <strong key={`${keyPrefix}-bi-${idx}`} className="font-semibold italic text-[var(--text-primary)]">
          {tok.slice(3, -3)}
        </strong>
      );
    } else if (
      (tok.startsWith('**') && tok.endsWith('**')) ||
      (tok.startsWith('__') && tok.endsWith('__'))
    ) {
      parts.push(
        <strong key={`${keyPrefix}-b-${idx}`} className="font-semibold text-[var(--text-primary)]">
          {tok.slice(2, -2)}
        </strong>
      );
    } else if (tok.startsWith('~~') && tok.endsWith('~~')) {
      parts.push(
        <del key={`${keyPrefix}-s-${idx}`} className="line-through text-[var(--text-muted)]">
          {tok.slice(2, -2)}
        </del>
      );
    } else if (tok.startsWith('`') && tok.endsWith('`')) {
      parts.push(
        <code
          key={`${keyPrefix}-c-${idx}`}
          className="rounded bg-[var(--bg-surface)] px-1 py-0.5 font-mono text-[12px] text-[var(--accent-gold)]"
        >
          {tok.slice(1, -1)}
        </code>
      );
    } else if (tok.startsWith('[')) {
      const lm = /^\[([^\]]+)\]\(((?:https?:\/\/|\/)[^)\s]+)\)$/.exec(tok);
      if (lm) {
        const isExt = lm[2].startsWith('http');
        parts.push(
          <a
            key={`${keyPrefix}-a-${idx}`}
            href={lm[2]}
            target={isExt ? '_blank' : undefined}
            rel={isExt ? 'noopener noreferrer' : undefined}
            className="underline decoration-[var(--accent-gold)] underline-offset-2 text-[var(--accent-gold)] hover:opacity-80"
          >
            {lm[1]}
          </a>
        );
      } else {
        parts.push(tok);
      }
    } else if (
      (tok.startsWith('*') && tok.endsWith('*')) ||
      (tok.startsWith('_') && tok.endsWith('_'))
    ) {
      parts.push(
        <em key={`${keyPrefix}-i-${idx}`} className="italic">
          {tok.slice(1, -1)}
        </em>
      );
    }
    lastIndex = match.index + tok.length;
    idx += 1;
  }
  if (lastIndex < line.length) {
    parts.push(line.slice(lastIndex));
  }
  return parts;
}

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((cell) => cell.trim());
}

function isTableSeparatorLine(line: string): boolean {
  const s = line.trim();
  if (!s.includes('|') && !s.includes('-')) return false;
  const cells = splitTableRow(s);
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function parseAlignments(sepLine: string): Array<'left' | 'center' | 'right'> {
  return splitTableRow(sepLine).map((cell) => {
    const l = cell.startsWith(':');
    const r = cell.endsWith(':');
    if (l && r) return 'center';
    if (r) return 'right';
    return 'left';
  });
}

const SeamlessMarkdown: React.FC<{ text: string; streaming?: boolean }> = ({ text, streaming }) => {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(
        <pre
          key={`code-${i}`}
          className="my-1.5 overflow-x-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2.5 font-mono text-[12px] leading-relaxed text-[var(--text-primary)]"
        >
          <code>{codeLines.join('\n')}</code>
        </pre>
      );
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(
        <hr key={`hr-${i}`} className="my-2 border-0 border-t border-[var(--border-hairline)]" />
      );
      i += 1;
      continue;
    }

    // Markdown table (header + separator + 0+ body rows)
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const headers = splitTableRow(trimmed);
      const aligns = parseAlignments(lines[i + 1]);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length) {
        const rowTrim = lines[i].trim();
        if (!rowTrim || !rowTrim.includes('|')) break;
        bodyRows.push(splitTableRow(rowTrim));
        i += 1;
      }
      blocks.push(
        <div
          key={`tbl-${i}`}
          className="my-2 w-full max-w-full overflow-x-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
        >
          <table className="w-full min-w-[320px] border-collapse text-left text-[12px] leading-snug">
            <thead className="bg-[var(--bg-canvas)]">
              <tr className="border-b border-[var(--border-hairline)]">
                {headers.map((h, ci) => (
                  <th
                    key={`th-${ci}`}
                    className={cn(
                      'px-2.5 py-1.5 font-semibold text-[var(--text-primary)] whitespace-nowrap',
                      aligns[ci] === 'center' && 'text-center',
                      aligns[ci] === 'right' && 'text-right'
                    )}
                  >
                    {renderInlineMarkdown(h, `th-${i}-${ci}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, ri) => (
                <tr
                  key={`tr-${ri}`}
                  className={cn(
                    ri > 0 && 'border-t border-[var(--border-hairline)]/60',
                    ri % 2 === 1 && 'bg-[var(--bg-elevated)]/40'
                  )}
                >
                  {headers.map((_, ci) => (
                    <td
                      key={`td-${ri}-${ci}`}
                      className={cn(
                        'px-2.5 py-1.5 align-top text-[var(--text-secondary)]',
                        ci === 0 && 'font-medium text-[var(--text-primary)]',
                        aligns[ci] === 'center' && 'text-center',
                        aligns[ci] === 'right' && 'text-right'
                      )}
                    >
                      {renderInlineMarkdown(row[ci] ?? '', `td-${i}-${ri}-${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Heading (# .. ####)
    const headingMatch = /^(#{1,4})\s+(.*)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      blocks.push(
        <p
          key={`h-${i}`}
          className={cn(
            'mt-1.5 mb-0.5 font-semibold text-[var(--text-primary)]',
            level <= 2 ? 'text-[14px]' : 'text-[13px]'
          )}
        >
          {renderInlineMarkdown(headingMatch[2], `h-${i}`)}
        </p>
      );
      i += 1;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push(
        <blockquote
          key={`bq-${i}`}
          className="my-1.5 border-l-2 border-[var(--accent-gold)] pl-2.5 text-[13px] text-[var(--text-secondary)]"
        >
          {renderInlineMarkdown(qLines.join(' '), `bq-${i}`)}
        </blockquote>
      );
      continue;
    }

    // Bullet / numbered list
    const bulletStart = /^[-*•]\s+(.*)$/.exec(trimmed);
    const numStart = /^\d+\.\s+(.*)$/.exec(trimmed);
    if (bulletStart || numStart) {
      const isOrdered = Boolean(numStart);
      const items: string[] = [];
      while (i < lines.length) {
        const lt = lines[i].trim();
        const m = isOrdered ? /^\d+\.\s+(.*)$/.exec(lt) : /^[-*•]\s+(.*)$/.exec(lt);
        if (!m) break;
        items.push(m[1]);
        i += 1;
      }
      const Tag = isOrdered ? 'ol' : 'ul';
      blocks.push(
        <Tag
          key={`list-${i}`}
          className={cn('my-1 space-y-1 pl-4', isOrdered ? 'list-decimal' : 'list-disc')}
        >
          {items.map((item, idx) => (
            <li key={`li-${i}-${idx}`} className="leading-snug">
              {renderInlineMarkdown(item, `li-${i}-${idx}`)}
            </li>
          ))}
        </Tag>
      );
      continue;
    }

    // Paragraph (join consecutive plain lines gracefully)
    blocks.push(
      <p key={`p-${i}`} className={blocks.length > 0 ? 'mt-1.5 leading-snug' : 'leading-snug'}>
        {renderInlineMarkdown(trimmed, `p-${i}`)}
      </p>
    );
    i += 1;
  }

  return (
    <div className="min-w-0 space-y-0.5 break-words">
      {blocks}
      {streaming && (
        <span
          className="inline-block w-[2px] h-[0.95em] align-middle ml-0.5 bg-[var(--accent-gold)] opacity-75 animate-pulse"
          aria-hidden="true"
        />
      )}
    </div>
  );
};

/**
 * Perceptible fast streaming animation: entire reply animates smoothly in 0.5s (500ms).
 */
const STREAM_DURATION_MS = 500;

const FloatingStreamText: React.FC<{
  text: string;
  animate: boolean;
  onComplete?: () => void;
}> = ({ text, animate, onComplete }) => {
  const [visibleCount, setVisibleCount] = useState(animate ? 0 : text.length);
  const completedRef = useRef(false);

  useEffect(() => {
    if (!animate) {
      setVisibleCount(text.length);
      return;
    }
    if (text.length === 0) return;

    completedRef.current = false;
    const total = text.length;
    const start = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const elapsed = now - start;
      const progress = Math.min(1, elapsed / STREAM_DURATION_MS);
      const nextCount = Math.ceil(progress * total);
      setVisibleCount((prev) => (nextCount > prev ? nextCount : prev));
      if (progress < 1) {
        rafId = requestAnimationFrame(tick);
      } else if (!completedRef.current) {
        completedRef.current = true;
        onComplete?.();
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [animate, text, onComplete]);

  const isStreaming = animate && visibleCount < text.length;
  const shown = isStreaming ? text.slice(0, visibleCount) : text;
  return <SeamlessMarkdown text={shown} streaming={isStreaming} />;
};

export const CuadrixWidget: React.FC<CuadrixWidgetProps> = ({
  context = { view: 'general', label: 'General' },
  smartOffset = false,
  getAuthToken,
  onSilentReauth,
  onReconnectLogin,
  chats: controlledChats,
  activeChatId: controlledActiveChatId,
  onCreateChat,
  onSelectChat,
  onRenameChat,
  onDeleteChat,
  onAppendMessage,
  onUpdateMessage,
  onUpdateContextLog,
  userPhoto,
  userName,
  open: controlledOpen,
  onOpenChange,
}) => {
  const isControlled = controlledChats !== undefined;

  const [internalChats, setInternalChats] = useState<CuadrixChatSession[]>(() =>
    isControlled ? [] : readStoredChats()
  );
  const [internalActiveId, setInternalActiveId] = useState<string | null>(null);

  const chats = isControlled ? controlledChats : internalChats;
  const activeChatId = isControlled ? (controlledActiveChatId ?? null) : internalActiveId;

  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen !== undefined ? controlledOpen : internalOpen;
  const setOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const resolved = typeof next === 'function' ? next(open) : next;
      if (controlledOpen === undefined) {
        setInternalOpen(resolved);
      }
      onOpenChange?.(resolved);
    },
    [controlledOpen, onOpenChange, open]
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [usedQuota, setUsedQuota] = useState(0);
  const [isUnlimitedQuota, setIsUnlimitedQuota] = useState(false);
  const [look, setLook] = useState({ x: 0, y: 0 });
  const [resetLabel, setResetLabel] = useState(() => formatTimeUntilResetCDMX().label);
  const [animatedMessageIds, setAnimatedMessageIds] = useState<Set<string>>(() => new Set());
  const [lastCtxBadge, setLastCtxBadge] = useState<{
    skill: string;
    mode: 'full' | 'compact' | 'none';
    recalled?: boolean;
  } | null>(null);

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const initializedOpenRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  // Follow the mouse cursor smoothly on desktop while Cuadrix is open;
  // automatically falls back to random idle glancing after 2.5s of inactivity.
  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    if (window.matchMedia && !window.matchMedia('(pointer: fine)').matches) return;
    let rafId = 0;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
      if (document.activeElement === inputRef.current) return;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const panel = panelRef.current;
        const rect = panel?.getBoundingClientRect();
        const originX = rect ? rect.left + 64 : window.innerWidth - 200;
        const originY = rect ? rect.top + 48 : window.innerHeight - 300;
        const dx = (e.clientX - originX) / 140;
        const dy = (e.clientY - originY) / 140;
        setLook({
          x: Math.max(-2.4, Math.min(2.4, Number((dx * 2.2).toFixed(2)))),
          y: Math.max(-1.6, Math.min(1.6, Number((dy * 1.5).toFixed(2)))),
        });
      });
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (document.activeElement !== inputRef.current) {
          setLook({ x: 0, y: 0 });
        }
      }, 2500);
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      if (rafId) cancelAnimationFrame(rafId);
      if (idleTimer) clearTimeout(idleTimer);
    };
  }, [open]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  // Persist internal chats when uncontrolled
  useEffect(() => {
    if (!isControlled) {
      writeStoredChats(internalChats);
    }
  }, [internalChats, isControlled]);

  // Refresh CDMX reset countdown every minute while open
  useEffect(() => {
    if (!open) return;
    setResetLabel(formatTimeUntilResetCDMX().label);
    const id = setInterval(() => {
      setResetLabel(formatTimeUntilResetCDMX().label);
    }, 60_000);
    return () => clearInterval(id);
  }, [open]);

  // Action wrappers supporting both controlled & uncontrolled modes
  const createChat = useCallback(
    (initialTitle = 'Nueva consulta'): string => {
      if (onCreateChat) return onCreateChat(initialTitle);
      const id = makeChatId();
      const now = Date.now();
      const session: CuadrixChatSession = {
        id,
        title: initialTitle,
        messages: [],
        createdAt: now,
        updatedAt: now,
      };
      setInternalChats((prev) => [session, ...prev]);
      setInternalActiveId(id);
      return id;
    },
    [onCreateChat]
  );

  const selectChat = useCallback(
    (id: string) => {
      if (onSelectChat) {
        onSelectChat(id);
      } else {
        setInternalActiveId(id);
      }
      setDrawerOpen(false);
    },
    [onSelectChat]
  );

  const renameChat = useCallback(
    (id: string, title: string) => {
      const clean = title.trim();
      if (!clean) return;
      if (onRenameChat) {
        onRenameChat(id, clean);
      } else {
        setInternalChats((prev) =>
          prev.map((c) => (c.id === id ? { ...c, title: clean, updatedAt: Date.now() } : c))
        );
      }
    },
    [onRenameChat]
  );

  const deleteChat = useCallback(
    (id: string) => {
      if (onDeleteChat) {
        onDeleteChat(id);
        return;
      }
      setInternalChats((prev) => {
        const next = prev.filter((c) => c.id !== id);
        if (internalActiveId === id) {
          const mostRecentWithMsgs = [...next]
            .filter((c) => c.messages.length > 0)
            .sort((a, b) => b.updatedAt - a.updatedAt)[0];
          setInternalActiveId(mostRecentWithMsgs?.id ?? next[0]?.id ?? null);
        }
        return next;
      });
    },
    [onDeleteChat, internalActiveId]
  );

  const appendMessage = useCallback(
    (chatId: string, msg: CuadrixMessage) => {
      if (onAppendMessage) {
        onAppendMessage(chatId, msg);
        return;
      }
      setInternalChats((prev) =>
        prev.map((c) => {
          if (c.id !== chatId) return c;
          const nextTitle =
            c.messages.length === 0 && msg.role === 'user' && c.title === 'Nueva consulta'
              ? makeTitleFromText(msg.content)
              : c.title;
          return {
            ...c,
            title: nextTitle,
            messages: [...c.messages, msg],
            updatedAt: Date.now(),
          };
        })
      );
    },
    [onAppendMessage]
  );

  const updateMessage = useCallback(
    (chatId: string, msgId: string, patch: Partial<CuadrixMessage>) => {
      if (onUpdateMessage) {
        onUpdateMessage(chatId, msgId, patch);
        return;
      }
      setInternalChats((prev) =>
        prev.map((c) => {
          if (c.id !== chatId) return c;
          return {
            ...c,
            messages: c.messages.map((m) => (m.id === msgId ? { ...m, ...patch } : m)),
            updatedAt: Date.now(),
          };
        })
      );
    },
    [onUpdateMessage]
  );

  // Default open behavior: open most recent chat with messages if any exist, else a new empty chat
  useEffect(() => {
    if (!open) return;
    if (initializedOpenRef.current && activeChatId && chats.some((c) => c.id === activeChatId)) {
      return;
    }
    initializedOpenRef.current = true;
    const mostRecentWithMessages = [...chats]
      .filter((c) => c.messages.length > 0)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];

    if (mostRecentWithMessages) {
      if (activeChatId !== mostRecentWithMessages.id) {
        selectChat(mostRecentWithMessages.id);
      }
    } else if (!activeChatId || !chats.some((c) => c.id === activeChatId)) {
      createChat('Nueva consulta');
    }
  }, [open, chats, activeChatId, selectChat, createChat]);

  const sortedChats = useMemo(
    () => [...chats].sort((a, b) => b.updatedAt - a.updatedAt),
    [chats]
  );

  const activeChat = useMemo(
    () => chats.find((c) => c.id === activeChatId) ?? null,
    [chats, activeChatId]
  );

  const activeMessages = activeChat?.messages ?? [];
  const isEmptyChat = activeMessages.length === 0;
  const SCROLL_MAP_KEY = 'cuadria_cuadrix_scroll_map';
  const lastMsgCountRef = useRef<number>(0);
  const lastRestoredChatIdRef = useRef<string | null>(null);
  // Synchronous mobile check so frame 0 on mount ALWAYS runs the mobile intro
  // (never waits for visualViewport useEffect!).
  const isMobileNow = typeof window !== 'undefined' && window.innerWidth < 640;
  const [introFinished, setIntroFinished] = useState(false);
  const shouldPlayMobileIntro = open && isMobileNow && !introFinished;

  useEffect(() => {
    if (!open) {
      setIntroFinished(false);
      return;
    }
    if (!isMobileNow) {
      setIntroFinished(true);
      return;
    }
    setIntroFinished(false);
    const id = window.setTimeout(() => setIntroFinished(true), 1320);
    return () => window.clearTimeout(id);
  }, [open, isMobileNow]);

  // Compute exact starting offset from the lower center of the sheet (zero reflow, zero hardcode)
  const mobileIntroOffsets = useMemo(() => {
    if (typeof window === 'undefined') {
      return { hdrX: 120, hdrY: 320, hdrScale: 2.6, heroY: 160, heroScale: 2.1 };
    }
    const vw = window.innerWidth;
    const sheetH = Math.max(360, Math.min(window.innerHeight - 52, 720));
    // Header cube is 62px at left: 14px (center x = 45, center y = 38)
    const hdrX = Math.round(vw / 2 - 45);
    const hdrY = Math.round(sheetH * 0.6 - 38);
    // Hero cube is already horizontally centered; start it lower in the sheet
    const heroY = Math.round(sheetH * 0.24);
    return {
      hdrX,
      hdrY,
      hdrScale: 2.65,
      heroY,
      heroScale: 2.15,
    };
    // Recalculate each time the panel opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Restore exact scroll position when reopening Cuadrix or switching chats;
  // only auto-scroll to bottom when a NEW message arrives in the current chat.
  useEffect(() => {
    const el = scrollRef.current;
    if (!open || !el || isEmptyChat || !activeChat?.id) return;

    const switchingChat = lastRestoredChatIdRef.current !== activeChat.id;
    if (switchingChat) {
      lastRestoredChatIdRef.current = activeChat.id;
      lastMsgCountRef.current = activeMessages.length;
      try {
        const raw = localStorage.getItem(SCROLL_MAP_KEY);
        const map = raw ? (JSON.parse(raw) as Record<string, number>) : {};
        const savedTop = map[activeChat.id];
        if (typeof savedTop === 'number' && Number.isFinite(savedTop)) {
          requestAnimationFrame(() => {
            if (scrollRef.current) scrollRef.current.scrollTop = savedTop;
          });
          return;
        }
      } catch {
        // Fallback to bottom
      }
      el.scrollTop = el.scrollHeight;
      return;
    }

    if (activeMessages.length > lastMsgCountRef.current) {
      lastMsgCountRef.current = activeMessages.length;
      const lastMsg = activeMessages[activeMessages.length - 1];
      // When the assistant reply arrives/starts, scroll smoothly to the START of that reply
      // (works consistently on both desktop and mobile without skipping the top of long answers).
      requestAnimationFrame(() => {
        const container = scrollRef.current;
        if (!container) return;
        if (lastMsg && lastMsg.role === 'assistant') {
          const target = container.querySelector<HTMLElement>(`[data-msg-id="${lastMsg.id}"]`);
          if (target) {
            const top = Math.max(0, target.offsetTop - 12);
            container.scrollTo({ top, behavior: 'smooth' });
            return;
          }
        }
        container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
      });
    }
  }, [activeMessages.length, open, isEmptyChat, activeChat?.id]);

  const scrollSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleChatScroll = useCallback(() => {
    const el = scrollRef.current;
    const chatId = activeChat?.id;
    if (!el || !chatId) return;
    const top = el.scrollTop;
    if (scrollSaveTimerRef.current) clearTimeout(scrollSaveTimerRef.current);
    scrollSaveTimerRef.current = setTimeout(() => {
      try {
        const raw = localStorage.getItem(SCROLL_MAP_KEY);
        const map = raw ? (JSON.parse(raw) as Record<string, number>) : {};
        map[chatId] = top;
        localStorage.setItem(SCROLL_MAP_KEY, JSON.stringify(map));
      } catch {
        // Ignore quota errors
      }
    }, 180);
  }, [activeChat?.id]);

  useEffect(() => {
    return () => {
      if (scrollSaveTimerRef.current) clearTimeout(scrollSaveTimerRef.current);
    };
  }, []);

  const updateCaretLook = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    const pos = el.selectionStart ?? el.value.length;
    const ratio = Math.min(1, pos / Math.max(1, 32));
    setLook({ x: -1.8 + ratio * 3.6, y: 1.4 });
  }, []);

  // Sync real server-side daily quota from PostgreSQL immediately when opening Cuadrix
  // (uses Bearer Google ID token if fresh, OR the 30-day HttpOnly `cuadria_session` cookie).
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      try {
        const token = getAuthToken ? await getAuthToken() : null;
        const headers: Record<string, string> = {};
        if (token) headers.Authorization = `Bearer ${token}`;
        const res = await fetch('/api/rag/quota', {
          method: 'GET',
          credentials: 'same-origin',
          headers,
        });
        if (!res.ok || cancelled) return;
        const q = (await res.json()) as { used?: number; unlimited?: boolean };
        if (typeof q.used === 'number') setUsedQuota(Math.max(0, q.used));
        if (typeof q.unlimited === 'boolean') setIsUnlimitedQuota(q.unlimited);
      } catch {
        // Non-fatal offline
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, getAuthToken]);

  const remaining = isUnlimitedQuota ? DAILY_LIMIT : Math.max(0, DAILY_LIMIT - usedQuota);
  const usedPct = Math.min(100, Math.round((usedQuota / DAILY_LIMIT) * 100));
  const suggestions =
    CONTEXT_SUGGESTIONS[context.view] ?? CONTEXT_SUGGESTIONS.general;
  const userInitial = (userName || 'U').trim().charAt(0).toUpperCase();

  const sendMessageText = useCallback(
    async (rawText: string) => {
      const trimmed = rawText.trim();
      if (!trimmed || loading || remaining <= 0) return;

      let targetChatId = activeChat?.id ?? null;
      if (!targetChatId) {
        targetChatId = createChat(makeTitleFromText(trimmed));
      } else if (activeChat && activeChat.messages.length === 0 && activeChat.title === 'Nueva consulta') {
        renameChat(targetChatId, makeTitleFromText(trimmed));
      }

      const historySnapshot = (activeChat?.messages ?? [])
        .slice(-8)
        .map(({ role, content }) => ({ role, content }));

      const userMsg: CuadrixMessage = {
        id: makeMsgId('u'),
        role: 'user',
        content: trimmed,
        createdAt: Date.now(),
      };
      const assistantId = makeMsgId('a');
      const assistantPlaceholder: CuadrixMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        createdAt: Date.now(),
        streaming: true,
      };

      setAnimatedMessageIds((prev) => {
        const next = new Set(prev);
        next.add(assistantId);
        return next;
      });

      appendMessage(targetChatId, userMsg);
      appendMessage(targetChatId, assistantPlaceholder);
      setInput('');
      setLoading(true);
      setLook({ x: 0, y: 0 });
      setDrawerOpen(false);

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      // Update per-chat context ledger (tiny ID-only log) so follow-up questions across screens
      // can selectively re-hydrate the exact option or professor the user was viewing.
      const prevLog: CuadrixContextLog = activeChat?.contextLog ?? {};
      const nextLog: CuadrixContextLog = {
        ...prevLog,
        schoolSlug: context.schoolSlug ?? prevLog.schoolSlug,
        lastRoute: context.route ?? prevLog.lastRoute,
      };
      const snap = context.screenSnapshot ?? {};
      if (context.offeringIds && context.offeringIds.length > 0) {
        const optN =
          typeof snap.activeOptionNumber === 'number' ? snap.activeOptionNumber : 1;
        const optEntry = {
          n: optN,
          offeringIds: context.offeringIds.slice(0, 12),
          updatedAt: Date.now(),
        };
        nextLog.activeOption = optEntry;
        const rawOpts = Array.isArray(snap.options) ? snap.options : [];
        const mergedRecent = [
          { n: optN, offeringIds: optEntry.offeringIds },
          ...rawOpts
            .filter(
              (o): o is { n: number; offeringIds: string[]; score?: number } =>
                Boolean(o) && typeof o === 'object' && typeof (o as { n?: unknown }).n === 'number' && Array.isArray((o as { offeringIds?: unknown }).offeringIds)
            )
            .slice(0, 4),
          ...(prevLog.recentOptions ?? []),
        ];
        const seenN = new Set<number>();
        nextLog.recentOptions = mergedRecent
          .filter((o) => (seenN.has(o.n) ? false : (seenN.add(o.n), true)))
          .slice(0, 4);
      }
      if (context.instructorId) {
        const pEntry = {
          id: String(context.instructorId),
          name: context.label?.replace(/^Profesor #\d+$/, '') || undefined,
          updatedAt: Date.now(),
        };
        const seenP = new Set<string>([pEntry.id]);
        nextLog.recentProfessors = [
          pEntry,
          ...(prevLog.recentProfessors ?? []).filter((p) =>
            seenP.has(p.id) ? false : (seenP.add(p.id), true)
          ),
        ].slice(0, 6);
      }
      if (onUpdateContextLog) {
        onUpdateContextLog(targetChatId, nextLog);
      } else if (!isControlled) {
        setInternalChats((prev) =>
          prev.map((c) => (c.id === targetChatId ? { ...c, contextLog: nextLog, updatedAt: Date.now() } : c))
        );
      }

      const outboundContext: CuadrixContextPayload & { contextLog?: CuadrixContextLog } = {
        ...context,
        contextLog: nextLog,
      };

      try {
        const payloadBody = JSON.stringify({
          message: trimmed,
          stream: true,
          historyWindow: historySnapshot,
          context: outboundContext,
        });

        const doChatFetch = (bearer: string | null) => {
          const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream, application/json',
          };
          if (bearer) headers.Authorization = `Bearer ${bearer}`;
          return fetch('/api/rag/chat', {
            method: 'POST',
            credentials: 'same-origin',
            headers,
            signal: controller.signal,
            body: payloadBody,
          });
        };

        const token = getAuthToken ? await getAuthToken() : null;
        let res = await doChatFetch(token);

        // Transparently attempt silent Google renewal once on 401 (e.g. legacy 1h token expired)
        if (res.status === 401 && onSilentReauth) {
          const refreshed = await onSilentReauth().catch(() => null);
          if (refreshed) {
            res = await doChatFetch(refreshed);
          }
        }

        if (!res.ok) {
          if (res.status === 429) {
            const qData = (await res.json().catch(() => ({}))) as {
              error?: string;
              quota?: { used?: number };
            };
            if (typeof qData.quota?.used === 'number') {
              setUsedQuota(Math.min(DAILY_LIMIT, qData.quota.used));
            } else {
              setUsedQuota(DAILY_LIMIT);
            }
            updateMessage(targetChatId, assistantId, {
              content:
                qData.error ??
                'Has alcanzado tu límite diario de 20 consultas. Reinicia a medianoche (hora CDMX).',
              streaming: false,
            });
            return;
          }
          if (res.status === 401) {
            updateMessage(targetChatId, assistantId, {
              content:
                'Tu sesión de Google necesita renovarse. Tus chats y horarios están a salvo.',
              streaming: false,
              action: 'reauth',
            });
            return;
          }
          if (res.status === 502 || res.status === 503) {
            updateMessage(targetChatId, assistantId, {
              content:
                'El asistente Cuadrix no está disponible en este momento. Intenta de nuevo en unos segundos.',
              streaming: false,
            });
            return;
          }
          throw new Error(`HTTP ${res.status}`);
        }

        const contentType = res.headers.get('content-type') || '';
        if (contentType.includes('text/event-stream') && res.body) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let accumulated = '';
          let streamErr: string | null = null;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            for (const line of lines) {
              if (!line.startsWith('data:')) continue;
              const payload = line.slice(5).trim();
              if (!payload || payload === '[DONE]') continue;
              try {
                const parsed = JSON.parse(payload) as {
                  token?: string;
                  text?: string;
                  content?: string;
                  error?: string;
                  quotaExceeded?: boolean;
                  quota?: { used?: number; unlimited?: boolean };
                  meta?: {
                    queryId?: string;
                    skill?: string;
                    profContextMode?: 'full' | 'compact' | 'none';
                    recalledContext?: boolean;
                    quota?: { used?: number; unlimited?: boolean };
                  };
                };
                if (parsed.error) {
                  streamErr = parsed.error;
                }
                if (parsed.quotaExceeded && !isUnlimitedQuota) {
                  setUsedQuota(DAILY_LIMIT);
                }
                if (parsed.meta?.queryId) {
                  updateMessage(targetChatId, assistantId, {
                    queryId: parsed.meta.queryId,
                  });
                }
                if (parsed.meta?.skill) {
                  setLastCtxBadge({
                    skill: parsed.meta.skill,
                    mode: parsed.meta.profContextMode ?? 'none',
                    recalled: Boolean(parsed.meta.recalledContext),
                  });
                }
                const serverUsed = parsed.meta?.quota?.used ?? parsed.quota?.used;
                const serverUnlimited = parsed.meta?.quota?.unlimited ?? parsed.quota?.unlimited;
                if (typeof serverUnlimited === 'boolean') {
                  setIsUnlimitedQuota(serverUnlimited);
                }
                if (typeof serverUsed === 'number') {
                  setUsedQuota(serverUnlimited ? serverUsed : Math.min(DAILY_LIMIT, serverUsed));
                }
                accumulated += parsed.token ?? parsed.text ?? parsed.content ?? '';
              } catch {
                // Ignore malformed SSE fragment
              }
            }
            if (accumulated) {
              updateMessage(targetChatId, assistantId, {
                content: accumulated,
                streaming: true,
              });
            }
          }
          updateMessage(targetChatId, assistantId, {
            content:
              accumulated ||
              streamErr ||
              'Recibí tu consulta, pero no hubo respuesta del servidor.',
            streaming: false,
          });
        } else {
          const data = (await res.json()) as {
            reply?: string;
            message?: string;
            queryId?: string;
            skill?: string;
            profContextMode?: 'full' | 'compact' | 'none';
            recalledContext?: boolean;
            quota?: { used?: number; unlimited?: boolean };
          };
          const text = data.reply ?? data.message ?? 'Respuesta recibida.';
          if (data.skill) {
            setLastCtxBadge({
              skill: data.skill,
              mode: data.profContextMode ?? 'none',
              recalled: Boolean(data.recalledContext),
            });
          }
          updateMessage(targetChatId, assistantId, {
            content: text,
            streaming: false,
            ...(data.queryId ? { queryId: data.queryId } : {}),
          });
          if (typeof data.quota?.used === 'number') {
            setUsedQuota(Math.min(DAILY_LIMIT, data.quota.used));
          } else {
            setUsedQuota((q) => Math.min(DAILY_LIMIT, q + 1));
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        // Never deduct daily quota on network/tunnel errors!
        const fallback = `En este momento estás en ${context.label}. La consulta en vivo de Cuadrix requiere conexión al túnel de Oracle (RAG), que no está disponible en modo local o sin conexión. Puedes seguir generando horarios, filtrando profesores y guardando tus Colecciones con total normalidad.`;
        updateMessage(targetChatId, assistantId, {
          content: fallback,
          streaming: false,
        });
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        setLoading(false);
      }
    },
    [
      activeChat,
      appendMessage,
      context,
      createChat,
      getAuthToken,
      isControlled,
      loading,
      onSilentReauth,
      onUpdateContextLog,
      remaining,
      renameChat,
      updateMessage,
    ]
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendMessageText(input);
  };

  const handleStartRename = (chat: CuadrixChatSession) => {
    setRenamingId(chat.id);
    setRenameDraft(chat.title);
  };

  const handleCommitRename = (chatId: string) => {
    if (renameDraft.trim()) {
      renameChat(chatId, renameDraft.trim());
    }
    setRenamingId(null);
    setRenameDraft('');
  };

  const handleNewChat = () => {
    const existingEmpty = chats.find((c) => c.messages.length === 0);
    if (existingEmpty) {
      selectChat(existingEmpty.id);
      setDrawerOpen(false);
      return;
    }
    createChat('Nueva consulta');
    setDrawerOpen(false);
  };

  // Auto-resize textarea up to 3 lines cleanly on both mobile and desktop
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const maxHeight = 76; // ~3 lines + vertical padding
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
  }, [input, open]);

  // Track visualViewport on mobile so opening the keyboard never clips the panel
  // AND closing the keyboard leaves zero dead space at the bottom.
  const [mobileViewport, setMobileViewport] = useState<{
    active: boolean;
    height: number;
    offsetTop: number;
    keyboardOpen: boolean;
  }>({ active: false, height: 0, offsetTop: 0, keyboardOpen: false });

  useEffect(() => {
    if (!open || typeof window === 'undefined') {
      setMobileViewport((prev) =>
        prev.active
          ? { active: false, height: 0, offsetTop: 0, keyboardOpen: false }
          : prev
      );
      return;
    }

    let maxSeenHeight = window.innerHeight;
    const updateViewport = () => {
      const isMobile = window.innerWidth < 640;
      if (!isMobile) {
        setMobileViewport({ active: false, height: 0, offsetTop: 0, keyboardOpen: false });
        return;
      }
      const vv = window.visualViewport;
      const height = vv ? vv.height : window.innerHeight;
      const offsetTop = vv ? vv.offsetTop : 0;
      if (height > maxSeenHeight) maxSeenHeight = height;
      const keyboardOpen = maxSeenHeight - height > 120;
      setMobileViewport({ active: true, height, offsetTop, keyboardOpen });
    };

    updateViewport();
    const vv = window.visualViewport;
    window.addEventListener('resize', updateViewport);
    vv?.addEventListener('resize', updateViewport);
    vv?.addEventListener('scroll', updateViewport);
    return () => {
      window.removeEventListener('resize', updateViewport);
      vv?.removeEventListener('resize', updateViewport);
      vv?.removeEventListener('scroll', updateViewport);
    };
  }, [open]);

  const isCompactMobile = mobileViewport.active && mobileViewport.keyboardOpen;

  // Desktop draggable & resizable floating window state (persisted in localStorage)
  const [winRect, setWinRect] = useState<WinRect>(() => readStoredWinRect());
  const winDragRef = useRef<{
    mode: 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
    startX: number;
    startY: number;
    orig: WinRect;
  } | null>(null);

  useEffect(() => {
    if (isMobileNow || !open) return;
    const onResize = () => setWinRect((prev) => clampWinRect(prev));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [isMobileNow, open]);

  useEffect(() => {
    if (typeof window === 'undefined' || isMobileNow) return;
    try {
      localStorage.setItem(WIN_RECT_KEY, JSON.stringify(winRect));
    } catch {
      // ignore
    }
  }, [winRect, isMobileNow]);

  const beginWinInteraction = useCallback(
    (
      mode: 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw',
      e: React.PointerEvent
    ) => {
      if (isMobileNow) return;
      if (mode === 'move' && (e.target as HTMLElement).closest('button, input, textarea, a')) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      winDragRef.current = {
        mode,
        startX: e.clientX,
        startY: e.clientY,
        orig: winRect,
      };
      const onMove = (ev: PointerEvent) => {
        const d = winDragRef.current;
        if (!d) return;
        const dx = ev.clientX - d.startX;
        const dy = ev.clientY - d.startY;
        const next: WinRect = { ...d.orig };
        if (d.mode === 'move') {
          next.x = d.orig.x + dx;
          next.y = d.orig.y + dy;
        } else {
          if (d.mode.includes('e')) {
            next.w = d.orig.w + dx;
          }
          if (d.mode.includes('s')) {
            next.h = d.orig.h + dy;
          }
          if (d.mode.includes('w')) {
            const clampedW = Math.max(
              MIN_WIN_W,
              Math.min(Math.min(960, window.innerWidth - 16), d.orig.w - dx)
            );
            next.x = d.orig.x + (d.orig.w - clampedW);
            next.w = clampedW;
          }
          if (d.mode.includes('n')) {
            const clampedH = Math.max(
              MIN_WIN_H,
              Math.min(Math.min(920, window.innerHeight - 16), d.orig.h - dy)
            );
            next.y = d.orig.y + (d.orig.h - clampedH);
            next.h = clampedH;
          }
        }
        setWinRect(clampWinRect(next));
      };
      const onUp = () => {
        winDragRef.current = null;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [isMobileNow, winRect]
  );

  return (
    <>
      <style>{`
        @keyframes cuadrixFloat {
          0%, 100% { transform: translateY(0px); }
          50% { transform: translateY(-4px); }
        }
        .cuadrix-float {
          animation: cuadrixFloat 3.4s ease-in-out infinite;
        }
        @keyframes cuadrixCharFloat {
          0% { opacity: 0; transform: translateY(6px); }
          100% { opacity: 1; transform: translateY(0); }
        }
        .cuadrix-char {
          display: inline;
          opacity: 0;
          animation: cuadrixCharFloat 220ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }
        .cuadrix-tail-left::before {
          content: '';
          position: absolute;
          left: -6px;
          top: 10px;
          width: 0;
          height: 0;
          border-top: 5px solid transparent;
          border-bottom: 5px solid transparent;
          border-right: 6px solid var(--border-hairline);
        }
        .cuadrix-tail-left::after {
          content: '';
          position: absolute;
          left: -4.5px;
          top: 10.5px;
          width: 0;
          height: 0;
          border-top: 4.5px solid transparent;
          border-bottom: 4.5px solid transparent;
          border-right: 5.5px solid var(--bg-elevated);
        }
        .cuadrix-tail-right::after {
          content: '';
          position: absolute;
          right: -5.5px;
          top: 10.5px;
          width: 0;
          height: 0;
          border-top: 5px solid transparent;
          border-bottom: 5px solid transparent;
          border-left: 6px solid var(--accent-ivory);
        }
      @keyframes cuadrix-tail-sway {
          0%, 100% { transform: rotate(-6deg) scaleY(1); }
          50% { transform: rotate(7deg) scaleY(1.12); }
        }
        `}</style>

      {/* Static floating bottom-right trigger (desktop only; mobile lives in the top navbar) */}
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Abrir asistente Cuadrix"
          title="Abrir asistente Cuadrix"
          className={cn(
            'hidden md:inline-flex fixed right-4 bottom-16 z-40 h-[88px] w-[88px] cursor-pointer items-center justify-center rounded-full border border-[var(--cuadrix-orange-edge)]/70 bg-[rgba(255,169,77,0.16)] shadow-[0_0_26px_rgba(255,169,77,0.34)] transition-all duration-200 hover:scale-105 hover:border-[var(--cuadrix-orange-edge)] hover:bg-[rgba(255,169,77,0.24)] hover:shadow-[0_0_34px_rgba(255,169,77,0.5)] active:scale-95',
            smartOffset && 'right-4 bottom-16'
          )}
        >
          <CuadrixCube size={68} animated />
        </button>
      )}

      {/* Open Chat Panel */}
      <AnimatePresence>
      {open && (
        <LayoutGroup id="cuadrix-panel">
          <motion.div
            ref={panelRef}
            key="cuadrix-sheet"
            role="dialog"
            aria-label="Cuadrix asistente académico"
            initial={isMobileNow ? { y: '100%' } : { opacity: 0, y: 16 }}
            animate={{ y: 0, opacity: 1 }}
            exit={isMobileNow ? { y: '100%' } : { opacity: 0, y: 10 }}
            transition={{ duration: 0.34, ease: [0.22, 1, 0.36, 1] }}
            style={
              mobileViewport.active
                ? mobileViewport.keyboardOpen
                  ? {
                      top: `${mobileViewport.offsetTop + 6}px`,
                      height: `${Math.max(240, mobileViewport.height - 6)}px`,
                      bottom: 'auto',
                    }
                  : {
                      top: 'auto',
                      bottom: '0px',
                      height: `${Math.max(360, Math.min(mobileViewport.height - 52, 720))}px`,
                    }
                : !isMobileNow
                  ? {
                      left: `${winRect.x}px`,
                      top: `${winRect.y}px`,
                      width: `${winRect.w}px`,
                      height: `${winRect.h}px`,
                      right: 'auto',
                      bottom: 'auto',
                    }
                  : undefined
            }
            className="fixed right-0 bottom-0 left-0 z-50 flex h-[88dvh] max-h-[720px] flex-col overflow-hidden rounded-t-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] will-change-transform sm:rounded-xl sm:max-h-none sm:shadow-2xl sm:shadow-black/50"
          >
            {/* Desktop resize handles (edges + corners) */}
            {!isMobileNow && (
              <>
                <div onPointerDown={(e) => beginWinInteraction('n', e)} className="absolute top-0 right-2 left-2 z-50 h-1.5 cursor-ns-resize" />
                <div onPointerDown={(e) => beginWinInteraction('s', e)} className="absolute right-2 bottom-0 left-2 z-50 h-1.5 cursor-ns-resize" />
                <div onPointerDown={(e) => beginWinInteraction('w', e)} className="absolute top-2 bottom-2 left-0 z-50 w-1.5 cursor-ew-resize" />
                <div onPointerDown={(e) => beginWinInteraction('e', e)} className="absolute top-2 right-0 bottom-2 z-50 w-1.5 cursor-ew-resize" />
                <div onPointerDown={(e) => beginWinInteraction('nw', e)} className="absolute top-0 left-0 z-50 h-3 w-3 cursor-nwse-resize" />
                <div onPointerDown={(e) => beginWinInteraction('ne', e)} className="absolute top-0 right-0 z-50 h-3 w-3 cursor-nesw-resize" />
                <div onPointerDown={(e) => beginWinInteraction('sw', e)} className="absolute bottom-0 left-0 z-50 h-3 w-3 cursor-nesw-resize" />
                <div
                  onPointerDown={(e) => beginWinInteraction('se', e)}
                  title="Arrastra para redimensionar"
                  className="absolute right-0 bottom-0 z-50 h-3.5 w-3.5 cursor-nwse-resize"
                >
                  <svg viewBox="0 0 12 12" className="h-full w-full text-[var(--text-muted)]/50" aria-hidden="true">
                    <path d="M11 4L4 11M11 8L8 11" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
                  </svg>
                </div>
              </>
            )}

            {/* Panel Header (draggable on desktop; double-click to reset size/position) */}
            <div
              onPointerDown={(e) => beginWinInteraction('move', e)}
              onDoubleClick={() => {
                if (!isMobileNow) setWinRect(getDefaultWinRect());
              }}
              className={cn(
                'relative z-40 flex shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-3.5',
                !isMobileNow && 'cursor-grab active:cursor-grabbing select-none',
                isCompactMobile ? 'min-h-[52px] py-1.5' : 'min-h-[76px] py-2'
              )}
            >
              <div className="flex min-w-0 flex-1 items-center gap-2 pr-1">
                {!isEmptyChat ? (
                  <>
                    <motion.div
                      layoutId={introFinished ? 'cuadrix-hero-cube' : undefined}
                      initial={
                        shouldPlayMobileIntro
                          ? {
                              x: mobileIntroOffsets.hdrX,
                              y: mobileIntroOffsets.hdrY,
                              scale: mobileIntroOffsets.hdrScale,
                              opacity: 1,
                            }
                          : false
                      }
                      animate={{ x: 0, y: 0, scale: 1, opacity: 1 }}
                      transition={{
                        layout: { type: 'spring', stiffness: 250, damping: 28, mass: 0.85 },
                        delay: shouldPlayMobileIntro ? 0.26 : 0,
                        duration: shouldPlayMobileIntro ? 0.76 : 0.2,
                        ease: [0.22, 1, 0.36, 1],
                      }}
                      className={cn(
                        'relative inline-flex shrink-0 items-center justify-center origin-center will-change-transform',
                        introFinished ? 'z-0' : 'z-30 pointer-events-none'
                      )}
                    >
                      <CuadrixCube
                        size={52}
                        animated
                        blinkOnMount={shouldPlayMobileIntro}
                        lookX={look.x}
                        lookY={look.y}
                      />
                    </motion.div>
                    <motion.span
                      layout="position"
                      layoutId={introFinished ? 'cuadrix-hero-name' : undefined}
                      initial={
                        shouldPlayMobileIntro
                          ? { y: 18, opacity: 0 }
                          : false
                      }
                      animate={{ y: 0, opacity: 1 }}
                      transition={{
                        layout: { type: 'spring', stiffness: 280, damping: 30 },
                        delay: shouldPlayMobileIntro ? 0.76 : 0,
                        duration: shouldPlayMobileIntro ? 0.4 : 0.18,
                        ease: [0.22, 1, 0.36, 1],
                      }}
                      className="shrink-0 font-display text-lg font-semibold leading-none text-[var(--text-primary)] sm:text-xl"
                    >
                      Cuadrix
                    </motion.span>
                    {lastCtxBadge && (
                      <span
                        title={`Contexto: ${SKILL_SHORT_LABELS[lastCtxBadge.skill] ?? lastCtxBadge.skill}${
                          lastCtxBadge.mode === 'full'
                            ? ' · Profes completo'
                            : lastCtxBadge.mode === 'compact'
                              ? ' · Profes compacto'
                              : ''
                        }`}
                        className="ml-auto inline-flex min-w-0 max-w-[116px] items-center gap-1 truncate rounded-full border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/80 px-2 py-0.5 font-mono text-[10px] leading-none text-[var(--text-muted)] sm:max-w-[155px]"
                      >
                        <span className="truncate">
                          {lastCtxBadge.recalled ? '↩' : ''}
                          {SKILL_SHORT_LABELS[lastCtxBadge.skill] ?? lastCtxBadge.skill}
                        </span>
                        {lastCtxBadge.mode !== 'none' && (
                          <span
                            className={cn(
                              'shrink-0 font-semibold',
                              lastCtxBadge.mode === 'full'
                                ? 'text-[var(--accent-gold)]'
                                : 'text-[var(--text-secondary)]'
                            )}
                          >
                            ·{lastCtxBadge.mode === 'full' ? 'Full' : 'Cmp'}
                          </span>
                        )}
                      </span>
                    )}
                  </>
                ) : (
                  <span className="truncate text-xs font-medium text-[var(--text-muted)]">
                    Contexto: {context.label}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setDrawerOpen((prev) => !prev)}
                  title="Conversaciones"
                  aria-label="Ver conversaciones"
                  aria-expanded={drawerOpen}
                  className={cn(
                    'inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]',
                    drawerOpen && 'bg-[var(--bg-elevated)] text-[var(--accent-gold)]'
                  )}
                >
                  <History className="h-4 w-4" strokeWidth={1.5} />
                </button>
                <button
                  type="button"
                  onClick={handleNewChat}
                  title="Nuevo chat"
                  aria-label="Nuevo chat"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                >
                  <Plus className="h-4 w-4" strokeWidth={1.5} />
                </button>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  title="Cerrar Cuadrix"
                  aria-label="Cerrar Cuadrix"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-4 w-4" strokeWidth={1.5} />
                </button>
              </div>

              {/* Multi-chat drawer dropdown */}
              {drawerOpen && (
                <div className="absolute top-full right-0 left-0 z-50 max-h-[280px] overflow-y-auto border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2 shadow-xl shadow-black/45">
                  <div className="mb-2 flex items-center justify-between px-1.5">
                    <span className="text-[11px] font-medium text-[var(--text-muted)]">
                      Tus conversaciones
                    </span>
                    <button
                      type="button"
                      onClick={handleNewChat}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-gold)]"
                    >
                      <Plus className="h-3 w-3" strokeWidth={1.5} />
                      <span>Nuevo chat</span>
                    </button>
                  </div>

                  {sortedChats.length === 0 ? (
                    <p className="px-2 py-4 text-center text-xs text-[var(--text-muted)]">
                      Aún no tienes conversaciones guardadas.
                    </p>
                  ) : (
                    <ul className="space-y-1">
                      {sortedChats.map((chat) => {
                        const isActive = chat.id === activeChat?.id;
                        const isRenaming = renamingId === chat.id;
                        return (
                          <li
                            key={chat.id}
                            className={cn(
                              'flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs',
                              isActive
                                ? 'border-[var(--accent-gold)] bg-[var(--accent-gold-muted)] text-[var(--text-primary)]'
                                : 'border-transparent bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-hairline)] hover:text-[var(--text-primary)]'
                            )}
                          >
                            {isRenaming ? (
                              <form
                                className="flex flex-1 items-center gap-1"
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  handleCommitRename(chat.id);
                                }}
                              >
                                <input
                                  type="text"
                                  autoFocus
                                  value={renameDraft}
                                  onChange={(e) => setRenameDraft(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Escape') {
                                      setRenamingId(null);
                                      setRenameDraft('');
                                    }
                                  }}
                                  className="h-6 flex-1 rounded border border-[var(--accent-gold)] bg-[var(--bg-canvas)] px-1.5 text-xs text-[var(--text-primary)] focus:outline-none"
                                />
                                <button
                                  type="submit"
                                  aria-label="Guardar nombre"
                                  className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--status-open)] hover:bg-[var(--bg-elevated)]"
                                >
                                  <Check className="h-3.5 w-3.5" strokeWidth={1.5} />
                                </button>
                              </form>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => selectChat(chat.id)}
                                  className="flex min-w-0 flex-1 flex-col text-left"
                                >
                                  <span className="truncate font-medium">
                                    {chat.title}
                                  </span>
                                  <span className="font-mono text-[10px] text-[var(--text-muted)]">
                                    {chat.messages.length} mensajes
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleStartRename(chat)}
                                  aria-label={`Renombrar ${chat.title}`}
                                  title="Renombrar"
                                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                                >
                                  <Pencil className="h-3 w-3" strokeWidth={1.5} />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => deleteChat(chat.id)}
                                  aria-label={`Eliminar ${chat.title}`}
                                  title="Eliminar"
                                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--status-conflict)]"
                                >
                                  <Trash2 className="h-3 w-3" strokeWidth={1.5} />
                                </button>
                              </>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </div>

            {/* Panel Body */}
            <div ref={scrollRef} onScroll={handleChatScroll} className={cn('flex-1 min-h-0 overflow-y-auto px-3.5', isCompactMobile ? 'py-2.5' : 'py-4')}>
              {isEmptyChat ? (
                <div className="flex min-h-full flex-col items-center text-center">
                  <div className={cn('my-auto flex w-full flex-col items-center', isCompactMobile ? 'gap-2' : 'gap-3')}>
                  <motion.div
                    layoutId={introFinished ? 'cuadrix-hero-cube' : undefined}
                    initial={
                      shouldPlayMobileIntro
                        ? {
                            y: mobileIntroOffsets.heroY,
                            scale: mobileIntroOffsets.heroScale,
                            opacity: 1,
                          }
                        : false
                    }
                    animate={{ y: 0, scale: 1, opacity: 1 }}
                    transition={{
                      layout: { type: 'spring', stiffness: 250, damping: 28, mass: 0.85 },
                      delay: shouldPlayMobileIntro ? 0.26 : 0,
                      duration: shouldPlayMobileIntro ? 0.76 : 0.2,
                      ease: [0.22, 1, 0.36, 1],
                    }}
                    className={cn(
                      'relative inline-flex items-center justify-center origin-center will-change-transform',
                      introFinished ? 'z-0' : 'z-30 pointer-events-none'
                    )}
                  >
                    <CuadrixCube
                      size={isCompactMobile ? 64 : 96}
                      animated
                      blinkOnMount={shouldPlayMobileIntro}
                      lookX={look.x}
                      lookY={look.y}
                    />
                  </motion.div>

                  <motion.div
                    initial={
                      shouldPlayMobileIntro
                        ? { y: 22, opacity: 0 }
                        : false
                    }
                    animate={{ y: 0, opacity: 1 }}
                    transition={{
                      delay: shouldPlayMobileIntro ? 0.78 : 0,
                      duration: shouldPlayMobileIntro ? 0.42 : 0.18,
                      ease: [0.22, 1, 0.36, 1],
                    }}
                    className={cn(
                      'flex w-full flex-col items-center',
                      isCompactMobile ? 'gap-2' : 'gap-3'
                    )}
                  >
                    <motion.span
                      layout="position"
                      layoutId={introFinished ? 'cuadrix-hero-name' : undefined}
                      transition={{
                        layout: { type: 'spring', stiffness: 280, damping: 30 },
                      }}
                      className={cn(
                        'font-display font-semibold tracking-[-0.02em] text-[var(--text-primary)]',
                        isCompactMobile ? 'text-2xl' : 'text-3xl'
                      )}
                    >
                      Cuadrix
                    </motion.span>

                    {!isCompactMobile && (
                      <p className="max-w-[260px] text-xs text-[var(--text-secondary)]">
                        Resuelve dudas sobre tus horarios y profesores antes de inscribirte.
                      </p>
                    )}

                    {/* 3 context-aware suggestions */}
                    <div className={cn('flex w-full flex-col gap-1.5', isCompactMobile ? 'mt-1' : 'mt-2')}>
                      {suggestions.slice(0, 3).map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          disabled={loading || remaining <= 0}
                          onClick={() => void sendMessageText(prompt)}
                          className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-left text-xs text-[var(--text-primary)] hover:border-[var(--accent-gold)] disabled:opacity-50"
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                  </motion.div>
                  </div>
                </div>
              ) : (
                <motion.div
                  initial={
                    shouldPlayMobileIntro
                      ? { y: 22, opacity: 0 }
                      : false
                  }
                  animate={{ y: 0, opacity: 1 }}
                  transition={{
                    delay: shouldPlayMobileIntro ? 0.78 : 0,
                    duration: shouldPlayMobileIntro ? 0.42 : 0.18,
                    ease: [0.22, 1, 0.36, 1],
                  }}
                  className="space-y-3.5"
                >
                  {activeMessages.map((m) => {
                    const isUser = m.role === 'user';
                    const shouldAnimate =
                      !isUser && animatedMessageIds.has(m.id) && m.content.length > 0;

                    return (
                      <div
                        key={m.id}
                        data-msg-id={m.id}
                        className={cn(
                          'flex items-start gap-2.5',
                          isUser ? 'justify-end' : 'justify-start'
                        )}
                      >
                        {!isUser && (
                          <div className="mt-0.5 shrink-0">
                            <CuadrixCube size={24} animated={false} />
                          </div>
                        )}

                        <div className="flex min-w-0 max-w-[90%] flex-col items-start">
                          <div
                            className={cn(
                              'relative min-w-0 rounded-xl px-3 py-2 text-sm leading-relaxed',
                              isUser
                                ? 'cuadrix-tail-right max-w-full whitespace-pre-wrap bg-[var(--accent-ivory)] text-[var(--text-on-ivory)]'
                                : 'cuadrix-tail-left w-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                            )}
                          >
                            {m.content ? (
                              isUser ? (
                                m.content
                              ) : (
                                <FloatingStreamText
                                  text={m.content}
                                  animate={shouldAnimate}
                                />
                              )
                            ) : loading && !isUser ? (
                              <span className="text-[var(--text-muted)]">Pensando…</span>
                            ) : (
                              ''
                            )}
                            {!isUser && !m.streaming && m.action === 'reauth' && onReconnectLogin && (
                              <button
                                type="button"
                                onClick={onReconnectLogin}
                                className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-ivory)] px-3 py-1.5 text-xs font-semibold text-[var(--text-on-ivory)] transition-opacity hover:opacity-90"
                              >
                                Reconectar con Google
                              </button>
                            )}
                          </div>

                          {!isUser && !m.streaming && m.content && m.queryId && activeChat && (
                            <div className="mt-1 flex items-center gap-1 pl-1">
                              {([1, -1] as const).map((val) => {
                                const active = m.feedback === val;
                                const Icon = val === 1 ? ThumbsUp : ThumbsDown;
                                return (
                                  <button
                                    key={val}
                                    type="button"
                                    aria-label={val === 1 ? 'Respuesta útil' : 'Respuesta poco útil'}
                                    aria-pressed={active}
                                    onClick={async () => {
                                      const nextVal = active ? null : val;
                                      updateMessage(activeChat.id, m.id, { feedback: nextVal });
                                      trackEvent('cuadrix_feedback', {
                                        value: nextVal === null ? 'clear' : nextVal === 1 ? 'up' : 'down',
                                      });
                                      try {
                                        const tok = getAuthToken ? await getAuthToken() : null;
                                        const fbHeaders: Record<string, string> = {
                                          'Content-Type': 'application/json',
                                        };
                                        if (tok) fbHeaders.Authorization = `Bearer ${tok}`;
                                        await fetch('/api/rag/feedback', {
                                          method: 'POST',
                                          credentials: 'same-origin',
                                          headers: fbHeaders,
                                          body: JSON.stringify({
                                            queryId: m.queryId,
                                            feedback: nextVal,
                                          }),
                                        });
                                      } catch {
                                        // Best-effort telemetry
                                      }
                                    }}
                                    className={cn(
                                      'inline-flex h-5 w-5 items-center justify-center rounded transition-colors',
                                      active
                                        ? val === 1
                                          ? 'text-[var(--accent-gold)]'
                                          : 'text-[var(--status-conflict)]'
                                        : 'text-[var(--text-muted)]/70 hover:text-[var(--text-secondary)]'
                                    )}
                                  >
                                    <Icon className="h-3 w-3" strokeWidth={1.6} />
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>

                        {isUser && (
                          <div className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[10px] font-semibold text-[var(--text-primary)]">
                            {userPhoto ? (
                              <img
                                src={userPhoto}
                                alt={userName || 'Usuario'}
                                className="h-full w-full object-cover"
                                referrerPolicy="no-referrer"
                              />
                            ) : (
                              <span>{userInitial}</span>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </motion.div>
              )}
            </div>

            {/* Quota progress bar + Input */}
            <div className="shrink-0 border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 pt-2.5 pb-3">
              <div className="mb-2">
                <p className="mb-1 text-[10px] text-[var(--text-muted)]">
                  Reinicia en <span className="font-mono text-[var(--text-secondary)]">{resetLabel}</span>
                </p>
                <div className="flex items-center gap-2">
                  <div
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={DAILY_LIMIT}
                    aria-valuenow={usedQuota}
                    aria-label="Cuota diaria de consultas Cuadrix"
                    className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--bg-elevated)]"
                  >
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${usedPct}%`,
                        backgroundColor:
                          usedQuota >= DAILY_LIMIT
                            ? 'var(--status-conflict)'
                            : 'var(--accent-gold)',
                      }}
                    />
                  </div>
                  <span className="shrink-0 font-mono text-[11px] text-[var(--text-secondary)]">
                    {isUnlimitedQuota ? `${usedQuota}/∞` : `${usedQuota}/${DAILY_LIMIT}`}
                  </span>
                </div>
              </div>

              <form onSubmit={handleSubmit} className="flex items-end gap-2">
                <textarea
                  ref={inputRef}
                  rows={1}
                  value={input}
                  onChange={(e) => {
                    setInput(e.target.value);
                    updateCaretLook();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      if (!loading && input.trim() && remaining > 0) {
                        void sendMessageText(input);
                      }
                    }
                  }}
                  onFocus={updateCaretLook}
                  onKeyUp={updateCaretLook}
                  onBlur={() => setLook({ x: 0, y: 0 })}
                  disabled={remaining <= 0}
                  placeholder={
                    remaining <= 0
                      ? 'Límite diario alcanzado'
                      : 'Pregunta sobre tus horarios o profesores…'
                  }
                  className="min-h-[40px] max-h-[76px] flex-1 resize-none overflow-y-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 text-sm leading-5 text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-gold)] focus:outline-none disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={loading || !input.trim() || remaining <= 0}
                  aria-label="Enviar consulta"
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-ivory)] text-[var(--text-on-ivory)] hover:opacity-90 disabled:opacity-40"
                >
                  <Send className="h-4 w-4" strokeWidth={1.5} />
                </button>
              </form>
              <p className="mt-1.5 text-center text-[10px] leading-tight text-[var(--text-muted)]/80">
                Las consultas pueden registrarse para mejorar Cuadrix ·{' '}
                <a
                  href="/privacidad"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline decoration-[var(--border-hairline)] underline-offset-2 hover:text-[var(--text-secondary)]"
                >
                  Privacidad
                </a>
              </p>
            </div>
          </motion.div>
        </LayoutGroup>
      )}
      </AnimatePresence>
    </>
  );
};
