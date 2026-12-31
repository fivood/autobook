/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, AutoBook Authors
 * All rights reserved.
 *
 * The share picture, drawn straight onto a canvas: the preview is the picture,
 * so what is saved cannot differ from what was shown. Everything stays on this
 * machine.
 *
 * Texts arrive translated in `ShareCard`; this file only places them.
 */

import { extremes, niceStep } from '$lib/components/statistics/statistics-summary/share-range';

export interface TrendPanel {
  name: string;
  values: number[];
  /** Counts of whole things: no half days on the axis. */
  wholeNumbers?: boolean;
}

export interface StatsSection {
  kind: 'stats';
  /** Empty for the figures at the very top, which need no introduction. */
  title: string;
  stats: { label: string; value: string }[];
}

export interface TrendSection {
  kind: 'trend';
  title: string;
  extremesLabel: string;
  columnsLabel: string;
  columns: { label: string; whole: boolean }[];
  panels: TrendPanel[];
}

export interface HeatSection {
  kind: 'heat';
  title: string;
  /** Six labels, lightest first. */
  legend: string[];
  /** Lower bounds of levels two to six. */
  steps: number[];
  ticks: { column: number; label: string }[];
  totalLabel: string;
  /** Rows too thin for a line of text come without a label. */
  rows: {
    label: string;
    cells: (number | null)[];
    total: number;
    totalText: string;
  }[];
  peak?: { row: number; column: number };
  /** Explains the outlined cell. */
  note: string;
}

export interface SplitSection {
  kind: 'split';
  title: string;
  /** `share` is 0–1. */
  parts: { label: string; share: number; text: string }[];
  detail: string;
}

export interface ListSection {
  kind: 'list';
  title: string;
  note: string;
  rows: {
    name: string;
    duration: string;
    /** 0–1; undefined when there is none, or it isn't known. */
    progress?: number;
    /** At the end of the row: how far, or how many. */
    aside?: string;
  }[];
}

export type CardSection = { id: string } & (
  StatsSection | TrendSection | HeatSection | SplitSection | ListSection
);

/** The summary page shows the same sections, so the picture is the page. */
export interface ShareCard {
  title: string;
  range: string;
  sections: CardSection[];
}

// The picture's own colours, not the theme's: they carry the data, and the
// picture is looked at elsewhere, next to nothing of the app.
const LIGHT = {
  paper: '#edecea',
  ink: '#4a4a45',
  line: '#d3d2cf',
  // See-through, so they stay faint over the bars as well.
  grid: 'rgba(74, 74, 69, 0.07)',
  column: 'rgba(74, 74, 69, 0.13)',
  scale: 'rgba(74, 74, 69, 0.26)',
  base: 'rgba(74, 74, 69, 0.6)',
  band: '#dfdfdf',
  empty: '#f6f5f3',
  panels: ['#477c80', '#73999b', '#df5a3f'],
  heat: ['#d0dedf', '#adc8ca', '#82abae', '#578a8f', '#36686d', '#1b4449']
};
const DARK: typeof LIGHT = {
  paper: '#232322',
  ink: '#e4e2dc',
  line: '#3f3e3b',
  grid: 'rgba(228, 226, 220, 0.06)',
  column: 'rgba(35, 35, 34, 0.3)',
  scale: 'rgba(228, 226, 220, 0.22)',
  base: 'rgba(228, 226, 220, 0.55)',
  band: '#363533',
  empty: '#2c2b2a',
  panels: ['#6aa3a7', '#90b4b6', '#e8745b'],
  heat: ['#2f4547', '#3b5c5f', '#4b7c81', '#64a0a5', '#8cc3c7', '#c4e6e8']
};

/** Drawn on a 600 × 800 grid, scaled up. */
const W = 600;
/** Three by four when it all fits; more sections make it taller. */
const BASE_HEIGHT = 800;
const SCALE = 1.8;
/** From the end of a section to the rule above the next. */
const GAP = 22;
const HEADER = 58;
const FOOTER = 60;
/** The columns take what the other sections leave, between these two. */
const PLOT = { min: 153, max: 322 };
/** Browsers refuse canvases much taller than this. */
const MAX_PIXELS = 16_000;
const LEFT = 52;
const RIGHT = 564;
const FAMILY = `'Noto Sans SC', 'Noto Sans JP', sans-serif`;

/** Three to four figures at most: 312, 26.4, 0.18. */
export function shortNumber(value: number): string {
  if (value >= 100) return Math.round(value).toLocaleString('en-US');
  return String(value >= 1 || value === 0 ? +value.toFixed(1) : +value.toPrecision(2));
}

