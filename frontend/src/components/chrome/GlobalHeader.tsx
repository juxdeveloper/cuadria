import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  Bookmark,
  CalendarRange,
  Check,
  Cloud,
  CloudOff,
  Heart,
  LogOut,
  RefreshCw,
  Users,
  WifiOff,
} from 'lucide-react';
import { toast } from 'sonner';
import type { SyncStatus } from '../../types/schema';
import { CuadriaLogo } from '../ui/CuadriaLogo';
import { FacultyIcon, getFacultyShortLabel } from '../ui/FacultyIcon';
import { InstallAppButton } from '../ui/InstallAppButton';
import { cn } from '../../lib/utils';

export interface HeaderUser {
  displayName?: string | null;
  email?: string | null;
  photoURL?: string | null;
}

export interface GlobalHeaderProps {
  /** 'app' shows nav tabs, school chip & user menu; 'landing' shows credits + CTA; 'public' shows minimal chrome. */
  variant?: 'app' | 'landing' | 'public';
  /** Current authenticated user (optional). */
  user?: HeaderUser | null;
  /** Active UNAM faculty slug (renders faculty-specific icon). */
  activeSchoolSlug?: string | null;
  /** Display name or short name of the active UNAM faculty/school. */
  activeSchoolName?: string;
  /** Optional career/semester summary line shown in avatar dropdown. */
  academicSummary?: string;
  /** Whether the user's offline sync is connected. */
  isOnline?: boolean;
  /** Explicit cloud sync status badge displayed on the avatar corner. */
  syncStatus?: SyncStatus;
  /** Whether the landing page has scrolled past the hero. */
  scrolled?: boolean;
  /** Hide the header's own logo (used when an external scroll-linked logo docks into logoSlotRef). */
  hideLogo?: boolean;
  /** Optional ref attached to the centered logo slot for scroll-linked coordinate measurement. */
  logoSlotRef?: React.RefObject<HTMLDivElement | null>;
  /** Show the persistent PWA install button to the right of the header logo (smooth fade). */
  showInstallButton?: boolean;
  /** Optional override when user clicks the faculty selector (defaults to navigating to /app/generador/facultad). */
  onOpenSchoolSwitcher?: () => void;
  /** Called when user clicks "Cerrar sesión". */
  onLogout?: () => void;
  /** Called when user clicks "Entrar a Cuadria" on landing. */
  onEnterApp?: () => void;
  /** Optional handler when user clicks "Créditos" on landing (scrolls to section instead of navigating). */
  onCreditsClick?: () => void;
}

const APP_TABS = [
  { to: '/app/generador', label: 'Generador', icon: CalendarRange },
  { to: '/app/catalogo', label: 'Catálogo', icon: Users },
  { to: '/app/colecciones', label: 'Colecciones', icon: Bookmark },
] as const;

