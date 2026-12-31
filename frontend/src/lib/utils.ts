import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { SchoolEntry, SchoolSlug } from '@/types/schema';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export const ALLOWED_SCHOOL_SLUGS = [
  'fingenieria',
  'fciencias',
  'fsocial',
  'ffilosofia',
  'fpoliticas',
  'fes_acatlan',
  'fes_aragon',
] as const;

export type AllowedSchoolSlug = (typeof ALLOWED_SCHOOL_SLUGS)[number];

const EXCLUDED_SCHOOL_SLUGS = new Set<string>(['fes_zaragoza']);

const SCHOOL_PRIORITY_ORDER: Record<string, number> = {
  fingenieria: 0,
  fciencias: 1,
  fsocial: 2,
};

export function sortSchools<T extends Pick<SchoolEntry, 'slug' | 'name'>>(schools: T[]): T[] {
  return [...schools]
    .filter((school) => !EXCLUDED_SCHOOL_SLUGS.has(school.slug))
    .sort((a, b) => {
      const rankA = SCHOOL_PRIORITY_ORDER[a.slug] ?? 99;
      const rankB = SCHOOL_PRIORITY_ORDER[b.slug] ?? 99;
      if (rankA !== rankB) return rankA - rankB;
      return a.name.localeCompare(b.name, 'es-MX');
    });
}

export function getSchoolShortName(slug: SchoolSlug): string {
  switch (slug) {
    case 'fingenieria':
      return 'FI';
    case 'fciencias':
      return 'FC';
    case 'fsocial':
      return 'ENTS';
    case 'ffilosofia':
      return 'FFyL';
    case 'fpoliticas':
      return 'FCPyS';
    case 'fes_acatlan':
      return 'FES Acatlán';
    case 'fes_aragon':
      return 'FES Aragón';
    default:
      return slug.slice(0, 6).toUpperCase();
  }
}

export const FULL_DAY_NAMES = [
  'Lunes',
  'Martes',
  'Miércoles',
  'Jueves',
  'Viernes',
  'Sábado',
] as const;

export interface SubjectPaletteEntry {
  index: number;
  label: string;
  varName: string;
  hex: string;
}

export const SUBJECT_PALETTE: readonly SubjectPaletteEntry[] = [
  { index: 0, label: 'Marfil', varName: '--subject-1-ivory', hex: '#f3efe6' },
  { index: 1, label: 'Salvia', varName: '--subject-2-sage', hex: '#a7b89e' },
  { index: 2, label: 'Pizarra', varName: '--subject-3-slate', hex: '#8fa8be' },
  { index: 3, label: 'Ocre', varName: '--subject-4-ochre', hex: '#d99b66' },
  { index: 4, label: 'Terracota', varName: '--subject-5-terracotta', hex: '#d48c82' },
  { index: 5, label: 'Lavanda', varName: '--subject-6-lavender', hex: '#b4a7c7' },
  { index: 6, label: 'Arena', varName: '--subject-7-sand', hex: '#d9c99e' },
  { index: 7, label: 'Espuma', varName: '--subject-8-seafoam', hex: '#92b8b1' },
  { index: 8, label: 'Rosa seco', varName: '--subject-9-rose', hex: '#cda1ae' },
  { index: 9, label: 'Oliva', varName: '--subject-10-olive', hex: '#b8b58a' },
] as const;

