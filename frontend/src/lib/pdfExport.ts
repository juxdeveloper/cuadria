import { jsPDF } from 'jspdf';
import type { ScheduleBlockView } from '@/types/schema';
import { formatInterval, FULL_DAY_NAMES, SUBJECT_PALETTE } from './utils';

const PAGE_WIDTH = 612; // US Letter width (pt)
const PAGE_HEIGHT = 792; // US Letter height (pt)
const MARGIN_X = 34;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN_X * 2; // 544 pt

const INSTAGRAM_URL = 'https://instagram.com/juxdeveloper';
const BRAND_GRAY = '#9A968E';
const INK_DARK = '#18181B';
const INK_MUTED = '#52525B';
const GRID_LINE = '#E4E4E7';
const GRID_BORDER = '#D4D4D8';
const TABLE_HEADER_BG = '#F4F4F5';

interface Rgb {
  r: number;
  g: number;
  b: number;
}

function hexToRgb(hex: string): Rgb {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const num = Number.parseInt(full, 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

function darkenRgb(rgb: Rgb, factor = 0.82): Rgb {
  return {
    r: Math.max(0, Math.round(rgb.r * factor)),
    g: Math.max(0, Math.round(rgb.g * factor)),
    b: Math.max(0, Math.round(rgb.b * factor)),
  };
}

function tintTowardWhite(rgb: Rgb, amount = 0.25): Rgb {
  return {
    r: Math.round(rgb.r + (255 - rgb.r) * amount),
    g: Math.round(rgb.g + (255 - rgb.g) * amount),
    b: Math.round(rgb.b + (255 - rgb.b) * amount),
  };
}

function setTextRgb(doc: jsPDF, hex: string): void {
  const { r, g, b } = hexToRgb(hex);
  doc.setTextColor(r, g, b);
}

function setFillRgb(doc: jsPDF, rgb: Rgb): void {
  doc.setFillColor(rgb.r, rgb.g, rgb.b);
}

function setDrawRgb(doc: jsPDF, rgb: Rgb): void {
  doc.setDrawColor(rgb.r, rgb.g, rgb.b);
}

/** Tiny vector Cuadria mark matching CuadriaLogo.tsx (viewBox 0 0 48 48) */
function drawCuadriaMark(doc: jsPDF, x: number, y: number, size: number, colorHex: string): void {
  const scale = size / 48;
  const rgb = hexToRgb(colorHex);
  setFillRgb(doc, rgb);
  doc.roundedRect(x + 8 * scale, y + 9 * scale, 32 * scale, 7 * scale, 3.5 * scale, 3.5 * scale, 'F');
  doc.roundedRect(x + 8 * scale, y + 20.5 * scale, 19 * scale, 7 * scale, 3.5 * scale, 3.5 * scale, 'F');
  doc.circle(x + 35.5 * scale, y + 24 * scale, 4 * scale, 'F');
  doc.roundedRect(x + 8 * scale, y + 32 * scale, 32 * scale, 7 * scale, 3.5 * scale, 3.5 * scale, 'F');
}

/** Tiny vector Instagram camera glyph */
function drawInstagramMark(doc: jsPDF, x: number, y: number, size: number, colorHex: string): void {
  const rgb = hexToRgb(colorHex);
  setDrawRgb(doc, rgb);
  setFillRgb(doc, rgb);
  doc.setLineWidth(Math.max(0.7, size * 0.085));
  const rx = size * 0.26;
  doc.roundedRect(x, y, size, size, rx, rx, 'S');
  doc.circle(x + size * 0.5, y + size * 0.5, size * 0.23, 'S');
  doc.circle(x + size * 0.76, y + size * 0.24, size * 0.055, 'F');
}

/** Draw header or footer brand strip with centered Cuadria mark and bold Instagram attribution */
function drawBrandStrip(doc: jsPDF, topY: number, isFooter: boolean): void {
  const markSize = isFooter ? 11 : 15;
  const fontSize = isFooter ? 8.5 : 11.5;
  const baselineY = isFooter ? topY + 9 : topY + 12;

  // Center: Cuadria mark + "Cuadria"
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(fontSize);
  const brandText = 'Cuadria';
  const brandTextW = doc.getTextWidth(brandText);
  const totalBrandW = markSize + 4 + brandTextW;
  const brandStartX = (PAGE_WIDTH - totalBrandW) / 2;
  drawCuadriaMark(doc, brandStartX, topY + 0.5, markSize, BRAND_GRAY);
  setTextRgb(doc, BRAND_GRAY);
  doc.text(brandText, brandStartX + markSize + 4, baselineY);

  // Right: "un producto de @juxdeveloper" (BOLD) + Instagram icon aligned with text cap height
  const igFontSize = isFooter ? 7.5 : 9;
  const igSize = igFontSize * 1.05;
  const rightLabel = 'un producto de @juxdeveloper';
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(igFontSize);
  const labelWidth = doc.getTextWidth(rightLabel);
  const igX = PAGE_WIDTH - MARGIN_X - igSize;
  const labelX = igX - 4 - labelWidth;
  doc.text(rightLabel, labelX, baselineY);
  const igY = baselineY - igSize * 0.82;
  drawInstagramMark(doc, igX, igY, igSize, BRAND_GRAY);

  // Clickable link covering the right attribution + icon
  const linkX = labelX - 2;
  const linkW = labelWidth + 4 + igSize + 4;
  doc.link(linkX, topY - 1, linkW, markSize + 4, { url: INSTAGRAM_URL });

  // Subtle hairline separator
  const ruleY = isFooter ? topY - 6 : topY + markSize + 5;
  doc.setLineWidth(0.5);
  setDrawRgb(doc, hexToRgb('#ECEAE4'));
  doc.line(MARGIN_X, ruleY, PAGE_WIDTH - MARGIN_X, ruleY);
}

/** Truncate single line of text with ellipsis to fit maxWidth */
function truncateToWidth(doc: jsPDF, text: string, maxWidth: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (doc.getTextWidth(clean) <= maxWidth) return clean;
  const ellipsis = '…';
  let lo = 0;
  let hi = clean.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (doc.getTextWidth(clean.slice(0, mid).trimEnd() + ellipsis) <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo > 0 ? clean.slice(0, lo).trimEnd() + ellipsis : '';
}

interface DirectoryRow {
  nombre: string;
  grupo: string;
  materia: string;
  salon: string;
}

function buildDirectoryRows(blocks: ScheduleBlockView[]): DirectoryRow[] {
  const map = new Map<string, { nombre: string; grupo: string; materia: string; salons: Set<string> }>();
  for (const b of blocks) {
    const nombre = (b.instructorName || 'Por asignar').trim();
    const grupo = (b.groupCode || '—').trim();
    const materia = (b.subjectName || b.subjectCode || '—').trim();
    const key = `${b.offeringId}|${nombre}|${grupo}|${materia}`;
    let entry = map.get(key);
    if (!entry) {
      entry = { nombre, grupo, materia, salons: new Set<string>() };
      map.set(key, entry);
    }
    if (b.classroom && b.classroom.trim()) {
      entry.salons.add(b.classroom.trim());
    }
  }

  return Array.from(map.values())
    .map((entry) => ({
      nombre: entry.nombre,
      grupo: entry.grupo,
      materia: entry.materia,
      salon: entry.salons.size > 0 ? Array.from(entry.salons).sort().join(', ') : '—',
    }))
    .sort((a, b) => {
      const mCmp = a.materia.localeCompare(b.materia, 'es-MX');
      if (mCmp !== 0) return mCmp;
      const gCmp = a.grupo.localeCompare(b.grupo, 'es-MX');
      if (gCmp !== 0) return gCmp;
      return a.nombre.localeCompare(b.nombre, 'es-MX');
    });
}

interface MeasuredTable {
  fontSize: number;
  headerHeight: number;
  rowPaddingY: number;
  lineHeight: number;
  rowLines: Array<{
    nombre: string[];
    grupo: string[];
    materia: string[];
    salon: string[];
    height: number;
  }>;
  totalHeight: number;
}

const DIR_COLS = {
  nombre: 0.34,
  grupo: 0.11,
  materia: 0.39,
  salon: 0.16,
} as const;

function measureDirectoryTable(
  doc: jsPDF,
  rows: DirectoryRow[],
  fontSize: number,
  rowPaddingY: number
): MeasuredTable {
  const padX = 5;
  const lineHeight = fontSize * 1.24;
  const headerHeight = Math.max(13, fontSize * 1.9 + 2);

  const wNombre = CONTENT_WIDTH * DIR_COLS.nombre - padX * 2;
  const wGrupo = CONTENT_WIDTH * DIR_COLS.grupo - padX * 2;
  const wMateria = CONTENT_WIDTH * DIR_COLS.materia - padX * 2;
  const wSalon = CONTENT_WIDTH * DIR_COLS.salon - padX * 2;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(fontSize);

  let bodyHeight = 0;
  const rowLines = rows.map((row) => {
    const nombre = doc.splitTextToSize(row.nombre, wNombre) as string[];
    const grupo = doc.splitTextToSize(row.grupo, wGrupo) as string[];
    const materia = doc.splitTextToSize(row.materia, wMateria) as string[];
    const salon = doc.splitTextToSize(row.salon, wSalon) as string[];
    const maxLines = Math.max(1, nombre.length, grupo.length, materia.length, salon.length);
    const height = maxLines * lineHeight + rowPaddingY * 2;
    bodyHeight += height;
    return { nombre, grupo, materia, salon, height };
  });

  if (rows.length === 0) {
    bodyHeight = headerHeight;
  }

  return {
    fontSize,
    headerHeight,
    rowPaddingY,
    lineHeight,
    rowLines,
    totalHeight: headerHeight + bodyHeight,
  };
}

function fitDirectoryTable(
  doc: jsPDF,
  rows: DirectoryRow[],
  maxTableHeight: number
): MeasuredTable {
  const candidates: Array<{ fontSize: number; padY: number }> = [
    { fontSize: 7.5, padY: 3.5 },
    { fontSize: 7.0, padY: 3.0 },
    { fontSize: 6.5, padY: 2.5 },
    { fontSize: 6.0, padY: 2.2 },
    { fontSize: 5.5, padY: 1.8 },
    { fontSize: 5.0, padY: 1.5 },
    { fontSize: 4.5, padY: 1.2 },
  ];

  for (const c of candidates) {
    const measured = measureDirectoryTable(doc, rows, c.fontSize, c.padY);
    if (measured.totalHeight <= maxTableHeight) {
      return measured;
    }
  }

  // Absolute fallback if a schedule has an extreme number of rows: shrink font
  // and row padding further so every single row still renders on page 1.
  let fontSize = 4.2;
  let padY = 1.0;
  let measured = measureDirectoryTable(doc, rows, fontSize, padY);
  while (measured.totalHeight > maxTableHeight && fontSize > 3.2) {
    fontSize -= 0.3;
    padY = Math.max(0.5, padY - 0.15);
    measured = measureDirectoryTable(doc, rows, fontSize, padY);
  }
  return measured;
}

export interface ExportSchedulePdfParams {
  optionNumber: number;
  schoolName: string;
  term?: string;
  blocks: ScheduleBlockView[];
  colorMap: Record<string, number>;
  /** Optional share URL attached as a clickable link on the schedule title. */
  shareUrl?: string;
}

export function exportSchedulePdf(params: ExportSchedulePdfParams): void {
  const { optionNumber, schoolName, term, blocks, colorMap, shareUrl } = params;

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: 'letter',
    compress: true,
  });

  // Pure white page background
  setFillRgb(doc, { r: 255, g: 255, b: 255 });
  doc.rect(0, 0, PAGE_WIDTH, PAGE_HEIGHT, 'F');

  // Header & footer strips (single page guarantee)
  const headerTopY = 22;
  const footerTopY = PAGE_HEIGHT - 32;
  drawBrandStrip(doc, headerTopY, false);
  drawBrandStrip(doc, footerTopY, true);

  // Title block (centered; larger title + small link icon when shareUrl is provided)
  const titleY = 58;
  const titleText = `Horario #${optionNumber}`;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(21);
  setTextRgb(doc, INK_DARK);
  const titleW = doc.getTextWidth(titleText);
  doc.text(titleText, PAGE_WIDTH / 2, titleY, { align: 'center' });
  if (shareUrl) {
    const iconSize = 10;
    const iconX = PAGE_WIDTH / 2 + titleW / 2 + 6;
    const iconY = titleY - iconSize - 2;
    setDrawRgb(doc, hexToRgb(INK_MUTED));
    doc.setLineWidth(1.0);
    doc.roundedRect(iconX, iconY + 3, 6.5, 4.5, 2.2, 2.2, 'S');
    doc.roundedRect(iconX + 3.5, iconY, 6.5, 4.5, 2.2, 2.2, 'S');
    doc.link(PAGE_WIDTH / 2 - titleW / 2 - 4, titleY - 18, titleW + 24, 24, { url: shareUrl });
  }

  const metaParts = [schoolName];
  if (term && term.trim()) {
    metaParts.push(`Semestre ${term.trim()}`);
  }
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  setTextRgb(doc, INK_MUTED);
  doc.text(truncateToWidth(doc, metaParts.join(' · '), CONTENT_WIDTH), PAGE_WIDTH / 2, titleY + 13, {
    align: 'center',
  });

  // Vertical layout budget between title and footer
  const bodyTopY = 82;
  const bodyBottomY = footerTopY - 12; // leaves breathing room above footer rule
  const availableBodyHeight = bodyBottomY - bodyTopY;
  const sectionGap = 14;
  const dirHeadingHeight = 14;

  // Build directory rows & measure ideal table size
  const directoryRows = buildDirectoryRows(blocks);
  const idealTable = measureDirectoryTable(doc, directoryRows, 7.5, 3.5);
  const minGridHeight = 250;
  const maxTableHeight = Math.max(84, availableBodyHeight - sectionGap - dirHeadingHeight - minGridHeight);

  let tableLayout: MeasuredTable;
  if (idealTable.totalHeight <= maxTableHeight) {
    tableLayout = idealTable;
  } else {
    tableLayout = fitDirectoryTable(doc, directoryRows, maxTableHeight);
  }

  // Determine visible hour range first so we can cap row height proportionally
  let minStartMin = 7 * 60;
  let maxEndMin = 15 * 60;
  if (blocks.length > 0) {
    const rawMin = Math.min(...blocks.map((b) => b.startMinute));
    const rawMax = Math.max(...blocks.map((b) => b.endMinute));
    minStartMin = Math.max(6 * 60, Math.floor(rawMin / 60) * 60);
    maxEndMin = Math.min(23 * 60, Math.ceil(rawMax / 60) * 60);
    if (maxEndMin - minStartMin < 240) {
      maxEndMin = Math.min(23 * 60, minStartMin + 240);
    }
  }
  const totalMinutes = Math.max(60, maxEndMin - minStartMin);
  const hourCount = Math.ceil(totalMinutes / 60);

  // If even after fitting, total exceeds available height, tighten grid height proportionally.
  // Also cap hour height to 46pt so sparse schedules stay crisp and well-proportioned.
  const actualDirBlockHeight = dirHeadingHeight + tableLayout.totalHeight;
  const maxAvailableGridH = Math.max(150, availableBodyHeight - sectionGap - actualDirBlockHeight);
  const dayHeaderH = 20;
  const idealGridHeight = dayHeaderH + hourCount * 46;
  const gridHeight = Math.min(maxAvailableGridH, idealGridHeight);
  const gridTopY = bodyTopY;

  // Determine active days (omit Saturday if no blocks fall on day 5)
  const hasSaturday = blocks.some((b) => b.day === 5);
  const daysToShow = hasSaturday ? [0, 1, 2, 3, 4, 5] : [0, 1, 2, 3, 4];
  const dayCount = daysToShow.length;

  // Schedule Grid geometry
  const timeAxisW = 36;
  const gridLeftX = MARGIN_X + timeAxisW;
  const gridInnerW = CONTENT_WIDTH - timeAxisW;
  const colW = gridInnerW / dayCount;
  const gridInnerTopY = gridTopY + dayHeaderH;
  const gridInnerH = gridHeight - dayHeaderH;
  const pxPerMin = gridInnerH / totalMinutes;

  // Outer rounded container for the schedule grid
  doc.setLineWidth(0.75);
  setDrawRgb(doc, hexToRgb(GRID_BORDER));
  setFillRgb(doc, hexToRgb('#FFFFFF'));
  doc.roundedRect(MARGIN_X, gridTopY, CONTENT_WIDTH, gridHeight, 6, 6, 'FD');

  // Header band fill
  setFillRgb(doc, hexToRgb(TABLE_HEADER_BG));
  doc.roundedRect(MARGIN_X + 0.4, gridTopY + 0.4, CONTENT_WIDTH - 0.8, dayHeaderH - 0.4, 5.6, 5.6, 'F');
  // Square bottom corners of header band
  doc.rect(MARGIN_X + 0.4, gridTopY + dayHeaderH - 6, CONTENT_WIDTH - 0.8, 6, 'F');

  // Header bottom divider
  doc.setLineWidth(0.6);
  setDrawRgb(doc, hexToRgb(GRID_BORDER));
  doc.line(MARGIN_X, gridInnerTopY, MARGIN_X + CONTENT_WIDTH, gridInnerTopY);

  // Time column header label
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.5);
  setTextRgb(doc, INK_MUTED);
  doc.text('HORA', MARGIN_X + timeAxisW / 2, gridTopY + 13, { align: 'center' });

  // Day headers + vertical column dividers
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  setTextRgb(doc, INK_DARK);
  for (let i = 0; i < dayCount; i += 1) {
    const dayIndex = daysToShow[i];
    const colX = gridLeftX + i * colW;
    doc.setLineWidth(0.5);
    setDrawRgb(doc, hexToRgb(GRID_LINE));
    doc.line(colX, gridTopY, colX, gridTopY + gridHeight);
    doc.text(FULL_DAY_NAMES[dayIndex], colX + colW / 2, gridTopY + 13.2, { align: 'center' });
  }

  // Auto-detect slot step (GCD of positive block durations, clamped [30, 180], fallback 60)
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  let slotStepMinutes = 0;
  for (const b of blocks) {
    const dur = Math.round(b.endMinute - b.startMinute);
    if (dur >= 30) slotStepMinutes = slotStepMinutes === 0 ? dur : gcd(slotStepMinutes, dur);
  }
  if (slotStepMinutes < 30 || slotStepMinutes > 180) slotStepMinutes = 60;

  // Horizontal slot lines & time axis labels (only entry/slot hours + closing hour)
  const slotCount = Math.max(1, Math.round(totalMinutes / slotStepMinutes));
  const timeFontSize = gridInnerH / hourCount < 16 ? 5.8 : 6.6;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(timeFontSize);
  for (let s = 0; s <= slotCount; s += 1) {
    const minuteMark = minStartMin + s * slotStepMinutes;
    if (minuteMark > maxEndMin + 1) break;
    const y = gridInnerTopY + Math.min(totalMinutes, minuteMark - minStartMin) * pxPerMin;
    if (s > 0 && minuteMark < maxEndMin) {
      doc.setLineWidth(0.4);
      setDrawRgb(doc, hexToRgb(GRID_LINE));
      doc.line(gridLeftX, y, gridLeftX + gridInnerW, y);
    }
    const hourLabel = `${String(Math.floor(minuteMark / 60)).padStart(2, '0')}:00`;
    setTextRgb(doc, INK_MUTED);
    const labelY = s === slotCount ? y - 2 : y + timeFontSize + 1.5;
    doc.text(hourLabel, gridLeftX - 4, labelY, { align: 'right' });
  }

  // Render colored rounded schedule blocks (NO capacity indicator!)
  for (const b of blocks) {
    const dayColIdx = daysToShow.indexOf(b.day);
    if (dayColIdx === -1) continue;

    const clampedStart = Math.max(minStartMin, b.startMinute);
    const clampedEnd = Math.min(maxEndMin, b.endMinute);
    if (clampedEnd <= clampedStart) continue;

    const pad = 2;
    const bx = gridLeftX + dayColIdx * colW + pad;
    const bw = colW - pad * 2;
    const by = gridInnerTopY + (clampedStart - minStartMin) * pxPerMin + 1;
    const bh = Math.max(10, (clampedEnd - clampedStart) * pxPerMin - 2);

    const paletteIdx =
      (colorMap[b.subjectId] ?? b.colorIndex ?? 0) % SUBJECT_PALETTE.length;
    const baseHex = SUBJECT_PALETTE[Math.abs(paletteIdx)].hex;
    const baseRgb = hexToRgb(baseHex);
    const fillRgb = tintTowardWhite(baseRgb, 0.22);
    const borderRgb = darkenRgb(baseRgb, 0.78);

    setFillRgb(doc, fillRgb);
    setDrawRgb(doc, borderRgb);
    doc.setLineWidth(0.6);
    doc.roundedRect(bx, by, bw, bh, 3.5, 3.5, 'FD');

    // Text layout inside block (auto-scales to fit height cleanly)
    const innerPadX = 3.5;
    const innerW = bw - innerPadX * 2;
    const intervalStr = formatInterval(b.startMinute, b.endMinute);

    const titleFont = bh >= 40 ? 7.6 : bh >= 26 ? 6.6 : 5.6;
    const metaFont = bh >= 40 ? 6.4 : 5.6;
    const titleLH = titleFont * 1.18;
    const metaLH = metaFont * 1.18;

    let cursorY = by + titleFont + 2.2;
    const maxY = by + bh - 2;

    // Subject title (up to 2 lines if space allows)
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(titleFont);
    setTextRgb(doc, INK_DARK);
    const maxTitleLines = bh >= 48 ? 2 : 1;
    const rawTitleLines = doc.splitTextToSize(b.subjectName || b.subjectCode, innerW) as string[];
    const titleLines = rawTitleLines.slice(0, maxTitleLines);
    if (rawTitleLines.length > maxTitleLines && titleLines.length > 0) {
      titleLines[titleLines.length - 1] = truncateToWidth(
        doc,
        titleLines[titleLines.length - 1],
        innerW
      );
    }

    for (const line of titleLines) {
      if (cursorY > maxY) break;
      doc.text(line, bx + innerPadX, cursorY);
      cursorY += titleLH;
    }

    // Time interval ("HH:MM a HH:MM")
    if (cursorY + metaFont * 0.4 <= maxY + 1) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(metaFont);
      setTextRgb(doc, INK_DARK);
      doc.text(truncateToWidth(doc, intervalStr, innerW), bx + innerPadX, cursorY);
      cursorY += metaLH;
    }

    // Group & classroom line
    const roomParts: string[] = [];
    if (b.groupCode) roomParts.push(`Gpo ${b.groupCode}`);
    if (b.classroom && b.classroom.trim()) roomParts.push(b.classroom.trim());
    if (roomParts.length > 0 && cursorY + metaFont * 0.4 <= maxY + 1) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(metaFont);
      setTextRgb(doc, INK_MUTED);
      doc.text(truncateToWidth(doc, roomParts.join(' · '), innerW), bx + innerPadX, cursorY);
      cursorY += metaLH;
    }

    // Instructor name (wraps up to 2 lines instead of truncating with "...")
    if (b.instructorName && cursorY + metaFont * 0.4 <= maxY + 1) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(metaFont);
      setTextRgb(doc, INK_DARK);
      const instLines = (doc.splitTextToSize(b.instructorName, innerW) as string[]).slice(0, 2);
      for (const line of instLines) {
        if (cursorY > maxY) break;
        doc.text(line, bx + innerPadX, cursorY);
        cursorY += metaLH;
      }
    }
  }

  // Bottom Directory: "Directorio de profesores"
  const dirTopY = gridTopY + gridHeight + sectionGap;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  setTextRgb(doc, INK_DARK);
  doc.text('Directorio de profesores', MARGIN_X, dirTopY + 9);

  const tableTopY = dirTopY + dirHeadingHeight;
  const tableH = tableLayout.totalHeight;
  const padX = 5;

  const colOffsets = [
    MARGIN_X,
    MARGIN_X + CONTENT_WIDTH * DIR_COLS.nombre,
    MARGIN_X + CONTENT_WIDTH * (DIR_COLS.nombre + DIR_COLS.grupo),
    MARGIN_X + CONTENT_WIDTH * (DIR_COLS.nombre + DIR_COLS.grupo + DIR_COLS.materia),
  ];

  // Rounded outer table frame
  doc.setLineWidth(0.75);
  setDrawRgb(doc, hexToRgb(GRID_BORDER));
  setFillRgb(doc, hexToRgb('#FFFFFF'));
  doc.roundedRect(MARGIN_X, tableTopY, CONTENT_WIDTH, tableH, 5, 5, 'FD');

  // Table header band
  setFillRgb(doc, hexToRgb(TABLE_HEADER_BG));
  doc.roundedRect(MARGIN_X + 0.4, tableTopY + 0.4, CONTENT_WIDTH - 0.8, tableLayout.headerHeight - 0.4, 4.6, 4.6, 'F');
  if (directoryRows.length > 0) {
    doc.rect(MARGIN_X + 0.4, tableTopY + tableLayout.headerHeight - 5, CONTENT_WIDTH - 0.8, 5, 'F');
  }

  // Table header bottom line
  doc.setLineWidth(0.6);
  setDrawRgb(doc, hexToRgb(GRID_BORDER));
  doc.line(MARGIN_X, tableTopY + tableLayout.headerHeight, MARGIN_X + CONTENT_WIDTH, tableTopY + tableLayout.headerHeight);

  // Table header labels (ONLY Nombre, Grupo, Materia, Salón)
  const headerFont = Math.min(7.5, Math.max(5.5, tableLayout.fontSize));
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(headerFont);
  setTextRgb(doc, INK_DARK);
  const headerTextY = tableTopY + tableLayout.headerHeight / 2 + headerFont * 0.34;
  doc.text('Nombre', colOffsets[0] + padX, headerTextY);
  doc.text('Grupo', colOffsets[1] + padX, headerTextY);
  doc.text('Materia', colOffsets[2] + padX, headerTextY);
  doc.text('Salón', colOffsets[3] + padX, headerTextY);

  // Vertical column dividers
  doc.setLineWidth(0.4);
  setDrawRgb(doc, hexToRgb(GRID_LINE));
  for (let c = 1; c < colOffsets.length; c += 1) {
    doc.line(colOffsets[c], tableTopY, colOffsets[c], tableTopY + tableH);
  }

  // Table rows
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(tableLayout.fontSize);
  let rowY = tableTopY + tableLayout.headerHeight;

  if (directoryRows.length === 0) {
    setTextRgb(doc, INK_MUTED);
    doc.text(
      'Sin clases asignadas.',
      MARGIN_X + CONTENT_WIDTH / 2,
      rowY + tableLayout.headerHeight / 2 + tableLayout.fontSize * 0.34,
      { align: 'center' }
    );
  } else {
    for (let i = 0; i < tableLayout.rowLines.length; i += 1) {
      const r = tableLayout.rowLines[i];
      if (i > 0) {
        doc.setLineWidth(0.4);
        setDrawRgb(doc, hexToRgb(GRID_LINE));
        doc.line(MARGIN_X, rowY, MARGIN_X + CONTENT_WIDTH, rowY);
      }

      const textStartY = rowY + tableLayout.rowPaddingY + tableLayout.fontSize * 0.85;
      setTextRgb(doc, INK_DARK);
      r.nombre.forEach((line, idx) => {
        doc.text(line, colOffsets[0] + padX, textStartY + idx * tableLayout.lineHeight);
      });
      r.grupo.forEach((line, idx) => {
        doc.text(line, colOffsets[1] + padX, textStartY + idx * tableLayout.lineHeight);
      });
      r.materia.forEach((line, idx) => {
        doc.text(line, colOffsets[2] + padX, textStartY + idx * tableLayout.lineHeight);
      });
      setTextRgb(doc, INK_MUTED);
      r.salon.forEach((line, idx) => {
        doc.text(line, colOffsets[3] + padX, textStartY + idx * tableLayout.lineHeight);
      });

      rowY += r.height;
    }
  }

  const filename = `Horario #${optionNumber} - Cuadria by JuxDeveloper.pdf`;
  doc.save(filename);
}
