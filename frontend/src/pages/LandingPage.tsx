import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AnimatePresence,
  motion,
  useMotionValueEvent,
  useScroll,
  useTransform,
  type PanInfo,
} from 'motion/react';
import {
  ArrowRight,
  Bookmark,
  FileText,
  GalleryVerticalEnd,
  MessageSquareText,
  RefreshCw,
  Share2,
  Smartphone,
  UserCheck,
  WifiOff,
  type LucideIcon,
} from 'lucide-react';
import { GlobalHeader } from '../components/chrome/GlobalHeader';
import { GlobalFooter } from '../components/chrome/GlobalFooter';
import { CompactFooter } from '../components/chrome/CompactFooter';
import { CreditsSection } from '../components/chrome/CreditsSection';
import { CuadriaLogo } from '../components/ui/CuadriaLogo';
import { InstallAppButton } from '../components/ui/InstallAppButton';
import { usePwaInstall } from '../hooks/usePwaInstall';
import { useAppStore } from '../store/useAppStore';
import { cn } from '../lib/utils';

interface ShowroomSlide {
  id: string;
  title: string;
  caption: string;
  renderPreview: () => React.ReactNode;
}

const SLIDES: ShowroomSlide[] = [
  {
    id: 'reels',
    title: 'Generador Reels',
    caption: 'Explora cientos de combinaciones sin traslapes deslizando hacia abajo.',
    renderPreview: () => (
      <div className="flex h-full flex-col gap-2.5 p-4">
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-2 text-[11px]">
          <span className="font-display text-sm font-semibold text-[var(--text-primary)]">
            Opción #1 · 9.4
          </span>
          <span className="font-mono text-[10px] text-[var(--text-muted)]">Generador Reels</span>
        </div>
        <div className="grid flex-1 grid-cols-5 gap-1.5 text-[10px]">
          {['Lun', 'Mar', 'Mié', 'Jue', 'Vie'].map((d) => (
            <div key={d} className="text-center font-mono text-[var(--text-muted)]">
              {d}
            </div>
          ))}
          <div className="col-span-2 rounded-md bg-[var(--subject-1-ivory)] p-2 text-[var(--text-on-ivory)]">
            <div className="font-semibold">Cálculo III</div>
            <div className="opacity-75">07:00 a 09:00</div>
          </div>
          <div className="col-span-2 rounded-md bg-[var(--subject-2-sage)] p-2 text-[var(--text-on-ivory)]">
            <div className="font-semibold">Álgebra Lineal</div>
            <div className="opacity-75">07:00 a 09:00</div>
          </div>
          <div className="rounded-md bg-[var(--subject-3-slate)] p-2 text-[var(--text-on-ivory)]">
            <div className="font-semibold">Lab.</div>
          </div>
          <div className="col-span-3 rounded-md bg-[var(--subject-4-ochre)] p-2 text-[var(--text-on-ivory)]">
            <div className="font-semibold">Estructuras de Datos</div>
            <div className="opacity-75">09:00 a 11:00 · Grupo 2</div>
          </div>
          <div className="col-span-2 rounded-md bg-[var(--subject-7-sand)] p-2 text-[var(--text-on-ivory)]">
            <div className="font-semibold">Probabilidad</div>
            <div className="opacity-75">09:00 a 11:00</div>
          </div>
        </div>
      </div>
    ),
  },
  {
    id: 'quotas',
    title: 'Cupos en vivo',
    caption: 'Semáforo en tiempo real que descarta grupos llenos automáticamente.',
    renderPreview: () => (
      <div className="flex h-full flex-col justify-center gap-2.5 p-4">
        {[
          { group: 'Grupo 1104', subj: 'Cálculo Diferencial', seats: '24 / 30', color: 'var(--status-open)' },
          { group: 'Grupo 1112', subj: 'Álgebra Superior', seats: '7 / 30', color: 'var(--status-warn)' },
          { group: 'Grupo 1120', subj: 'Física General', seats: '2 / 30', color: 'var(--status-conflict)' },
        ].map((item) => (
          <div
            key={item.group}
            className="flex items-center justify-between rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2.5"
          >
            <div>
              <div className="text-xs font-medium text-[var(--text-primary)]">{item.subj}</div>
              <div className="font-mono text-[10px] text-[var(--text-muted)]">{item.group}</div>
            </div>
            <span
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] px-2.5 py-0.5 font-mono text-[11px]"
              style={{ color: item.color }}
            >
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: item.color }} />
              {item.seats}
            </span>
          </div>
        ))}
      </div>
    ),
  },
  {
    id: 'insights',
    title: 'Análisis IA & SEP',
    caption: 'Calidad, accesibilidad, evaluación esperada y cédula profesional verificada.',
    renderPreview: () => (
      <div className="flex h-full flex-col justify-center gap-3 p-4">
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-2.5">
          <div>
            <div className="font-display text-base font-semibold text-[var(--text-primary)]">
              Dr. Alejandro Morales
            </div>
            <div className="font-mono text-[10px] text-[var(--text-muted)]">Cédula SEP · 2014</div>
          </div>
          <span className="rounded-lg bg-[var(--accent-gold)] px-2.5 py-1 font-display text-lg font-semibold text-[var(--text-on-ivory)]">
            9.2
          </span>
        </div>
        <div className="grid grid-cols-2 gap-2 text-xs">
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5">
            <div className="text-[10px] text-[var(--text-muted)]">Calidad</div>
            <div className="font-display text-lg font-semibold text-[var(--text-primary)]">9.4</div>
          </div>
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5">
            <div className="text-[10px] text-[var(--text-muted)]">Accesibilidad</div>
            <div className="font-display text-lg font-semibold text-[var(--text-primary)]">8.8</div>
          </div>
        </div>
      </div>
    ),
  },
  {
    id: 'colecciones',
    title: 'Colecciones y PDF',
    caption: 'Organiza tus horarios favoritos en Colecciones y expórtalos en PDF listo para imprimir.',
    renderPreview: () => (
      <div className="flex h-full flex-col justify-center gap-2.5 p-4 text-xs">
        <div className="flex items-center justify-between rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2.5">
          <div className="flex items-center gap-2">
            <Bookmark className="h-4 w-4 text-[var(--accent-gold)]" strokeWidth={1.5} />
            <div>
              <div className="font-medium text-[var(--text-primary)]">Plan A · Matutino</div>
              <div className="font-mono text-[10px] text-[var(--text-muted)]">Colecciones · Opción #1</div>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[10px] text-[var(--text-primary)]">
            <FileText className="h-3 w-3 text-[var(--accent-gold)]" strokeWidth={1.5} />
            PDF
          </span>
        </div>
        <div className="flex items-center justify-between rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2.5">
          <div className="flex items-center gap-2">
            <Bookmark className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.5} />
            <div>
              <div className="font-medium text-[var(--text-primary)]">Plan B · Sin huecos</div>
              <div className="font-mono text-[10px] text-[var(--text-muted)]">Colecciones · Opción #4</div>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[10px] text-[var(--text-primary)]">
            <FileText className="h-3 w-3 text-[var(--accent-gold)]" strokeWidth={1.5} />
            PDF
          </span>
        </div>
      </div>
    ),
  },
  {
    id: 'offline',
    title: 'Offline y webapp',
    caption: 'Úsala sin conexión e instálala como webapp en tu teléfono o computadora.',
    renderPreview: () => (
      <div className="flex h-full flex-col items-center justify-center gap-2.5 p-4 text-center">
        <div className="flex items-center gap-2">
          <div className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)]">
            <WifiOff className="h-5 w-5 text-[var(--accent-gold)]" strokeWidth={1.5} />
          </div>
          <div className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)]">
            <Smartphone className="h-5 w-5 text-[var(--accent-gold)]" strokeWidth={1.5} />
          </div>
        </div>
        <div className="font-display text-lg font-semibold text-[var(--text-primary)]">
          Offline y lista como webapp
        </div>
        <p className="max-w-[240px] text-xs text-[var(--text-secondary)]">
          Instálala en tu pantalla de inicio y consulta tus horarios incluso sin internet.
        </p>
      </div>
    ),
  },
];