export function formatMinutes(minutes: number): string {
  const safe = Math.max(0, Math.floor(minutes));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatInterval(startMin: number, endMin: number): string {
  return `${formatMinutes(startMin)} a ${formatMinutes(endMin)}`;
}

export function formatTimeUntilResetCDMX(): {
  hours: number;
  minutes: number;
  label: string;
} {
  const now = new Date();
  let h = 0;
  let m = 0;
  let s = 0;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Mexico_City',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(now);
    const getNum = (type: string) => {
      const val = Number(parts.find((p) => p.type === type)?.value ?? '0');
      return Number.isFinite(val) ? val : 0;
    };
    h = getNum('hour') % 24;
    m = getNum('minute');
    s = getNum('second');
  } catch {
    h = now.getHours();
    m = now.getMinutes();
    s = now.getSeconds();
  }

  const elapsedSec = h * 3600 + m * 60 + s;
  const remainingSec = Math.max(0, 86400 - elapsedSec);
  const totalMinutes = Math.floor(remainingSec / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  let label: string;
  if (hours > 0) {
    label = minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  } else if (minutes > 0) {
    label = `${minutes}m`;
  } else {
    label = 'menos de 1m';
  }

  return { hours, minutes, label };
}

export interface ExpectedEvalItem {
  percentage: string | null;
  title: string;
  detail: string;
}

function splitItemTitleAndDetail(body: string): { title: string; detail: string } {
  const cleaned = body.trim().replace(/[.;,\s]+$/, '');
  if (!cleaned) return { title: '', detail: '' };

  // Handle parenthetical detail: "Proyectos (incluye proyecto final...)"
  const parenStart = cleaned.indexOf('(');
  if (parenStart > 0) {
    let depth = 0;
    let parenEnd = -1;
    for (let i = parenStart; i < cleaned.length; i += 1) {
      if (cleaned[i] === '(') depth += 1;
      else if (cleaned[i] === ')') {
        depth -= 1;
        if (depth === 0) {
          parenEnd = i;
          break;
        }
      }
    }
    if (parenEnd > parenStart) {
      const before = cleaned.slice(0, parenStart).trim();
      const inside = cleaned.slice(parenStart + 1, parenEnd).trim();
      const after = cleaned.slice(parenEnd + 1).trim();
      const detail = after ? `${inside} ${after}`.trim() : inside;
      return { title: before, detail };
    }
  }

  // Handle separator detail: "Title: detail" or "Title — detail" or "Title - detail"
  const sepMatch = cleaned.match(/^([^:—–-]+?)\s*(?::|—|–|\s-\s)\s*(.+)$/);
  if (sepMatch) {
    return {
      title: sepMatch[1].trim(),
      detail: sepMatch[2].trim(),
    };
  }

  return { title: cleaned, detail: '' };
}

function splitTrailingSummary(segment: string): { itemText: string; summary: string | null } {
  const trimmed = segment.trim();
  if (!trimmed) return { itemText: '', summary: null };

  // If the segment begins with a title and balanced parenthetical, anything
  // after "). " is typically a trailing summary sentence.
  const parenStart = trimmed.indexOf('(');
  if (parenStart > 0) {
    let depth = 0;
    let parenEnd = -1;
    for (let i = parenStart; i < trimmed.length; i += 1) {
      if (trimmed[i] === '(') depth += 1;
      else if (trimmed[i] === ')') {
        depth -= 1;
        if (depth === 0) {
          parenEnd = i;
          break;
        }
      }
    }
    if (parenEnd > parenStart) {
      const rest = trimmed.slice(parenEnd + 1);
      const afterMatch = rest.match(/^\s*\.\s+([\s\S]+)$/);
      if (afterMatch && afterMatch[1].trim().length > 0) {
        return {
          itemText: trimmed.slice(0, parenEnd + 1).trim(),
          summary: afterMatch[1].trim(),
        };
      }
    }
  }

  // Fallback: if there is a sentence break ". " followed by a capitalized prose
  // sentence that is fairly long, treat it as trailing summary.
  const sentenceMatch = trimmed.match(/^(.{8,140}?)\.\s+([A-ZÁÉÍÓÚÑ][^\n]{20,})$/);
  if (sentenceMatch) {
    return {
      itemText: sentenceMatch[1].trim(),
      summary: sentenceMatch[2].trim(),
    };
  }

  // Fallback for missing period before trailing prose explanation (e.g.
  // "Participación y entrega de actividades durante el semestre El proyecto final se menciona...")
  const noPeriodMatch = trimmed.match(
    /^([^.\n]{10,90}?)\s+((?:El|La|Los|Las|En|Esta|Este|Esto|Aunque|Según|Se|No|Varios|Varias|Muchos|Muchas|Algunos|Algunas|Por|Su|Sus|A\s+pesar)\s+[a-záéíóúñ][\s\S]{35,})$/
  );
  if (noPeriodMatch) {
    return {
      itemText: noPeriodMatch[1].trim(),
      summary: noPeriodMatch[2].trim(),
    };
  }

  return { itemText: trimmed, summary: null };
}

export function parseExpectedEvaluation(
  raw: string | null | undefined
): { items: ExpectedEvalItem[]; summary: string | null } {
  if (!raw) return { items: [], summary: null };
  const trimmedRaw = raw.trim();
  // Fast path: v3.0-es structured JSON object (zero regex, deterministic)
  if (trimmedRaw.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmedRaw) as {
        components?: Array<{ name?: unknown; pct?: unknown; detail?: unknown }>;
        summary?: unknown;
      };
      if (parsed && Array.isArray(parsed.components)) {
        const items: ExpectedEvalItem[] = parsed.components
          .filter((c) => c && typeof c.name === 'string')
          .map((c) => ({
            percentage: c.pct != null ? `${Math.round(Number(c.pct))}%` : '',
            title: String(c.name).trim(),
            detail: typeof c.detail === 'string' ? c.detail.trim() : '',
          }));
        const summary =
          typeof parsed.summary === 'string' && parsed.summary.trim()
            ? parsed.summary.trim()
            : null;
        return { items, summary };
      }
    } catch {
      // Fall through to legacy text parser
    }
  }
  // Normalize HTML line breaks (<br>, <br/>, <br />) and &nbsp; from legacy LLM outputs
  const text = raw
    .replace(/\r\n/g, '\n')
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/&nbsp;/gi, ' ')
    .trim();
  if (!text) return { items: [], summary: null };

  const PCT_LINE_RE = /^[-•*]\s*(\d{1,3}(?:[.,]\d+)?\s*%)\s+(.+)$|^(\d{1,3}(?:[.,]\d+)?\s*%)\s+(.+)$/;
  const LABEL_PCT_LINE_RE = /^[-•*]?\s*([^:%\n]{2,60}?)\s*[:—–-]\s*(\d{1,3}(?:[.,]\d+)?\s*%)\s*(.*)$/;

  // Case 1: Newline-separated breakdown (most common in latest AI output)
  if (text.includes('\n')) {
    const lines = text.split('\n');
    const items: ExpectedEvalItem[] = [];
    const summaryParts: string[] = [];
    let inSummary = false;

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        if (items.length > 0) inSummary = true;
        continue;
      }

      if (!inSummary) {
        const pctMatch = line.match(PCT_LINE_RE);
        if (pctMatch) {
          const percentage = (pctMatch[1] || pctMatch[3]).replace(/\s+/g, '');
          const body = pctMatch[2] || pctMatch[4];
          const { title, detail } = splitItemTitleAndDetail(body);
          items.push({ percentage, title: title || body.trim(), detail });
          continue;
        }
        const labelMatch = line.match(LABEL_PCT_LINE_RE);
        if (labelMatch) {
          const percentage = labelMatch[2].replace(/\s+/g, '');
          const title = labelMatch[1].trim();
          const detail = (labelMatch[3] || '').trim().replace(/^[()—–:\s-]+|[()]+$/g, '');
          items.push({ percentage, title, detail });
          continue;
        }
      }

      if (items.length > 0) {
        inSummary = true;
      }
      summaryParts.push(line);
    }

    if (items.length > 0) {
      return {
        items,
        summary: summaryParts.length > 0 ? summaryParts.join(' ').trim() : null,
      };
    }
  }

  // Case 2: Inline single or multi-percentage text
  const INLINE_PCT_RE = /(\d{1,3}(?:[.,]\d+)?\s*%)\s+/g;
  const PROSE_BEFORE_PCT_RE =
    /(?:\b(?:el|la|los|las|un|una|del|al|de|en|con|por|para|hasta|casi|aproximadamente|menos\s+del?|más\s+del?))$/i;
  const matches: Array<{ index: number; end: number; pct: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = INLINE_PCT_RE.exec(text)) !== null) {
    const afterChar = text[m.index + m[0].length] ?? '';
    const pctNum = parseFloat(m[1].replace(',', '.'));
    if (!Number.isFinite(pctNum) || pctNum <= 0 || pctNum > 100) continue;

    if (matches.length > 0) {
      // Skip percentages embedded inside parenthetical remarks
      const before = text.slice(matches[matches.length - 1].end, m.index);
      const openParens = (before.match(/\(/g) ?? []).length;
      const closeParens = (before.match(/\)/g) ?? []).length;
      if (openParens > closeParens) continue;

      const trimmedBefore = before.trimEnd();
      const atBoundary =
        trimmedBefore.endsWith('.') ||
        trimmedBefore.endsWith(';') ||
        trimmedBefore.endsWith(')') ||
        trimmedBefore.endsWith(',');
      // Also allow space-separated items when the text after % starts with a Capital letter
      // and the preceding token is NOT a prose preposition/article like "el 100%".
      const startsCapital = /^[A-ZÁÉÍÓÚÑ]/.test(afterChar);
      const isProsePrefix = PROSE_BEFORE_PCT_RE.test(trimmedBefore);
      if (!atBoundary && !(startsCapital && !isProsePrefix && trimmedBefore.length >= 4)) {
        continue;
      }
    } else if (m.index > 0) {
      // Allow a short intro before the first percentage; ignore prose-only %
      const prefix = text.slice(0, m.index).trim();
      if (prefix.length > 0 && !prefix.endsWith(':') && !prefix.endsWith('.') && !prefix.endsWith(';')) {
        continue;
      }
    }
    matches.push({ index: m.index, end: m.index + m[0].length, pct: m[1].replace(/\s+/g, '') });
  }

  if (matches.length > 0) {
    const items: ExpectedEvalItem[] = [];
    let leadingSummary: string | null = null;
    if (matches[0].index > 0) {
      const lead = text.slice(0, matches[0].index).trim();
      if (lead) leadingSummary = lead;
    }

    let trailingSummary: string | null = null;
    for (let i = 0; i < matches.length; i += 1) {
      const curr = matches[i];
      const nextStart = i + 1 < matches.length ? matches[i + 1].index : text.length;
      let segment = text.slice(curr.end, nextStart).trim();

      if (i === matches.length - 1) {
        const split = splitTrailingSummary(segment);
        segment = split.itemText;
        trailingSummary = split.summary;
      }

      segment = segment.replace(/[.,;:\s]+$/, '');

      const { title, detail } = splitItemTitleAndDetail(segment);
      if (title || detail) {
        items.push({ percentage: curr.pct, title: title || segment, detail });
      }
    }

    const combinedSummary = [leadingSummary, trailingSummary].filter(Boolean).join(' ').trim();
    if (items.length > 0) {
      return { items, summary: combinedSummary || null };
    }
  }

  // Case 3: Plain prose with no structured percentages
  return { items: [], summary: text };
}

