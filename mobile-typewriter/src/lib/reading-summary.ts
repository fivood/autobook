// What the statistics page shows, computed from this device's own record plus
// the synced state of the others. Pure: scripts/check-stats.ts runs it.

import type { LocalStats, RemoteState } from './sync-client';

/**
 * One name per book. The desktop app keys a .txt / .md by its full file name
 * while this PWA dropped the extension until 2027-01, so a book read on both
 * has rows under two names, and the worker has no way to rename either.
 */
export function cleanTitle(title: string): string {
  return title
    .normalize('NFC')
    .replace(/\.(txt|md|markdown|epub|pdf|mobi|azw3|htmlz)$/i, '')
    .trim();
}

export interface DayRow {
  book: string;
  /** YYYY-MM-DD */
  date: string;
  seconds: number;
  chars: number;
  ttsSeconds: number;
  twSeconds: number;
}

export type Range = 'week' | 'month' | 'year' | 'all';
export const RANGES: Range[] = ['week', 'month', 'year', 'all'];

export interface Bar {
  /** First day the bar covers. */
  date: string;
  unit: 'day' | 'month' | 'year';
  seconds: number;
}

export interface BookTotal {
  book: string;
  seconds: number;
  chars: number;
}

export interface DayTotal {
  date: string;
  seconds: number;
  chars: number;
  books: BookTotal[];
}

export interface Summary {
  seconds: number;
  chars: number;
  ttsSeconds: number;
  twSeconds: number;
  /** What's left: turned or scrolled by hand, or not attributed by the app
   * version that recorded it. */
  manualSeconds: number;
  /** Most read first. */
  books: BookTotal[];
  /** Latest first; only days with reading. */
  days: DayTotal[];
  bars: Bar[];
}

const pad = (n: number) => String(n).padStart(2, '0');

export function dateKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local midnight; `new Date('2027-01-02')` would be UTC. */
export function parseDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** By calendar, not by adding 24 h, which misses a day at a DST change. */
export function addDays(key: string, n: number): string {
  const d = parseDateKey(key);
  d.setDate(d.getDate() + n);
  return dateKey(d);
}

export function mergeDays(
  local: LocalStats,
  remote: RemoteState | undefined,
  device: string
): DayRow[] {
  const rows = new Map<string, DayRow>();
  const rowFor = (title: string, date: string) => {
    const book = cleanTitle(title);
    const key = `${date} ${book}`;
    let row = rows.get(key);
    if (!row) {
      row = { book, date, seconds: 0, chars: 0, ttsSeconds: 0, twSeconds: 0 };
      rows.set(key, row);
    }
    return row;
  };

  for (const [title, days] of Object.entries(local.books)) {
    for (const [date, sec] of Object.entries(days)) rowFor(title, date).seconds += sec;
  }
  for (const [title, days] of Object.entries(local.booksChars ?? {})) {
    for (const [date, chars] of Object.entries(days)) rowFor(title, date).chars += chars;
  }
  for (const [title, days] of Object.entries(local.modes ?? {})) {
    for (const [date, split] of Object.entries(days)) {
      rowFor(title, date).twSeconds += split.twSeconds || 0;
    }
  }
  // This device's share of the remote state is the same reading as above.
  for (const [title, days] of Object.entries(remote?.books ?? {})) {
    for (const [date, day] of Object.entries(days)) {
      const row = rowFor(title, date);
      for (const [id, sec] of Object.entries(day.clients ?? {})) {
        if (id !== device) row.seconds += sec;
      }
      for (const [id, chars] of Object.entries(day.charsClients ?? {})) {
        if (id !== device) row.chars += chars;
      }
      for (const [id, split] of Object.entries(day.modes ?? {})) {
        if (id === device) continue;
        row.ttsSeconds += split.ttsSeconds || 0;
        row.twSeconds += split.twSeconds || 0;
      }
    }
  }
  return [...rows.values()].filter((row) => row.seconds > 0 || row.chars > 0);
}

/** First day of the range; weeks start on Monday, as on the desktop. */
export function rangeStart(range: Range, today: string): string {
  if (range === 'week') return addDays(today, -((parseDateKey(today).getDay() + 6) % 7));
  if (range === 'month') return `${today.slice(0, 7)}-01`;
  if (range === 'year') return `${today.slice(0, 4)}-01-01`;
  return '';
}