const heatRowHeight = ({ rows }: HeatSection) => Math.min(20, 140 / rows.length);
const listStep = (rows: number) => (rows > 3 ? 32 : 40);

/** From the section's rule to its last mark; the trend's without its plot. */
function heightOf(section: CardSection): number {
  switch (section.kind) {
    case 'stats':
      return section.title ? 72 : 52;
    case 'trend':
      return 142;
    case 'heat':
      return 56 + heatRowHeight(section) * section.rows.length;
    case 'split':
      return section.detail ? 80 : 62;
    case 'list':
      return 67.5 + (section.rows.length - 1) * listStep(section.rows.length);
  }
}

/** Fonts are fetched per character range, and a canvas doesn't wait for them. */
async function loadFonts(card: ShareCard) {
  const text = JSON.stringify(card);
  await Promise.all(
    [400, 700].map((weight) => document.fonts.load(`${weight} 16px 'Noto Sans SC'`, text))
  ).catch(() => {});
}

/** `isCurrent` is asked after the fonts arrive: a later draw may have begun. */
export async function drawShareCard(
  canvas: HTMLCanvasElement,
  card: ShareCard,
  dark: boolean,
  isCurrent: () => boolean = () => true
) {
  await loadFonts(card);
  if (!isCurrent()) return;
  const heights = card.sections.map(heightOf);
  const taken =
    HEADER +
    FOOTER +
    heights.reduce((sum, height) => sum + height, 0) +
    GAP * (card.sections.length - 1);
  const plot = Math.min(PLOT.max, Math.max(PLOT.min, BASE_HEIGHT - taken));
  const H = taken + (card.sections.some(({ kind }) => kind === 'trend') ? plot : 0);
  const scale = Math.min(SCALE, MAX_PIXELS / H);
  canvas.width = Math.round(W * scale);
  canvas.height = Math.round(H * scale);
  const context = canvas.getContext('2d');
  if (!context) return;
  const ctx = context;
  const color = dark ? DARK : LIGHT;
  ctx.scale(scale, scale);

  interface TextOptions {
    size?: number;
    bold?: boolean;
    align?: CanvasTextAlign;
    max?: number;
    color?: string;
    /** Reads upwards; `max` is then the height. */
    upright?: boolean;
    /** Cut short right away, so names in a list keep one size. */
    keepSize?: boolean;
  }

  /** Returns the drawn width. Too long: smaller first, then cut short. */
  function text(value: string, x: number, y: number, options: TextOptions = {}) {
    const { bold, align = 'left', max = RIGHT - LEFT, upright } = options;
    let size = options.size ?? 11.5;
    const smallest = options.keepSize ? size : size * 0.8;
    const setFont = () => {
      ctx.font = `${bold ? 700 : 400} ${size}px ${FAMILY}`;
    };
    ctx.fillStyle = options.color ?? color.ink;
    ctx.textAlign = align;
    setFont();
    while (ctx.measureText(value).width > max && size > smallest) {
      size -= 0.5;
      setFont();
    }
    let shown = value;
    if (ctx.measureText(shown).width > max) {
      const chars = [...value];
      while (chars.length && ctx.measureText(`${chars.join('')}…`).width > max) chars.pop();
      shown = `${chars.join('')}…`;
    }
    ctx.save();
    ctx.translate(x, y);
    if (upright) ctx.rotate(-Math.PI / 2);
    ctx.fillText(shown, 0, 0);
    ctx.restore();
    return ctx.measureText(shown).width;
  }

  function rect(x: number, y: number, width: number, height: number, fill: string) {
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, width, height);
  }

  function line(x1: number, y1: number, x2: number, y2: number, stroke: string, width = 1) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  rect(0, 0, W, H, color.paper);
  line(LEFT, 28, RIGHT, 28, color.line);
  const rangeWidth = text(card.range, RIGHT, 47, { align: 'right', max: 300 });
  text(card.title, LEFT, 47, {
    size: 13,
    bold: true,
    max: RIGHT - LEFT - rangeWidth - 16
  });

  function drawStats({ title, stats }: StatsSection, y: number) {
    if (title) text(title, LEFT, y + 22, { size: 12, bold: true });
    const first = y + (title ? 44 : 24);
    const width = (RIGHT - LEFT) / Math.max(4, stats.length);
    stats.forEach(({ label, value }, index) => {
      const x = LEFT + index * width;
      text(label, x, first, { size: 10, max: width - 10 });
      text(value, x, first + 21, { size: 17, bold: true, max: width - 10 });
    });
  }

  function drawTrend(section: TrendSection, y: number) {
    const top = y + 102;
    const bottom = top + plot;
    const panelWidth = 144;

    text(section.extremesLabel, 32, y + 77, {
      size: 10,
      align: 'center',
      upright: true,
      max: 52
    });
    text(section.columnsLabel, 32, bottom + 22, {
      size: 10,
      align: 'center',
      upright: true,
      max: 52
    });

    const whole = section.columns.map((column) => column.whole);
    section.panels.forEach(({ name, values, wholeNumbers }, index) => {
      const left = 56 + index * 180;
      const right = left + panelWidth;
      const width = panelWidth / values.length;
      const seam = width > 4 ? 1 : 0;
      const step = niceStep(Math.max(...values), wholeNumbers);
      const ends = values.length > 1 ? extremes(values, whole) : null;
      const fill = color.panels[index];

      ctx.font = `700 11.5px ${FAMILY}`;
      const labelWidth = Math.min(panelWidth, ctx.measureText(name).width + 22);
      ctx.fillStyle = color.ink;
      ctx.beginPath();
      ctx.roundRect(left + (panelWidth - labelWidth) / 2, y + 20, labelWidth, 23, 4);
      ctx.fill();
      text(name, left + panelWidth / 2, y + 35.5, {
        bold: true,
        align: 'center',
        color: color.paper,
        max: panelWidth - 12
      });
      line(left - 4, y + 58, right + 4, y + 58, color.scale);

      for (const column of ends || []) {
        rect(left + column * width, top, width, bottom - top, color.band);
      }
      for (let i = 1; i < 9; i += 1) {
        const at = bottom - (i * plot) / 9;
        if (i % 3) line(left, at, right, at, color.grid);
      }
      values.forEach((value, column) => {
        const height = (value / (step * 3)) * (bottom - top);
        rect(left + column * width + seam / 2, bottom - height, width - seam, height, fill);
      });
      if (values.length <= 16) {
        for (let i = 0; i <= values.length; i += 1) {
          // Narrow columns: the line would run through the label.
          const end = width < 16 ? bottom : bottom + 40;
          line(left + i * width, top, left + i * width, end, color.column, 0.7);
        }
      }
      for (let i = 0; i <= 3; i += 1) {
        const at = bottom - (i * plot) / 3;
        line(left - 4, at, right + 4, at, i ? color.scale : color.base);
        text(shortNumber(i * step), left - 9, at + 3.5, {
          size: 10,
          align: 'right',
          max: 26
        });
      }

      if (ends) {
        const keepIn = (x: number, room: number) =>
          Math.max(left + room, Math.min(right - room, x));
        let [high, low] = ends.map((column) => keepIn(left + (column + 0.5) * width, 18));
        if (Math.abs(high - low) < 56) {
          // Too close to stand over their own columns: side by side instead.
          const side = high < low ? -28 : 28;
          const middle = keepIn((high + low) / 2, 46);
          high = middle + side;
          low = middle - side;
        }
        [high, low].forEach((x, i) => {
          line(x - 18, y + 68, x + 18, y + 68, color.scale);
          line(x - 18, y + 87, x + 18, y + 87, color.scale);
          text(shortNumber(values[ends[i]]), x, y + 81.5, {
            size: 10.5,
            bold: true,
            align: 'center',
            max: 36
          });
        });
        line(Math.min(high, low) + 22, y + 77.5, Math.max(high, low) - 22, y + 77.5, fill, 2);
      }

      const every = Math.ceil(values.length / 12);
      section.columns.forEach(({ label }, column) => {
        if (column % every) return;
        text(label, left + (column + 0.5) * width + 3.5, bottom + 9, {
          size: 10,
          align: 'right',
          upright: true,
          max: 34
        });
      });
    });
  }

  function drawHeat(heat: HeatSection, heatTop: number) {
    const rowHeight = heatRowHeight(heat);
    ctx.font = `400 10px ${FAMILY}`;
    const legendWidths = heat.legend.map((label) => ctx.measureText(label).width + 26);
    let x = RIGHT + 12 - legendWidths.reduce((sum, width) => sum + width, 0);
    const headingRoom = x - LEFT - 14;
    heat.legend.forEach((label, level) => {
      rect(x, heatTop + 13, 10, 10, color.heat[level]);
      text(label, x + 14, heatTop + 21.5, { size: 10 });
      x += legendWidths[level];
    });
    text(heat.title, LEFT, heatTop + 22, {
      size: 12,
      bold: true,
      max: headingRoom
    });

    const gridLeft = 96;
    const gridTop = heatTop + 56;
    const cell = (522 - gridLeft) / heat.rows[0].cells.length;
    const gap = rowHeight > 14 ? 3 : rowHeight > 8 ? 2 : 0.5;
    for (const { column, label } of heat.ticks) {
      text(label, gridLeft + column * cell, gridTop - 8, { size: 10 });
    }
    text(heat.totalLabel, RIGHT, gridTop - 8, {
      size: 10,
      align: 'right',
      max: 60
    });
    const longest = Math.max(...heat.rows.map((row) => row.total));
    heat.rows.forEach((row, index) => {
      const y = gridTop + index * rowHeight;
      row.cells.forEach((value, column) => {
        if (value === null) return;
        const level = heat.steps.filter((step) => value >= step).length;
        rect(
          gridLeft + column * cell,
          y,
          cell - 1,
          rowHeight - gap,
          value ? color.heat[level] : color.empty
        );
      });
      if (!row.label) return;
      const middle = y + (rowHeight - gap) / 2 + 3.5;
      text(row.label, 88, middle, { size: 10, align: 'right', max: 40 });
      text(row.totalText, RIGHT, middle, {
        size: 10,
        align: 'right',
        bold: row.total === longest,
        max: 38
      });
    });
    if (heat.peak) {
      ctx.strokeStyle = color.panels[2];
      ctx.lineWidth = 2;
      ctx.strokeRect(
        gridLeft + heat.peak.column * cell,
        gridTop + heat.peak.row * rowHeight,
        cell - 1,
        rowHeight - gap
      );
    }
  }

  function drawSplit({ title, parts, detail }: SplitSection, y: number) {
    text(title, LEFT, y + 22, { size: 12, bold: true });
    const fills = [color.panels[0], color.heat[1], color.panels[2]];
    const width = (RIGHT - LEFT) / Math.max(3, parts.length);
    let x = LEFT;
    parts.forEach(({ label, share, text: value }, index) => {
      const length = share * (RIGHT - LEFT);
      rect(x, y + 34, Math.max(0, length - 1), 8, fills[index]);
      x += length;
      rect(LEFT + index * width, y + 53, 8, 8, fills[index]);
      text(`${label}  ${value}`, LEFT + index * width + 14, y + 61, {
        size: 11,
        max: width - 22
      });
    });
    if (detail) text(detail, LEFT, y + 79, { size: 10.5 });
  }

  function drawList({ title, note, rows }: ListSection, y: number) {
    const step = listStep(rows.length);
    const noteWidth = text(note, RIGHT, y + 22, { align: 'right', max: 200 });
    text(title, LEFT, y + 22, {
      size: 12,
      bold: true,
      max: RIGHT - LEFT - noteWidth - 16
    });
    const durationRight = RIGHT - (rows.some((row) => row.aside) ? 64 : 0);
    const withProgress = rows.some((row) => row.progress !== undefined);
    rows.forEach((row, index) => {
      const at = y + 54 + index * step;
      const width = text(row.duration, durationRight, at, {
        align: 'right',
        max: 110
      });
      text(row.name, LEFT, at, {
        size: 12,
        max: durationRight - LEFT - width - 24,
        keepSize: true
      });
      if (withProgress) rect(LEFT, at + 11, RIGHT - LEFT, 2.5, color.line);
      else line(LEFT, at + 12, RIGHT, at + 12, color.line);
      if (row.aside) text(row.aside, RIGHT, at, { bold: true, align: 'right', max: 58 });
      if (row.progress !== undefined) {
        rect(LEFT, at + 11, (RIGHT - LEFT) * row.progress, 2.5, color.panels[0]);
      }
    });
  }

  let y = HEADER;
  card.sections.forEach((section, index) => {
    line(LEFT, y, RIGHT, y, color.line);
    if (section.kind === 'stats') drawStats(section, y);
    else if (section.kind === 'trend') drawTrend(section, y);
    else if (section.kind === 'heat') drawHeat(section, y);
    else if (section.kind === 'split') drawSplit(section, y);
    else drawList(section, y);
    y += heights[index] + (section.kind === 'trend' ? plot : 0) + GAP;
  });

  const note = card.sections.flatMap((section) => (section.kind === 'heat' ? section.note : []))[0];
  if (note) {
    ctx.strokeStyle = color.panels[2];
    ctx.lineWidth = 2;
    ctx.strokeRect(LEFT + 1, H - 35, 9, 9);
    text(note, LEFT + 18, H - 26, { max: 400 });
  }
  text('AutoBook', RIGHT, H - 26, { bold: true, align: 'right' });
}