/** bit 0 = Lun (0) .. bit 5 = Sáb (5) */
export function dayMaskToDays(dayMask: number): number[] {
  const days: number[] = [];
  for (let d = 0; d < 6; d += 1) {
    if ((dayMask & (1 << d)) !== 0) {
      days.push(d);
    }
  }
  return days;
}

export function daysToDayMask(days: readonly number[]): number {
  let mask = 0;
  for (const d of days) {
    if (d >= 0 && d <= 5) {
      mask |= 1 << d;
    }
  }
  return mask;
}

export type QuotaStatus = 'open' | 'warn' | 'full' | 'unknown';

export function getQuotaStatus(
  seatsLeft: number | null | undefined,
  totalSeats: number | null | undefined
): QuotaStatus {
  if (seatsLeft === null || seatsLeft === undefined) return 'unknown';
  if (seatsLeft <= 5) return 'full';
  if (totalSeats && totalSeats > 0) {
    const ratio = seatsLeft / totalSeats;
    if (ratio <= 0.3) return 'warn';
    return 'open';
  }
  return seatsLeft > 5 ? 'open' : 'full';
}

export function formatScore(score: number | null | undefined): string {
  if (score === null || score === undefined || !Number.isFinite(score)) {
    return '—';
  }
  return score.toFixed(1);
}

