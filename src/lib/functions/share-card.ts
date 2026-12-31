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

import { extremes, niceStep } from '$lib/components/statistics/statistics-year/share-range';

export interface ShareCardPanel {
  name: string;
  values: number[];
  /** Counts of whole things: no half days on the axis. */
  wholeNumbers?: boolean;
}

export interface ShareCardBook {
  name: string;
  duration: string;
  /** 0–1; undefined when the position isn't known. */
  progress?: number;
  progressLabel?: string;
}

export interface ShareCard {
  title: string;
  range: string;
  extremesLabel: string;
  columnsLabel: string;
  columns: { label: string; whole: boolean }[];
  panels: ShareCardPanel[];
  heat: {
    title: string;
    /** Six labels, lightest first. */
    legend: string[];
    /** Lower bounds of levels two to six. */
    steps: number[];
    ticks: { column: number; label: string }[];
    totalLabel: string;
    /** Rows too thin for a line of text come without a label. */
    rows: { label: string; cells: (number | null)[]; total: number; totalText: string }[];
    peak?: { row: number; column: number };
  };
  booksTitle: string;
  booksNote: string;
  books: ShareCardBook[];
  note: string;
}

export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1440;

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
const H = 800;
const LEFT = 52;
const RIGHT = 564;
const FAMILY = `'Noto Sans SC', 'Noto Sans JP', sans-serif`;