type FeatureAnimVariant = 'refresh' | 'analysis' | 'reels' | 'share' | 'chat' | 'app';

interface FeatureItem {
  icon: LucideIcon;
  title: string;
  description: string;
  anim: FeatureAnimVariant;
}

const FEATURES: FeatureItem[] = [
  {
    icon: RefreshCw,
    title: 'Información actualizada',
    description: 'Obtenemos la info más reciente directo de la UNAM.',
    anim: 'refresh',
  },
  {
    icon: UserCheck,
    title: 'Análisis detallado de profesores',
    description:
      'IA sobre todas las reseñas de misprofesores.com: evaluación aproximada, 10 pros y contras, trato y dificultad.',
    anim: 'analysis',
  },
  {
    icon: GalleryVerticalEnd,
    title: 'Generador estilo Reels',
    description: 'Genera tus mejores horarios y recórrelos deslizando de forma fácil y rápida.',
    anim: 'reels',
  },
  {
    icon: Share2,
    title: 'Guarda y comparte',
    description:
      'Consulta tu historial, guarda horarios o ajustes y compártelos con un link directo.',
    anim: 'share',
  },
  {
    icon: MessageSquareText,
    title: 'Cuadrix IA',
    description:
      'Pregunta por un profesor, compara horarios o resuelve dudas de lo que ves en pantalla.',
    anim: 'chat',
  },
  {
    icon: Smartphone,
    title: 'Rápido y Offline',
    description:
      'Instálala como app en tu teléfono o computadora y úsala sin internet al máximo rendimiento.',
    anim: 'app',
  },
];