const ACADEMIC_TITLE_PREFIXES = new Set([
  'DR',
  'DRA',
  'ING',
  'MTRO',
  'MTRA',
  'LIC',
  'PROF',
  'PROFR',
  'PROFA',
  'ARQ',
  'FIS',
  'MAT',
  'BIOL',
  'PSIC',
  'QFB',
  'MC',
  'ME',
  'MI',
  'MS',
  'MSC',
  'PHD',
  'C',
]);

function toTitleCaseWord(word: string): string {
  if (!word) return word;
  const lower = word.toLocaleLowerCase('es-MX');
  return lower.charAt(0).toLocaleUpperCase('es-MX') + lower.slice(1);
}

/**
 * Returns strictly the first 2 given/family tokens of an instructor's name
 * in clean Title Case, skipping leading academic prefixes (e.g. "DR.", "M.E.").
 */
export function formatShortInstructorName(fullName: string | null | undefined): string {
  if (!fullName) return '';
  const tokens = fullName
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return '';

  let startIdx = 0;
  while (startIdx < tokens.length - 1) {
    const normalized = tokens[startIdx].replace(/\./g, '').toUpperCase();
    if (ACADEMIC_TITLE_PREFIXES.has(normalized)) {
      startIdx += 1;
    } else {
      break;
    }
  }

  return tokens
    .slice(startIdx, startIdx + 2)
    .map(toTitleCaseWord)
    .join(' ');
}