/** Three to four figures at most: 312, 26.4, 0.18. */
export function shortNumber(value: number): string {
  if (value >= 100) return Math.round(value).toLocaleString('en-US');
  return String(value >= 1 || value === 0 ? +value.toFixed(1) : +value.toPrecision(2));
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
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const context = canvas.getContext('2d');
  if (!context) return;
  const ctx = context;
  const color = dark ? DARK : LIGHT;
  ctx.scale(CARD_WIDTH / W, CARD_HEIGHT / H);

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
  line(LEFT, 58, RIGHT, 58, color.line);
  const rangeWidth = text(card.range, RIGHT, 47, { align: 'right', max: 300 });
  text(card.title, LEFT, 47, { size: 13, bold: true, max: RIGHT - LEFT - rangeWidth - 16 });

  // The books and the grid take what their rows need; the columns get the rest.
  const booksTop = card.books.length ? 713 - card.books.length * 40 : 762;
  const { heat } = card;
  const rowHeight = Math.min(20, 140 / heat.rows.length);
  const heatTop = booksTop - 22 - (rowHeight * heat.rows.length + 56);
  const top = 160;
  const bottom = heatTop - 62;
  const panelWidth = 144;

  text(card.extremesLabel, 32, 135, { size: 10, align: 'center', upright: true, max: 52 });
  text(card.columnsLabel, 32, bottom + 22, { size: 10, align: 'center', upright: true, max: 52 });

  const whole = card.columns.map((column) => column.whole);
  card.panels.forEach(({ name, values, wholeNumbers }, index) => {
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
    ctx.roundRect(left + (panelWidth - labelWidth) / 2, 78, labelWidth, 23, 4);
    ctx.fill();
    text(name, left + panelWidth / 2, 93.5, {
      bold: true,
      align: 'center',
      color: color.paper,
      max: panelWidth - 12
    });
    line(left - 4, 116, right + 4, 116, color.scale);

    for (const column of ends || []) {
      rect(left + column * width, top, width, bottom - top, color.band);
    }
    for (let i = 1; i < 9; i += 1) {
      const y = bottom - (i * (bottom - top)) / 9;
      if (i % 3) line(left, y, right, y, color.grid);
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
      const y = bottom - (i * (bottom - top)) / 3;
      line(left - 4, y, right + 4, y, i ? color.scale : color.base);
      text(shortNumber(i * step), left - 9, y + 3.5, { size: 10, align: 'right', max: 26 });
    }

    if (ends) {
      const keepIn = (x: number, room: number) => Math.max(left + room, Math.min(right - room, x));
      let [high, low] = ends.map((column) => keepIn(left + (column + 0.5) * width, 18));
      if (Math.abs(high - low) < 56) {
        // Too close to stand over their own columns: side by side instead.
        const side = high < low ? -28 : 28;
        const middle = keepIn((high + low) / 2, 46);
        high = middle + side;
        low = middle - side;
      }
      [high, low].forEach((x, i) => {
        line(x - 18, 126, x + 18, 126, color.scale);
        line(x - 18, 145, x + 18, 145, color.scale);
        text(shortNumber(values[ends[i]]), x, 139.5, {
          size: 10.5,
          bold: true,
          align: 'center',
          max: 36
        });
      });
      line(Math.min(high, low) + 22, 135.5, Math.max(high, low) - 22, 135.5, fill, 2);
    }

    const every = Math.ceil(values.length / 12);
    card.columns.forEach(({ label }, column) => {
      if (column % every) return;
      text(label, left + (column + 0.5) * width + 3.5, bottom + 9, {
        size: 10,
        align: 'right',
        upright: true,
        max: 34
      });
    });
  });

  // Shaded cells.
  line(LEFT, heatTop, RIGHT, heatTop, color.line);
  ctx.font = `400 10px ${FAMILY}`;
  const legendWidths = heat.legend.map((label) => ctx.measureText(label).width + 26);
  let x = RIGHT + 12 - legendWidths.reduce((sum, width) => sum + width, 0);
  const headingRoom = x - LEFT - 14;
  heat.legend.forEach((label, level) => {
    rect(x, heatTop + 13, 10, 10, color.heat[level]);
    text(label, x + 14, heatTop + 21.5, { size: 10 });
    x += legendWidths[level];
  });
  text(heat.title, LEFT, heatTop + 22, { size: 12, bold: true, max: headingRoom });

  const gridLeft = 96;
  const gridTop = heatTop + 56;
  const cell = (522 - gridLeft) / heat.rows[0].cells.length;
  const gap = rowHeight > 14 ? 3 : rowHeight > 8 ? 2 : 0.5;
  for (const { column, label } of heat.ticks) {
    text(label, gridLeft + column * cell, gridTop - 8, { size: 10 });
  }
  text(heat.totalLabel, RIGHT, gridTop - 8, { size: 10, align: 'right', max: 60 });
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

  if (card.books.length) {
    line(LEFT, booksTop, RIGHT, booksTop, color.line);
    const noteWidth = text(card.booksNote, RIGHT, booksTop + 22, { align: 'right', max: 200 });
    text(card.booksTitle, LEFT, booksTop + 22, {
      size: 12,
      bold: true,
      max: RIGHT - LEFT - noteWidth - 16
    });
    const withProgress = card.books.some((book) => book.progress !== undefined);
    const durationRight = RIGHT - (withProgress ? 64 : 0);
    card.books.forEach((book, index) => {
      const y = booksTop + 54 + index * 40;
      const width = text(book.duration, durationRight, y, { align: 'right', max: 110 });
      text(book.name, LEFT, y, {
        size: 12,
        max: durationRight - LEFT - width - 24,
        keepSize: true
      });
      if (withProgress) rect(LEFT, y + 11, RIGHT - LEFT, 2.5, color.line);
      else line(LEFT, y + 12, RIGHT, y + 12, color.line);
      if (book.progress === undefined) return;
      text(book.progressLabel || '', RIGHT, y, { bold: true, align: 'right', max: 58 });
      rect(LEFT, y + 11, (RIGHT - LEFT) * book.progress, 2.5, color.panels[0]);
    });
  }

  if (card.note) {
    ctx.strokeStyle = color.panels[2];
    ctx.lineWidth = 2;
    ctx.strokeRect(LEFT + 1, 765, 9, 9);
    text(card.note, LEFT + 18, 774, { max: 400 });
  }
  text('AutoBook', RIGHT, 774, { bold: true, align: 'right' });
}