const FEATURE_ICON_ANIMATIONS: Record<
  FeatureAnimVariant,
  { scale: number[]; rotate: number[]; y: number[] }
> = {
  refresh: { scale: [1, 1.12, 1.05], rotate: [0, 180, 180], y: [0, -1, 0] },
  analysis: { scale: [1, 0.94, 1.14, 1.06], rotate: [0, -6, 4, 0], y: [0, 0, -2, 0] },
  reels: { scale: [1, 1.12, 1.05], rotate: [0, -4, 0], y: [0, -4, -1] },
  share: { scale: [1, 1.15, 1.06], rotate: [0, 8, -3, 0], y: [0, -2, 0] },
  chat: { scale: [1, 1.16, 1.06], rotate: [0, -6, 4, 0], y: [0, -2, 0] },
  app: { scale: [1, 1.14, 1.06], rotate: [0, -4, 4, 0], y: [0, -2, 0] },
};

const FeatureCard: React.FC<{ feature: FeatureItem }> = ({ feature }) => {
  const { icon: Icon, title, description, anim } = feature;
  const [active, setActive] = useState(false);
  const touchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (touchTimerRef.current) clearTimeout(touchTimerRef.current);
    };
  }, []);

  const handleTouchStart = () => {
    if (touchTimerRef.current) clearTimeout(touchTimerRef.current);
    setActive(true);
    touchTimerRef.current = setTimeout(() => {
      setActive(false);
    }, 680);
  };

  const keyframes = FEATURE_ICON_ANIMATIONS[anim];

  return (
    <article
      onMouseEnter={() => setActive(true)}
      onMouseLeave={() => setActive(false)}
      onTouchStart={handleTouchStart}
      onFocus={() => setActive(true)}
      onBlur={() => setActive(false)}
      tabIndex={0}
      className="group flex items-center justify-between gap-4 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 transition-colors hover:border-[var(--accent-gold)]/60 focus:outline-none focus-visible:border-[var(--accent-gold)] sm:gap-5 sm:p-6"
    >
      <div className="min-w-0 flex-1 space-y-2">
        <h3 className="font-display text-xl font-medium leading-snug text-[var(--text-primary)] sm:text-2xl">
          {title}
        </h3>
        <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
          {description}
        </p>
      </div>

      <motion.span
        animate={
          active
            ? {
                scale: keyframes.scale,
                rotate: keyframes.rotate,
                y: keyframes.y,
              }
            : { scale: 1, rotate: 0, y: 0 }
        }
        transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
        className="inline-flex shrink-0 items-center justify-center text-[var(--accent-gold)]"
      >
        <Icon className="h-11 w-11 sm:h-12 sm:w-12" strokeWidth={1.35} />
      </motion.span>
    </article>
  );
};

interface LogoCoords {
  startX: number;
  startY: number;
  startScale: number;
  endX: number;
  endY: number;
  endScale: number;
  anchorWidth: number;
  anchorHeight: number;
  wordmarkOffset: number;
  isDesktop: boolean;
  ready: boolean;
}