const SPANISH_SMALL_WORDS = new Set([
  'de',
  'del',
  'la',
  'las',
  'el',
  'los',
  'y',
  'e',
  'o',
  'u',
  'a',
  'en',
  'al',
  'con',
  'para',
  'por',
]);

const ROMAN_NUMERALS = new Set(['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X']);

/**
 * Formats an ALL-CAPS Spanish subject name into readable Title Case
 * while preserving small prepositions and Roman numerals (e.g. "II").
 * Lowercase letters are ~25% narrower than ALL CAPS, allowing whole-word wrap
 * on narrow mobile columns without mid-word breaks.
 */
export function formatSubjectTitle(name: string | null | undefined): string {
  if (!name) return '';
  const tokens = name.trim().split(/\s+/).filter(Boolean);
  return tokens
    .map((token, idx) => {
      const upper = token.toUpperCase();
      if (ROMAN_NUMERALS.has(upper)) return upper;
      if (token.startsWith('(') || token.endsWith(')')) {
        return token;
      }
      const lower = token.toLocaleLowerCase('es-MX');
      if (idx > 0 && SPANISH_SMALL_WORDS.has(lower)) {
        return lower;
      }
      return lower.charAt(0).toLocaleUpperCase('es-MX') + lower.slice(1);
    })
    .join(' ');
}

/**
 * Formats a full instructor name into clean Title Case, stripping only leading
 * academic prefixes (e.g. "DR.", "M.E.", "ING.").
 */
export function formatFullInstructorName(fullName: string | null | undefined): string {
  if (!fullName) return '';
  const tokens = fullName.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return '';

  let startIdx = 0;
  while (startIdx < tokens.length - 1) {
    const normalized = tokens[startIdx].replace(/\./g, '').toUpperCase();
    if (ACADEMIC_TITLE_PREFIXES.has(normalized)) {
      startIdx += 1;
    } else {
      break;
    }
  }

  return tokens
    .slice(startIdx)
    .map(toTitleCaseWord)
    .join(' ');
}

export function isStandalonePWA(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    nav.standalone === true
  );
}