export const GlobalHeader: React.FC<GlobalHeaderProps> = ({
  variant = 'app',
  user,
  activeSchoolSlug,
  activeSchoolName,
  academicSummary,
  isOnline = true,
  syncStatus,
  scrolled = false,
  hideLogo = false,
  logoSlotRef,
  showInstallButton = false,
  onOpenSchoolSwitcher,
  onLogout,
  onEnterApp,
  onCreditsClick,
}) => {
  const location = useLocation();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [showSyncedBadge, setShowSyncedBadge] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const prevStatusRef = useRef<SyncStatus>('idle');
  const lastTabEntryRef = useRef<Record<string, { pathname: string; state?: unknown }>>({});

  // Remember last visited route + state under each main tab for seamless Android-like switching
  useEffect(() => {
    const p = location.pathname;
    if (p.startsWith('/app/generador')) {
      lastTabEntryRef.current['/app/generador'] = { pathname: p, state: location.state };
    } else if (p.startsWith('/app/profesor/')) {
      const fromResults = Boolean((location.state as { fromResults?: boolean } | null)?.fromResults);
      if (fromResults) {
        lastTabEntryRef.current['/app/generador'] = { pathname: p, state: location.state };
      } else {
        lastTabEntryRef.current['/app/catalogo'] = { pathname: p, state: location.state };
      }
    } else if (p.startsWith('/app/catalogo')) {
      lastTabEntryRef.current['/app/catalogo'] = { pathname: p, state: location.state };
    } else if (p.startsWith('/app/colecciones')) {
      lastTabEntryRef.current['/app/colecciones'] = { pathname: p, state: location.state };
    }
  }, [location.pathname, location.state]);

  const effectiveSyncStatus: SyncStatus =
    syncStatus ?? (isOnline ? 'idle' : 'offline');

  // Toast once on transition to offline + show green Check for ~5s on 'synced'
  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = effectiveSyncStatus;

    if (effectiveSyncStatus === 'offline' && prev !== 'offline') {
      toast.warning('Se requiere conexión Wi-Fi para sincronizar tu perfil');
    }

    if (effectiveSyncStatus === 'synced') {
      setShowSyncedBadge(true);
      const timer = setTimeout(() => {
        setShowSyncedBadge(false);
      }, 5000);
      return () => clearTimeout(timer);
    }

    setShowSyncedBadge(false);
  }, [effectiveSyncStatus]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, []);

  const userInitial = (user?.displayName || user?.email || 'U')
    .trim()
    .charAt(0)
    .toUpperCase();

  const resolvedSchoolLabel =
    activeSchoolName || getFacultyShortLabel(activeSchoolSlug);

  const handleFacultyClick = () => {
    if (onOpenSchoolSwitcher) {
      onOpenSchoolSwitcher();
    } else {
      navigate('/app/generador/facultad');
    }
  };

  const isTabActive = (to: string): boolean => {
    if (location.pathname.startsWith('/app/profesor/')) {
      const fromResults = Boolean((location.state as { fromResults?: boolean } | null)?.fromResults);
      return fromResults ? to === '/app/generador' : to === '/app/catalogo';
    }
    if (to === '/app/colecciones') {
      return (
        location.pathname.startsWith('/app/colecciones') ||
        location.pathname.startsWith('/app/guardados')
      );
    }
    return location.pathname.startsWith(to);
  };

  const showHeaderLogo = !hideLogo && (variant !== 'landing' || scrolled);

  const renderSyncBadge = () => {
    if (effectiveSyncStatus === 'syncing') {
      return (
        <span
          aria-label="Sincronizando perfil"
          title="Sincronizando perfil"
          className="absolute -right-0.5 -bottom-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full border border-[var(--bg-canvas)] bg-[var(--bg-elevated)] text-[var(--accent-gold)]"
        >
          <RefreshCw className="h-2.5 w-2.5 animate-spin" strokeWidth={2} />
        </span>
      );
    }
    if (effectiveSyncStatus === 'offline') {
      return (
        <span
          aria-label="Sin conexión Wi-Fi"
          title="Se requiere conexión Wi-Fi para sincronizar tu perfil"
          className="absolute -right-0.5 -bottom-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full border border-[var(--bg-canvas)] bg-[var(--bg-elevated)] text-[var(--status-warn)]"
        >
          <WifiOff className="h-2.5 w-2.5" strokeWidth={2} />
        </span>
      );
    }
    if (effectiveSyncStatus === 'synced' && showSyncedBadge) {
      return (
        <span
          aria-label="Perfil sincronizado"
          title="Perfil sincronizado"
          className="absolute -right-0.5 -bottom-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full border border-[var(--bg-canvas)] bg-[var(--status-open)] text-[#18181b]"
        >
          <Check className="h-2.5 w-2.5" strokeWidth={2.5} />
        </span>
      );
    }
    return null;
  };

  return (
    <header
      className={cn(
        'z-40 w-full transition-colors',
        variant === 'landing'
          ? 'fixed top-0 right-0 left-0 h-[56px] border-b'
          : 'sticky top-0 border-b-0 md:border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)]',
        variant === 'landing' && !scrolled
          ? 'border-transparent bg-transparent'
          : 'md:border-[var(--border-hairline)] bg-[var(--bg-canvas)]'
      )}
    >
      <div className="mx-auto grid h-[52px] max-w-[1440px] grid-cols-3 items-center px-3 sm:px-5 md:h-[56px]">
        {/* Left slot */}
        <div className="flex items-center justify-start gap-1">
          {variant === 'app' && (
            <>
              {/* Mobile-only top-left PWA install button (occupies empty space until installed) */}
              <div className="md:hidden">
                <InstallAppButton variant="header" />
              </div>

              {/* Desktop 3 hairline tabs with icons */}
              <nav
                aria-label="Navegación principal"
                className="hidden h-[56px] items-center gap-1 md:flex"
              >
                {APP_TABS.map(({ to, label, icon: Icon }) => {
                  const active = isTabActive(to);
                  const savedEntry = lastTabEntryRef.current[to];
                  const isAlreadyOnOptions = location.pathname === '/app/generador/opciones';
                  const targetTo =
                    active && to === '/app/generador'
                      ? '/app/generador/opciones'
                      : active
                        ? to
                        : savedEntry?.pathname || to;
                  const targetState = active ? undefined : savedEntry?.state;
                  return (
                    <Link
                      key={to}
                      to={targetTo}
                      state={targetState}
                      onClick={(e) => {
                        if (active && to === '/app/generador' && isAlreadyOnOptions) {
                          e.preventDefault();
                        }
                      }}
                      className={cn(
                        'relative inline-flex h-full items-center gap-1.5 px-3 text-sm font-medium whitespace-nowrap',
                        active
                          ? 'text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      )}
                    >
                      <Icon
                        className={cn(
                          'h-4 w-4 shrink-0',
                          active ? 'text-[var(--accent-gold)]' : 'text-[var(--text-muted)]'
                        )}
                        strokeWidth={1.5}
                      />
                      <span>{label}</span>
                      {active && (
                        <span
                          aria-hidden="true"
                          className="absolute right-3 bottom-0 left-3 h-[2px] bg-[var(--accent-gold)]"
                        />
                      )}
                    </Link>
                  );
                })}
              </nav>
            </>
          )}

          {variant === 'public' && (
            <Link
              to="/welcome"
              className="text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              ← Inicio
            </Link>
          )}
        </div>

        {/* Center slot: Logo + Cuadria (NO slogan) + optional Install button to its right */}
        <div className="flex items-center justify-center">
          <div className="relative inline-flex items-center justify-center">
            <div
              ref={logoSlotRef}
              className="inline-flex min-h-[28px] min-w-[100px] items-center justify-center"
            >
              {!hideLogo && (
                <Link
                  to="/welcome"
                  aria-label="Cuadria inicio"
                  className={cn(
                    'inline-flex items-center transition-opacity duration-200',
                    showHeaderLogo ? 'opacity-100' : 'pointer-events-none opacity-0'
                  )}
                >
                  <CuadriaLogo size="sm" />
                </Link>
              )}
            </div>

            <AnimatePresence>
              {(showInstallButton || variant === 'app') && (
                <motion.div
                  key="header-install-btn"
                  initial={{ opacity: 0, x: -6, scale: 0.94 }}
                  animate={{ opacity: 1, x: 0, scale: 1 }}
                  exit={{ opacity: 0, x: -6, scale: 0.94 }}
                  transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
                  className={cn(
                    'absolute left-full ml-2.5 items-center',
                    variant === 'app' ? 'hidden md:inline-flex' : 'hidden sm:inline-flex'
                  )}
                >
                  <InstallAppButton variant="header" />
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        {/* Right slot */}
        <div className="flex items-center justify-end gap-2">
          {variant === 'app' && (
            <>
              {/* Faculty selector chip (normal rounded-lg button, left of avatar) */}
              <button
                type="button"
                onClick={handleFacultyClick}
                className="inline-flex h-9 max-w-[120px] cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent-gold)] hover:bg-[var(--bg-elevated)] md:max-w-none md:px-3"
                title="Cambiar facultad"
                aria-label={`Cambiar facultad (${resolvedSchoolLabel})`}
              >
                <FacultyIcon
                  slug={activeSchoolSlug}
                  className="h-3.5 w-3.5 shrink-0 text-[var(--accent-gold)]"
                  strokeWidth={1.5}
                />
                <span className="truncate md:max-w-[140px]">{resolvedSchoolLabel}</span>
              </button>

              {/* User avatar with cloud sync status badge */}
              <div className="relative" ref={menuRef}>
                <button
                  type="button"
                  onClick={() => setMenuOpen((prev) => !prev)}
                  aria-expanded={menuOpen}
                  aria-haspopup="menu"
                  aria-label="Menú de cuenta"
                  className="relative inline-flex h-9 w-9 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-gold)]"
                >
                  <span className="flex h-full w-full items-center justify-center overflow-hidden rounded-full">
                    {user?.photoURL ? (
                      <img
                        src={user.photoURL}
                        alt={user.displayName || 'Usuario'}
                        className="h-full w-full object-cover"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <span>{userInitial}</span>
                    )}
                  </span>
                  {renderSyncBadge()}
                </button>

                {menuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 mt-2 w-64 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-1.5"
                  >
                    <div className="border-b border-[var(--border-hairline)] px-3 py-2.5">
                      <p className="truncate text-sm font-medium text-[var(--text-primary)]">
                        {user?.displayName || 'Estudiante UNAM'}
                      </p>
                      {user?.email && (
                        <p className="truncate text-xs text-[var(--text-muted)]">{user.email}</p>
                      )}
                      {academicSummary && (
                        <p className="mt-1 truncate text-xs text-[var(--text-secondary)]">
                          {academicSummary}
                        </p>
                      )}
                      <div className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                        {effectiveSyncStatus === 'offline' ? (
                          <>
                            <CloudOff className="h-3.5 w-3.5 text-[var(--status-warn)]" strokeWidth={1.5} />
                            <span>Sin conexión Wi-Fi</span>
                          </>
                        ) : effectiveSyncStatus === 'syncing' ? (
                          <>
                            <RefreshCw className="h-3.5 w-3.5 animate-spin text-[var(--accent-gold)]" strokeWidth={1.5} />
                            <span>Sincronizando perfil…</span>
                          </>
                        ) : (
                          <>
                            <Cloud className="h-3.5 w-3.5 text-[var(--status-open)]" strokeWidth={1.5} />
                            <span>Perfil sincronizado</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="py-1">
                      <Link
                        to="/creditos"
                        role="menuitem"
                        onClick={() => setMenuOpen(false)}
                        className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                      >
                        <Users className="h-4 w-4" strokeWidth={1.5} />
                        <span>Créditos</span>
                      </Link>
                      <a
                        href="https://ko-fi.com/juxdeveloper"
                        target="_blank"
                        rel="noopener noreferrer"
                        role="menuitem"
                        onClick={() => setMenuOpen(false)}
                        className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--accent-gold)]"
                      >
                        <Heart className="h-4 w-4" strokeWidth={1.5} />
                        <span>Apoyar en Ko-fi</span>
                      </a>
                    </div>

                    {onLogout && (
                      <div className="border-t border-[var(--border-hairline)] pt-1">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMenuOpen(false);
                            onLogout();
                          }}
                          className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--status-conflict)]"
                        >
                          <LogOut className="h-4 w-4" strokeWidth={1.5} />
                          <span>Cerrar sesión</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}

          {(variant === 'landing' || variant === 'public') && (
            <div className="flex items-center gap-3">
              {onCreditsClick ? (
                <button
                  type="button"
                  onClick={onCreditsClick}
                  className="hidden cursor-pointer text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] sm:inline-block"
                >
                  Créditos
                </button>
              ) : (
                <Link
                  to="/creditos"
                  className="hidden text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] sm:inline-block"
                >
                  Créditos
                </Link>
              )}
              {onEnterApp ? (
                <button
                  type="button"
                  onClick={onEnterApp}
                  className={cn(
                    'inline-flex h-9 items-center rounded-lg bg-[var(--accent-ivory)] px-3.5 text-xs font-semibold whitespace-nowrap text-[var(--text-on-ivory)] hover:opacity-90 sm:text-sm',
                    variant === 'landing' &&
                      !scrolled &&
                      'pointer-events-none opacity-0 sm:pointer-events-auto sm:opacity-100'
                  )}
                >
                  Entrar a Cuadria
                </button>
              ) : (
                <Link
                  to="/login"
                  className="inline-flex h-9 items-center rounded-lg bg-[var(--accent-ivory)] px-3.5 text-xs font-semibold whitespace-nowrap text-[var(--text-on-ivory)] hover:opacity-90 sm:text-sm"
                >
                  Entrar a Cuadria
                </Link>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Mobile navigation moved to bottom Instagram/TikTok-style capsule (<MobileBottomNav />) */}
    </header>
  );
};

export interface MobileBottomNavProps {
  cuadrixOpen?: boolean;
  onOpenCuadrix?: () => void;
}

/**
 * Mobile-only bottom navigation bar rendered as a compact centered rounded
 * 4-button capsule (Generador, Catálogo, Colecciones, Cuadrix), keeping desktop untouched.
 */
export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  cuadrixOpen = false,
  onOpenCuadrix,
}) => {
  const location = useLocation();
  const lastTabEntryRef = useRef<Record<string, { pathname: string; state?: unknown }>>({});

  useEffect(() => {
    const p = location.pathname;
    if (p.startsWith('/app/generador')) {
      lastTabEntryRef.current['/app/generador'] = { pathname: p, state: location.state };
    } else if (p.startsWith('/app/profesor/')) {
      const fromResults = Boolean(
        (location.state as { fromResults?: boolean } | null)?.fromResults
      );
      if (fromResults) {
        lastTabEntryRef.current['/app/generador'] = { pathname: p, state: location.state };
      } else {
        lastTabEntryRef.current['/app/catalogo'] = { pathname: p, state: location.state };
      }
    } else if (p.startsWith('/app/catalogo')) {
      lastTabEntryRef.current['/app/catalogo'] = { pathname: p, state: location.state };
    } else if (p.startsWith('/app/colecciones')) {
      lastTabEntryRef.current['/app/colecciones'] = { pathname: p, state: location.state };
    }
  }, [location.pathname, location.state]);

  const isTabActive = (to: string): boolean => {
    if (location.pathname.startsWith('/app/profesor/')) {
      const fromResults = Boolean(
        (location.state as { fromResults?: boolean } | null)?.fromResults
      );
      return fromResults ? to === '/app/generador' : to === '/app/catalogo';
    }
    if (to === '/app/colecciones') {
      return (
        location.pathname.startsWith('/app/colecciones') ||
        location.pathname.startsWith('/app/guardados')
      );
    }
    return location.pathname.startsWith(to);
  };

  return (
    <div className="md:hidden shrink-0 w-full flex justify-center bg-[var(--bg-canvas)] px-3 pt-1 pb-[calc(0.5rem+env(safe-area-inset-bottom))] z-40">
      <nav
        aria-label="Navegación principal móvil"
        className="inline-flex w-full max-w-[360px] items-stretch justify-between rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-1 shadow-lg shadow-black/35"
      >
        {APP_TABS.map(({ to, label, icon: Icon }) => {
          const active = !cuadrixOpen && isTabActive(to);
          const savedEntry = lastTabEntryRef.current[to];
          const isAlreadyOnOptions = location.pathname === '/app/generador/opciones';
          const targetTo =
            active && to === '/app/generador'
              ? '/app/generador/opciones'
              : active
                ? to
                : savedEntry?.pathname || to;
          const targetState = active ? undefined : savedEntry?.state;
          return (
            <Link
              key={to}
              to={targetTo}
              state={targetState}
              onClick={(e) => {
                if (active && to === '/app/generador' && isAlreadyOnOptions) {
                  e.preventDefault();
                }
              }}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'relative flex flex-1 flex-col items-center justify-center gap-0.5 rounded-xl px-1.5 py-1.5 transition-colors active:scale-95',
                active
                  ? 'bg-[var(--accent-gold-muted)] text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
              )}
            >
              <Icon
                className={cn(
                  'h-[19px] w-[19px] shrink-0 transition-colors',
                  active ? 'text-[var(--accent-gold)]' : 'text-[var(--text-muted)]'
                )}
                strokeWidth={active ? 2 : 1.6}
              />
              <span
                className={cn(
                  'text-[10px] leading-tight tracking-tight whitespace-nowrap',
                  active ? 'font-semibold text-[var(--text-primary)]' : 'font-medium'
                )}
              >
                {label}
              </span>
            </Link>
          );
        })}

        {onOpenCuadrix && (
          <button
            type="button"
            onClick={onOpenCuadrix}
            aria-label="Abrir asistente Cuadrix"
            aria-pressed={cuadrixOpen}
            className={cn(
              'relative flex flex-[1.12] flex-col items-center justify-center gap-0 rounded-xl px-1.5 py-0.5 transition-all active:scale-95 cursor-pointer border',
              cuadrixOpen
                ? 'border-[var(--cuadrix-orange-edge)] bg-[rgba(255,169,77,0.22)] shadow-[0_0_12px_rgba(255,169,77,0.28)]'
                : 'border-[var(--cuadrix-orange-edge)]/45 bg-[rgba(255,169,77,0.11)] hover:border-[var(--cuadrix-orange-edge)]/80 hover:bg-[rgba(255,169,77,0.18)]'
            )}
          >
            <svg viewBox="0 0 48 48" width="24" height="24" fill="none" aria-hidden="true" className="shrink-0">
              <polygon points="24,5 41,14 24,23 7,14" fill="rgba(255, 169, 77, 0.42)" stroke="var(--cuadrix-orange-edge)" strokeWidth="1.5" strokeLinejoin="round" />
              <polygon points="7,14 24,23 24,42 7,33" fill="rgba(255, 169, 77, 0.28)" stroke="var(--cuadrix-orange-edge)" strokeWidth="1.5" strokeLinejoin="round" />
              <polygon points="41,14 24,23 24,42 41,33" fill="rgba(255, 169, 77, 0.38)" stroke="var(--cuadrix-orange-edge)" strokeWidth="1.5" strokeLinejoin="round" />
              <rect x="13" y="16.5" width="22" height="19" rx="4" fill="rgba(255, 169, 77, 0.82)" stroke="var(--cuadrix-orange-edge)" strokeWidth="1.3" />
              <rect x="18.2" y="22.8" width="3.6" height="5.6" rx="1.8" fill="var(--cuadrix-eye)" />
              <rect x="26.2" y="22.8" width="3.6" height="5.6" rx="1.8" fill="var(--cuadrix-eye)" />
            </svg>
            <span className="text-[11px] font-bold leading-none tracking-tight whitespace-nowrap text-[var(--cuadrix-orange-edge)]">
              Cuadrix
            </span>
          </button>
        )}
      </nav>
    </div>
  );
};