function emptyBars(range: Range, from: string, today: string): Bar[] {
  const bars: Bar[] = [];
  if (range === 'week' || range === 'month') {
    const days =
      range === 'week'
        ? 7
        : new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0).getDate();
    for (let i = 0; i < days; i++) bars.push({ date: addDays(from, i), unit: 'day', seconds: 0 });
    return bars;
  }
  const firstYear = Number(from.slice(0, 4));
  const lastYear = Number(today.slice(0, 4));
  const firstMonth = range === 'year' ? 1 : Number(from.slice(5, 7));
  const lastMonth = range === 'year' ? 12 : Number(today.slice(5, 7));
  // Two years of months is as many bars as a phone can show.
  if ((lastYear - firstYear) * 12 + lastMonth - firstMonth >= 24) {
    for (let y = firstYear; y <= lastYear; y++) {
      bars.push({ date: `${y}-01-01`, unit: 'year', seconds: 0 });
    }
    return bars;
  }
  for (let y = firstYear; y <= lastYear; y++) {
    for (let m = y === firstYear ? firstMonth : 1; m <= (y === lastYear ? lastMonth : 12); m++) {
      bars.push({ date: `${y}-${pad(m)}-01`, unit: 'month', seconds: 0 });
    }
  }
  return bars;
}

const byMostRead = (a: BookTotal, b: BookTotal) => b.seconds - a.seconds || b.chars - a.chars;

export function summarize(rows: DayRow[], range: Range, today: string): Summary {
  const start = rangeStart(range, today);
  // A device with its clock ahead can have pushed "tomorrow".
  const included = rows.filter((row) => row.date >= start && row.date <= today);
  const books = new Map<string, BookTotal>();
  const days = new Map<string, DayTotal>();
  const from = start || included.reduce((min, row) => (row.date < min ? row.date : min), today);
  const bars = emptyBars(range, from, today);
  const keyLength = { day: 10, month: 7, year: 4 }[bars[0].unit];
  const barByKey = new Map(bars.map((bar) => [bar.date.slice(0, keyLength), bar]));
  const total = { seconds: 0, chars: 0, ttsSeconds: 0, twSeconds: 0 };

  for (const row of included) {
    total.seconds += row.seconds;
    total.chars += row.chars;
    total.ttsSeconds += row.ttsSeconds;
    total.twSeconds += row.twSeconds;

    const book = books.get(row.book) ?? { book: row.book, seconds: 0, chars: 0 };
    book.seconds += row.seconds;
    book.chars += row.chars;
    books.set(row.book, book);

    const day = days.get(row.date) ?? { date: row.date, seconds: 0, chars: 0, books: [] };
    day.seconds += row.seconds;
    day.chars += row.chars;
    day.books.push({ book: row.book, seconds: row.seconds, chars: row.chars });
    days.set(row.date, day);

    const bar = barByKey.get(row.date.slice(0, keyLength));
    if (bar) bar.seconds += row.seconds;
  }

  for (const day of days.values()) day.books.sort(byMostRead);
  return {
    ...total,
    manualSeconds: Math.max(0, total.seconds - total.ttsSeconds - total.twSeconds),
    books: [...books.values()].sort(byMostRead),
    days: [...days.values()].sort((a, b) => (a.date < b.date ? 1 : -1)),
    bars
  };
}

/** Consecutive days with reading. `current` survives until a whole day has
 * been missed, so it doesn't read 0 every morning. */
export function streaks(rows: DayRow[], today: string): { current: number; longest: number } {
  const dates = new Set(rows.filter((row) => row.seconds > 0).map((row) => row.date));
  let longest = 0;
  for (const date of dates) {
    if (dates.has(addDays(date, -1))) continue;
    let length = 1;
    while (dates.has(addDays(date, length))) length += 1;
    longest = Math.max(longest, length);
  }
  let current = 0;
  let day = dates.has(today) ? today : addDays(today, -1);
  while (dates.has(day)) {
    current += 1;
    day = addDays(day, -1);
  }
  return { current, longest };
}

/** Upper bounds in seconds of the calendar's shades: under 15 min, 30 min, 1 h,
 * 2 h, and over. */
const HEAT_STEPS = [15, 30, 60, 120].map((min) => min * 60);

export interface HeatDay {
  date: string;
  seconds: number;
  /** 0 = nothing read, 1–5 = shade. */
  level: number;
}

/** The last 53 weeks as columns of Monday…Sunday; the last one stops today. */
export function heatWeeks(rows: DayRow[], today: string): HeatDay[][] {
  const seconds = new Map<string, number>();
  for (const row of rows) seconds.set(row.date, (seconds.get(row.date) || 0) + row.seconds);
  const weeks: HeatDay[][] = [];
  let date = addDays(rangeStart('week', today), -52 * 7);
  while (date <= today) {
    const week: HeatDay[] = [];
    for (let i = 0; i < 7 && date <= today; i++) {
      const value = seconds.get(date) || 0;
      const level = value ? HEAT_STEPS.filter((step) => value >= step).length + 1 : 0;
      week.push({ date, seconds: value, level });
      date = addDays(date, 1);
    }
    weeks.push(week);
  }
  return weeks;
}