const DEFAULT_COORDS: LogoCoords = {
  startX: 24,
  startY: 160,
  startScale: 1,
  endX: 120,
  endY: 14,
  endScale: 0.45,
  anchorWidth: 260,
  anchorHeight: 64,
  wordmarkOffset: 54,
  isDesktop: false,
  ready: false,
};

const SLIDE_VARIANTS = {
  enter: (dir: number) => ({
    x: dir >= 0 ? 48 : -48,
    opacity: 0,
  }),
  center: {
    x: 0,
    opacity: 1,
  },
  exit: (dir: number) => ({
    x: dir >= 0 ? -48 : 48,
    opacity: 0,
  }),
};

const SECTION_IDS = ['inicio', 'funciones', 'creditos'] as const;

export const LandingPage: React.FC = () => {
  const navigate = useNavigate();
  const isUnlocked = useAppStore((s) => s.isUnlocked);
  const { isInstalled } = usePwaInstall();
  const activeSchoolSlug = useAppStore((s) => s.activeSchoolSlug);
  const selectedSubjectIds = useAppStore((s) => s.selectedSubjectIds);

  const [scrolled, setScrolled] = useState(false);
  const [logoDocked, setLogoDocked] = useState(false);
  const [footerVisible, setFooterVisible] = useState(false);
  const [slideState, setSlideState] = useState<{ index: number; direction: number }>({
    index: 0,
    direction: 1,
  });
  const [paused, setPaused] = useState(false);
  const [coords, setCoords] = useState<LogoCoords>(DEFAULT_COORDS);

  const floatingLogoRef = useRef<HTMLDivElement>(null);
  const heroAnchorRef = useRef<HTMLDivElement>(null);
  const headerLogoSlotRef = useRef<HTMLDivElement>(null);
  const autoScrollRafRef = useRef<number>(0);
  const resumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { scrollY } = useScroll();
  const dockProgress = useTransform(scrollY, [0, 320], [0, 1], { clamp: true });

  useMotionValueEvent(dockProgress, 'change', (latest) => {
    setLogoDocked(latest >= 0.96);
  });

  const logoX = useTransform(dockProgress, [0, 1], [coords.startX, coords.endX]);
  const logoY = useTransform(dockProgress, [0, 1], [coords.startY, coords.endY]);
  const logoScale = useTransform(dockProgress, [0, 1], [coords.startScale, coords.endScale]);

  const handleEnterApp = useCallback(() => {
    if (isUnlocked) {
      const savedRoute =
        typeof window !== 'undefined' ? localStorage.getItem('cuadria_last_route') : null;
      const fallback =
        activeSchoolSlug && selectedSubjectIds.length > 0
          ? '/app/generador/opciones'
          : '/app/generador/facultad';
      navigate(savedRoute && savedRoute.startsWith('/app/') ? savedRoute : fallback);
    } else {
      navigate('/login');
    }
  }, [isUnlocked, activeSchoolSlug, selectedSubjectIds.length, navigate]);

  const getSectionTop = useCallback((idx: number): number => {
    if (idx <= 0) return 0;
    const el = document.getElementById(SECTION_IDS[idx]);
    if (!el) return 0;
    return Math.max(0, el.getBoundingClientRect().top + window.scrollY);
  }, []);

  const cancelAutoScroll = useCallback(() => {
    if (autoScrollRafRef.current) {
      cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = 0;
    }
  }, []);

  // Explicit click-only smooth scroll (used by logo, "Ver cómo funciona", and "Créditos" button)
  const goToSection = useCallback(
    (targetIdx: number, duration = 820) => {
      const clamped = Math.max(0, Math.min(SECTION_IDS.length - 1, targetIdx));
      const targetY = Math.max(0, getSectionTop(clamped) - (clamped === 0 ? 0 : 56));
      const prefersReduced =
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      cancelAutoScroll();

      if (prefersReduced) {
        window.scrollTo(0, targetY);
        return;
      }

      const startY = window.scrollY;
      const distance = targetY - startY;
      if (Math.abs(distance) < 4) return;

      let startTime: number | null = null;

      const cancel = () => {
        cancelAutoScroll();
        window.removeEventListener('wheel', cancel);
        window.removeEventListener('touchstart', cancel);
      };

      window.addEventListener('wheel', cancel, { passive: true, once: true });
      window.addEventListener('touchstart', cancel, { passive: true, once: true });

      const easeInOutCubic = (t: number) =>
        t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

      const step = (now: number) => {
        if (startTime === null) startTime = now;
        const elapsed = now - startTime;
        const progress = Math.min(1, elapsed / duration);
        window.scrollTo(0, startY + distance * easeInOutCubic(progress));
        if (progress < 1) {
          autoScrollRafRef.current = requestAnimationFrame(step);
        } else {
          cancel();
        }
      };

      autoScrollRafRef.current = requestAnimationFrame(step);
    },
    [cancelAutoScroll, getSectionTop]
  );

  const handleScrollToFeatures = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>) => {
      e.preventDefault();
      goToSection(1, 880);
    },
    [goToSection]
  );

  // Track scrolled state for header & logo docking only — zero scroll hijacking
  useEffect(() => {
    const onScroll = () => {
      setScrolled(window.scrollY > 40);
    };

    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      cancelAutoScroll();
    };
  }, [cancelAutoScroll]);

  const measureLogoCoords = useCallback(() => {
    const logoEl = floatingLogoRef.current;
    const anchorEl = heroAnchorRef.current;
    const slotEl = headerLogoSlotRef.current;
    if (!logoEl || !anchorEl || !slotEl) return;

    const natW = logoEl.offsetWidth;
    const natH = logoEl.offsetHeight;
    if (natW === 0 || natH === 0) return;

    const vw = window.innerWidth;
    const isDesktop = vw >= 1024;
    const maxHeroW = Math.min(vw - 40, 420);
    const startScale = Math.max(0.55, Math.min(1, maxHeroW / natW));
    const anchorWidth = natW * startScale;
    const anchorHeight = natH * startScale;

    const wordmarkEl = logoEl.querySelector<HTMLElement>('[data-cuadria-wordmark]');
    const rawWordmarkOffset = wordmarkEl ? wordmarkEl.offsetLeft : 56;
    const wordmarkOffset = rawWordmarkOffset * startScale;

    // Match GlobalHeader sm logo text size (18px = text-lg) exactly
    const xlFontSize = wordmarkEl ? parseFloat(getComputedStyle(wordmarkEl).fontSize) : 64;
    const endScale = Math.max(0.24, Math.min(0.45, 18 / (xlFontSize || 64)));

    const anchorRect = anchorEl.getBoundingClientRect();
    const slotRect = slotEl.getBoundingClientRect();
    const currentScrollY = window.scrollY;

    const startX = isDesktop ? anchorRect.left - wordmarkOffset : anchorRect.left;
    const startY = anchorRect.top + currentScrollY;

    const endX = slotRect.left + (slotRect.width - natW * endScale) / 2;
    const endY = slotRect.top + (slotRect.height - natH * endScale) / 2;

    setCoords({
      startX,
      startY,
      startScale,
      endX,
      endY,
      endScale,
      anchorWidth,
      anchorHeight,
      wordmarkOffset,
      isDesktop,
      ready: true,
    });
  }, []);

  useLayoutEffect(() => {
    measureLogoCoords();
    const rafId = requestAnimationFrame(measureLogoCoords);

    const onResize = () => measureLogoCoords();
    window.addEventListener('resize', onResize);

    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => measureLogoCoords())
        : null;
    if (ro && floatingLogoRef.current) ro.observe(floatingLogoRef.current);
    if (ro && heroAnchorRef.current) ro.observe(heroAnchorRef.current);

    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        measureLogoCoords();
      });
    }

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
      ro?.disconnect();
    };
  }, [measureLogoCoords]);

  const pauseTemporarily = useCallback(() => {
    setPaused(true);
    if (resumeTimerRef.current) clearTimeout(resumeTimerRef.current);
    resumeTimerRef.current = setTimeout(() => {
      setPaused(false);
    }, 6500);
  }, []);

  useEffect(() => {
    return () => {
      if (resumeTimerRef.current) clearTimeout(resumeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (paused) return;
    const id = setInterval(() => {
      setSlideState((prev) => ({
        index: (prev.index + 1) % SLIDES.length,
        direction: 1,
      }));
    }, 4500);
    return () => clearInterval(id);
  }, [paused]);

  const goToSlide = useCallback(
    (targetIdx: number) => {
      setSlideState((prev) => {
        if (targetIdx === prev.index) return prev;
        return {
          index: targetIdx,
          direction: targetIdx > prev.index ? 1 : -1,
        };
      });
      pauseTemporarily();
    },
    [pauseTemporarily]
  );

  const stepSlide = useCallback(
    (dir: 1 | -1) => {
      setSlideState((prev) => ({
        index: (prev.index + dir + SLIDES.length) % SLIDES.length,
        direction: dir,
      }));
      pauseTemporarily();
    },
    [pauseTemporarily]
  );

  const handleSlideDragEnd = useCallback(
    (_event: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
      if (info.offset.x < -45 || info.velocity.x < -350) {
        stepSlide(1);
      } else if (info.offset.x > 45 || info.velocity.x > 350) {
        stepSlide(-1);
      }
    },
    [stepSlide]
  );

  const current = SLIDES[slideState.index];

  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Single sticky header; logo slot stays empty because the single scroll-linked logo docks into it */}
      <GlobalHeader
        variant="landing"
        scrolled={scrolled}
        hideLogo
        logoSlotRef={headerLogoSlotRef}
        showInstallButton={logoDocked}
        onEnterApp={handleEnterApp}
        onCreditsClick={() => goToSection(2, 860)}
      />

      {/* ONE single CuadriaLogo that continuously interpolates from hero left to header center */}
      <motion.div
        ref={floatingLogoRef}
        style={{
          position: 'fixed',
          top: 0,
          left: 0,
          x: logoX,
          y: logoY,
          scale: logoScale,
          transformOrigin: 'top left',
          willChange: 'transform',
          opacity: coords.ready ? 1 : 0,
        }}
        className="z-50 inline-flex items-center transition-opacity duration-150"
      >
        <button
          type="button"
          onClick={() => goToSection(0, 820)}
          aria-label="Cuadria inicio"
          className="inline-flex cursor-pointer items-center focus:outline-none"
        >
          <CuadriaLogo size="xl" />
        </button>
      </motion.div>

      <main className="flex-1">
        {/* Section 0: Hero (exact 100dvh, zero overflow) */}
        <section
          id="inicio"
          className="relative flex h-[100dvh] w-full flex-col justify-center overflow-hidden pt-[56px]"
        >
          <div className="mx-auto grid w-full max-w-[1280px] grid-cols-1 items-center gap-6 px-5 sm:gap-8 sm:px-8 lg:grid-cols-2 lg:gap-14 lg:pl-20">
            {/* Left column: Hero logo anchor + slogan + description + CTA */}
            <div className="flex flex-col items-start">
              <div
                ref={heroAnchorRef}
                aria-hidden="true"
                style={{
                  width: coords.ready
                    ? `${Math.max(0, coords.isDesktop ? coords.anchorWidth - coords.wordmarkOffset : coords.anchorWidth)}px`
                    : undefined,
                  height: coords.ready ? `${coords.anchorHeight}px` : undefined,
                }}
                className={cn(
                  'pointer-events-none shrink-0',
                  !coords.ready && 'h-[48px] w-[220px] sm:h-[64px] sm:w-[280px]'
                )}
              />

              <p
                style={
                  !coords.isDesktop && coords.ready
                    ? { paddingLeft: `${coords.wordmarkOffset}px` }
                    : undefined
                }
                className="mt-1 font-display text-[clamp(1.75rem,3.8vw,3.1rem)] font-medium leading-[1.1] tracking-[-0.02em] text-[var(--accent-gold)] sm:mt-2"
              >
                tu semestre
              </p>
              <p className="mt-3 max-w-lg text-sm leading-relaxed text-[var(--text-secondary)] sm:mt-5 sm:text-base lg:text-lg">
                El referente absoluto para generar tu horario UNAM. Cuadra tu semestre con los
                mejores profesores, rankeados para ti
              </p>
              <div className="mt-4 flex flex-col items-start gap-3 sm:mt-8 sm:flex-row sm:items-start">
                {/* Stacked primary + secondary install action sprouting directly from the main CTA */}
                <div className="inline-flex w-[220px] flex-col sm:w-[230px]">
                  <button
                    type="button"
                    onClick={handleEnterApp}
                    className={cn(
                      'inline-flex h-10 w-full cursor-pointer items-center justify-center gap-2 bg-[var(--accent-ivory)] px-5 text-sm font-semibold text-[var(--text-on-ivory)] hover:opacity-90 sm:h-11 sm:px-6',
                      isInstalled ? 'rounded-lg' : 'rounded-t-lg'
                    )}
                  >
                    <span>Entrar a Cuadria</span>
                    <ArrowRight className="h-4 w-4" strokeWidth={1.5} />
                  </button>
                  <InstallAppButton variant="hero" />
                </div>

                <a
                  href="#funciones"
                  onClick={handleScrollToFeatures}
                  className="inline-flex h-10 items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 text-sm font-medium text-[var(--text-primary)] hover:border-[var(--text-muted)] sm:h-11 sm:px-5"
                >
                  Ver cómo funciona
                </a>
              </div>
            </div>

            {/* Right column: Minimal, consistent swipeable carousel across desktop & mobile */}
            <div
              className="mx-auto w-full max-w-[520px]"
              onMouseEnter={() => setPaused(true)}
              onMouseLeave={() => setPaused(false)}
            >
              <div
                data-carousel-drag
                className="relative h-[225px] overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] sm:h-[275px] lg:h-[305px]"
              >
                <AnimatePresence mode="wait" initial={false} custom={slideState.direction}>
                  <motion.div
                    key={current.id}
                    custom={slideState.direction}
                    variants={SLIDE_VARIANTS}
                    initial="enter"
                    animate="center"
                    exit="exit"
                    transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
                    drag="x"
                    dragConstraints={{ left: 0, right: 0 }}
                    dragElastic={0.22}
                    onDragEnd={handleSlideDragEnd}
                    className="absolute inset-0 cursor-grab touch-pan-y select-none active:cursor-grabbing"
                  >
                    {current.renderPreview()}
                  </motion.div>
                </AnimatePresence>
              </div>

              <div className="mt-3 flex flex-col items-center gap-1.5 text-center sm:mt-4 sm:gap-2">
                <div className="flex h-[2.5rem] items-center justify-center sm:h-[2.75rem]">
                  <p className="line-clamp-2 text-xs text-[var(--text-secondary)] sm:text-sm">
                    {current.caption}
                  </p>
                </div>
                <div
                  className="flex items-center gap-0.5"
                  role="tablist"
                  aria-label="Vista previa de funciones"
                >
                  {SLIDES.map((s, idx) => (
                    <button
                      key={s.id}
                      type="button"
                      role="tab"
                      aria-selected={idx === slideState.index}
                      aria-label={s.title}
                      onClick={() => goToSlide(idx)}
                      className="inline-flex cursor-pointer items-center justify-center p-1.5 focus:outline-none"
                    >
                      <span
                        className={cn(
                          'block h-1.5 rounded-full transition-all duration-200',
                          idx === slideState.index
                            ? 'w-6 bg-[var(--accent-gold)]'
                            : 'w-2 bg-[var(--border-hairline)] hover:bg-[var(--text-muted)]'
                        )}
                      />
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Section 1: Below-the-fold editorial showcase */}
        <section
          id="funciones"
          className="border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)] py-12 sm:py-16"
        >
          <div className="mx-auto w-full max-w-[1160px] space-y-10 px-5 sm:px-8">
            <div className="max-w-xl">
              <h2 className="font-display text-3xl font-semibold text-[var(--text-primary)] sm:text-4xl">
                Hecho para decidir con calma en inscripciones
              </h2>
              <p className="mt-3 text-base text-[var(--text-secondary)]">
                Sin anuncios, sin ruido visual y con herramientas diseñadas para la forma real en la
                que se inscriben las facultades de la UNAM.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-7 md:grid-cols-2 lg:grid-cols-3">
              {FEATURES.map((feature) => (
                <FeatureCard key={feature.title} feature={feature} />
              ))}
            </div>
          </div>
        </section>

        {/* Section 2: Full credits embedded directly below features */}
        <section
          id="creditos"
          className="border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)] py-12 sm:py-16"
        >
          <CreditsSection headingLevel="h2" />
        </section>
      </main>

      <GlobalFooter onVisibilityChange={setFooterVisible} />
      <CompactFooter hidden={footerVisible} />
    </div>
  );
};
