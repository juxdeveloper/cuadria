import React from 'react';
import {
  Atom,
  BookOpen,
  Compass,
  DraftingCompass,
  GraduationCap,
  HeartHandshake,
  Landmark,
  Library,
} from 'lucide-react';

export interface FacultyIconProps {
  slug?: string | null;
  className?: string;
  strokeWidth?: number;
}

const SHORT_LABELS: Record<string, string> = {
  fingenieria: 'FI',
  fciencias: 'FC',
  fsocial: 'ENTS',
  ffilosofia: 'FFyL',
  fpoliticas: 'FCPyS',
  fes_acatlan: 'FES Acatlán',
  fes_aragon: 'FES Aragón',
};

export function getFacultyShortLabel(slug?: string | null): string {
  if (!slug) return 'UNAM';
  return SHORT_LABELS[slug] ?? slug.slice(0, 6).toUpperCase();
}

export const FacultyIcon: React.FC<FacultyIconProps> = ({
  slug,
  className,
  strokeWidth = 1.5,
}) => {
  switch (slug) {
    case 'fingenieria':
      return <DraftingCompass className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'fciencias':
      return <Atom className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'fsocial':
      return <HeartHandshake className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'ffilosofia':
      return <BookOpen className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'fpoliticas':
      return <Landmark className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'fes_acatlan':
      return <Library className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'fes_aragon':
      return <Compass className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    default:
      return <GraduationCap className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
  }
};
