/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, AutoBook Authors
 * All rights reserved.
 *
 * The numbers behind the share picture, for any range of days. Pure: labels,
 * units and colours are the dialog's business.
 */

import type { BooksDbStatistic } from '$lib/data/database/books-db/versions/books-db';

export type BucketMode = 'day' | 'week' | 'month' | 'year';

export interface Bucket {
  startKey: string;
  seconds: number;
  days: number;
  chars: number;
  pages: number;
  /** False for a month (week, year) the range cuts through: its low value says
   * nothing, so it can't be the lowest one. */
  whole: boolean;
}

export interface HeatRow {
  /** First day of the row, or the weekday (0 = Sunday) for the hour grid. */
  key: string | number;
  /** null: not in the range, or no such day. */
  cells: (number | null)[];
  total: number;
}

const DAY = 86_400_000;

// UTC throughout: these are calendar days, and a DST change must not make one
// of them 23 hours long.
const toMs = (key: string) => Date.parse(`${key}T00:00:00Z`);
const toKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function* eachDay(startKey: string, endKey: string) {
  const end = toMs(endKey);
  for (let ms = toMs(startKey); ms <= end; ms += DAY) yield toKey(ms);
}

export const countDays = (startKey: string, endKey: string) =>
  Math.round((toMs(endKey) - toMs(startKey)) / DAY) + 1;

export function bucketMode(startKey: string, endKey: string): BucketMode {
  const days = countDays(startKey, endKey);
  if (days <= 31) return 'day';
  if (days <= 125) return 'week';
  return days <= 750 ? 'month' : 'year';
}

function fullLength(mode: BucketMode, key: string) {
  const [year, month] = key.split('-').map(Number);
  if (mode === 'day') return 1;
  if (mode === 'week') return 7;
  if (mode === 'month') return new Date(Date.UTC(year, month, 0)).getUTCDate();
  return countDays(`${year}-01-01`, `${year}-12-31`);
}

export function bucketRange(
  statistics: BooksDbStatistic[],
  startKey: string,
  endKey: string
): Bucket[] {
  const mode = bucketMode(startKey, endKey);
  const perDay = new Map<string, BooksDbStatistic[]>();
  for (const row of statistics) {
    if (row.dateKey < startKey || row.dateKey > endKey) continue;
    const rows = perDay.get(row.dateKey);
    if (rows) rows.push(row);
    else perDay.set(row.dateKey, [row]);
  }

  const buckets: Bucket[] = [];
  let current: string | number | undefined;
  let length = 0;
  let index = 0;
  const close = () => {
    const last = buckets[buckets.length - 1];
    if (last) last.whole = length === fullLength(mode, last.startKey);
  };
  for (const key of eachDay(startKey, endKey)) {
    const id =
      mode === 'day'
        ? key
        : mode === 'week'
          ? Math.floor(index / 7)
          : key.slice(0, mode === 'month' ? 7 : 4);
    if (id !== current) {
      close();
      current = id;
      length = 0;
      buckets.push({ startKey: key, seconds: 0, days: 0, chars: 0, pages: 0, whole: true });
    }
    const bucket = buckets[buckets.length - 1];
    let seconds = 0;
    for (const row of perDay.get(key) || []) {
      seconds += row.readingTime || 0;
      // The tracker records a page total only for books measured in pages, and
      // their pages as characters too.
      const pages = row.sectionsTotal ? row.sectionsRead || 0 : 0;
      bucket.pages += pages;
      bucket.chars += pages ? 0 : row.charactersRead || 0;
    }
    bucket.seconds += seconds;
    if (seconds) bucket.days += 1;
    length += 1;
    index += 1;
  }
  close();
  return buckets;
}

/** Positions of the highest and the lowest value, or null when they are the same. */
export function extremes(values: number[], whole: boolean[]): [number, number] | null {
  const high = values.indexOf(Math.max(...values));
  const candidates = values.map((_, i) => i).filter((i) => whole[i] && i !== high);
  if (!candidates.length) return null;
  const low = candidates.reduce((best, i) => (values[i] < values[best] ? i : best));
  return values[low] < values[high] ? [high, low] : null;
}

/** Three steps of a round number that hold `max`. */
export function niceStep(max: number, wholeNumbers = false): number {
  if (max <= 0) return 1;
  const unit = 10 ** Math.floor(Math.log10(max / 3));
  const factor = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((f) => f * unit * 3 >= max * (1 - 1e-9)) ?? 10;
  return wholeNumbers ? Math.ceil(factor * unit) : factor * unit;
}

/** Average seconds per hour of the week. `matrix` is the [weekday][hour] sum. */
export function hourRows(
  matrix: number[][],
  startKey: string,
  endKey: string,
  firstDayOfWeek = 1
): HeatRow[] {
  const occurrences = new Array<number>(7).fill(0);
  for (const key of eachDay(startKey, endKey)) occurrences[new Date(toMs(key)).getUTCDay()] += 1;
  return Array.from({ length: 7 }, (_, i) => (i + firstDayOfWeek) % 7).map((weekday) => {
    const count = occurrences[weekday];
    const cells = matrix[weekday].map((seconds) => (count ? seconds / count : null));
    return {
      key: weekday,
      cells,
      total: cells.reduce<number>((sum, value) => sum + (value ?? 0), 0)
    };
  });
}

/** Past this many months a day is thinner than a line, so rows become years. */
const MAX_MONTH_ROWS = 36;

/** One row per month with a cell per day; for long ranges, years and months. */
export function dateRows(
  statistics: BooksDbStatistic[],
  startKey: string,
  endKey: string
): { byDay: boolean; rows: HeatRow[] } {
  const perDay = new Map<string, number>();
  for (const { dateKey, readingTime } of statistics) {
    perDay.set(dateKey, (perDay.get(dateKey) || 0) + (readingTime || 0));
  }
  const build = (rowLength: number, columns: number) => {
    const rows: HeatRow[] = [];
    let current = '';
    for (const key of eachDay(startKey, endKey)) {
      const id = key.slice(0, rowLength);
      if (id !== current) {
        current = id;
        rows.push({ key, cells: new Array<number | null>(columns).fill(null), total: 0 });
      }
      const row = rows[rows.length - 1];
      // The part of the date right after the row's own: month, or day.
      const column = Number(key.slice(rowLength + 1, rowLength + 3)) - 1;
      const seconds = perDay.get(key) || 0;
      row.cells[column] = (row.cells[column] || 0) + seconds;
      row.total += seconds;
    }
    return rows;
  };
  const rows = build(7, 31);
  return rows.length <= MAX_MONTH_ROWS
    ? { byDay: true, rows }
    : { byDay: false, rows: build(4, 12) };
}

export function deepest(rows: HeatRow[]): { row: number; column: number; value: number } | null {
  let best: { row: number; column: number; value: number } | null = null;
  rows.forEach(({ cells }, row) =>
    cells.forEach((value, column) => {
      if (value && value > (best?.value ?? 0)) best = { row, column, value };
    })
  );
  return best;
}
