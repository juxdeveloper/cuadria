/**
 * Invite-only whitelist gate for:
 *   Facultad de Ingeniería (fingenieria)
 *   Ingeniería en Computación — Plan 2023 (2223, 4299, 4300, 4301) — 4° semestre
 *
 * Anyone attempting to preload OR manually add any of these 6 subjects must be
 * signed in with a whitelisted Google email.
 */

export const INVITE_INSTAGRAM_URL = 'https://instagram.com/juxdeveloper';
export const INVITE_INSTAGRAM_HANDLE = '@juxdeveloper';

const DEFAULT_WHITELIST_EMAILS = ['juxdeveloper@gmail.com'];

export const RESTRICTED_FI_COMP_2023_PLAN_CODES = new Set([
  '2223',
  '4299',
  '4300',
  '4301',
]);

// Exact DB subject IDs for FI Ingeniería en Computación (Plan 2023) — Semestre 4
export const RESTRICTED_FI_COMP_2023_SEM4_IDS = new Set([
  '1305', // 119  ESTRUCTURAS DISCRETAS
  '1802', // 1414 ELECTRICIDAD Y MAGNETISMO
  '1819', // 6414 LABORATORIO DE ELECTRICIDAD Y MAGNETISMO
  '1847', // 1424 MATEMATICAS AVANZADAS
  '1859', // 1433 ANALISIS NUMERICO
  '1996', // 1445 FUNDAMENTOS DE ESTADISTICA
]);

// Exact subject codes (defensive secondary match)
export const RESTRICTED_FI_COMP_2023_SEM4_CODES = new Set([
  '119',
  '0119',
  '1414',
  '6414',
  '1424',
  '1433',
  '1445',
]);

// Normalized uppercase names (defensive tertiary match)
export const RESTRICTED_FI_COMP_2023_SEM4_NAMES = new Set([
  'ESTRUCTURAS DISCRETAS',
  'ELECTRICIDAD Y MAGNETISMO',
  'LABORATORIO DE ELECTRICIDAD Y MAGNETISMO',
  'MATEMATICAS AVANZADAS',
  'ANALISIS NUMERICO',
  'FUNDAMENTOS DE ESTADISTICA',
]);

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function getSem4WhitelistEmails(): string[] {
  const fromEnv =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_SEM4_WHITELIST_EMAILS
      ? String(import.meta.env.VITE_SEM4_WHITELIST_EMAILS)
          .split(',')
          .map(normalizeEmail)
          .filter(Boolean)
      : [];
  return Array.from(new Set([...DEFAULT_WHITELIST_EMAILS.map(normalizeEmail), ...fromEnv]));
}

export function isEmailWhitelisted(email?: string | null): boolean {
  if (!email) return false;
  const normalized = normalizeEmail(email);
  return getSem4WhitelistEmails().includes(normalized);
}

export function isRestrictedSubject(
  schoolSlug: string | null | undefined,
  subject: {
    id?: string | number | null;
    subject_code?: string | null;
    code?: string | null;
    name?: string | null;
  }
): boolean {
  if (schoolSlug !== 'fingenieria') return false;

  if (subject.id !== undefined && subject.id !== null) {
    if (RESTRICTED_FI_COMP_2023_SEM4_IDS.has(String(subject.id).trim())) {
      return true;
    }
  }

  const rawCode = String(subject.subject_code ?? subject.code ?? '').trim();
  if (rawCode && RESTRICTED_FI_COMP_2023_SEM4_CODES.has(rawCode)) {
    return true;
  }

  if (subject.name) {
    const norm = normalizeText(subject.name);
    if (RESTRICTED_FI_COMP_2023_SEM4_NAMES.has(norm)) {
      return true;
    }
  }

  return false;
}

export function isRestrictedAcademicSelection(
  schoolSlug: string | null | undefined,
  planCode: string | null | undefined,
  planName: string | null | undefined,
  semester: number | null | undefined
): boolean {
  if (schoolSlug !== 'fingenieria') return false;
  if (semester !== 4) return false;
  if (planCode && RESTRICTED_FI_COMP_2023_PLAN_CODES.has(planCode.trim())) {
    return true;
  }
  if (planName) {
    const norm = normalizeText(planName);
    if (norm.includes('COMPUTACION') && norm.includes('2023')) {
      return true;
    }
  }
  return false;
}
