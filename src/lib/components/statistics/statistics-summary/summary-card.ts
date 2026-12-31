/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, AutoBook Authors
 * All rights reserved.
 *
 * The blocks of the summary, one from each statistics tab. The page lists them
 * and the share picture draws the same ones, so the two cannot disagree.
 */

import {
  computeAuthorsList,
  UNKNOWN_AUTHOR_KEY,
  type BookMeta
} from '$lib/components/statistics/books-summary';
import {
  computePeriodSummary,
  type PeriodSummary
} from '$lib/components/statistics/session-summary';
import { resolvePeriod } from '$lib/components/statistics/statistics-period';
import {
  bucketMode,
  bucketRange,
  dateRows,
  deepest,
  hourRows
} from '$lib/components/statistics/statistics-summary/share-range';
import {
  bookStructure,
  playbackSplit,
  weekSplit
} from '$lib/components/statistics/statistics-summary/summary-extras';
import { bookLabelNow, shownTitleNow } from '$lib/data/book-identity';
import type {
  BooksDbBookMetadata,
  BooksDbManualBook,
  BooksDbSession,
  BooksDbStatistic
} from '$lib/data/database/books-db/versions/books-db';
import type { HighlightStatsSummary } from '$lib/functions/highlight-stats';
import {
  shortNumber,
  type CardSection,
  type HeatSection,
  type ListSection,
  type ShareCard,
  type SplitSection,
  type StatsSection,
  type TrendSection
} from '$lib/functions/share-card';
import { getDateKey } from '$lib/functions/statistic-util';
import { tImmediate as t } from '$lib/i18n';

export const SUMMARY_BLOCKS = [
  'overview',
  'trend',
  'hours',
  'playback',
  'books',
  'authors',
  'notes',
  'structure'
] as const;
export type SummaryBlock = (typeof SUMMARY_BLOCKS)[number];

export interface SummaryInput {
  /** Date keys; clipped to the days there can be records for. */
  startDate: string;
  endDate: string;
  startDayHours: number;
  firstDayOfWeek: number;
  /** Already cut to the title filter, like `sessions`. */
  statistics: BooksDbStatistic[];
  sessions: BooksDbSession[];
  highlights: HighlightStatsSummary | null;
  dataMetas: BookMeta[];
  bookMetadata: BooksDbBookMetadata[];
  manualBooks: BooksDbManualBook[];
  hidden: Set<string>;
  grid: 'hour' | 'date';
  /** How many rows the two lists have. */
  bookLimit: number;
  authorLimit: number;
  withProgress: boolean;
  locale: string;
}

type Section = StatsSection | TrendSection | HeatSection | SplitSection | ListSection;

export interface Summary {
  card: ShareCard;
  from: string;
  to: string;
  /** Switched on, but with nothing to show for these days. */
  empty: SummaryBlock[];
  /** No sessions, so the grid can only go by date. */
  noHours: boolean;
  /** Time that isn't in the hour grid; '' when it is next to nothing. */
  withoutHours: string;
  week: { weekday: string; weekend: string };
}

const HOUR = 3600;
/** Axes are in English in every language: Jan and Mon are the shortest. */
const AXIS = 'en';

// Lower bounds of the second to the sixth shade. The hour grid has a finer
// set too: averaged over every week, light reading never leaves the palest.
const HOUR_STEPS = {
  steps: [2, 5, 10, 15, 20],
  legend: '<2|<5|<10|<15|<20|20+ min'
};
const FINE_HOUR_STEPS = {
  steps: [1, 2, 4, 6, 8],
  legend: '<1|<2|<4|<6|<8|8+ min'
};
const DAY_STEPS = {
  steps: [15, 30, 60, 90, 120],
  legend: '<15m|<30m|<1h|<1.5h|<2h|2h+'
};
const MONTH_STEPS = {
  steps: [120, 300, 600, 1200, 2400],
  legend: '<2h|<5h|<10h|<20h|<40h|40h+'
};
const shades = ({ steps, legend }: typeof HOUR_STEPS) => ({
  steps: steps.map((minutes) => minutes * 60),
  legend: legend.split('|')
});
const FORMATS = {
  full: { year: 'numeric', month: 'short', day: 'numeric' },
  yearMonth: { year: '2-digit', month: 'short' },
  monthDay: { month: 'numeric', day: 'numeric' },
  dayName: { month: 'short', day: 'numeric' },
  month: { month: 'short' },
  day: { day: 'numeric' },
  year: { year: 'numeric' }
} satisfies Record<string, Intl.DateTimeFormatOptions>;

function formatter(format: keyof typeof FORMATS, locale: string) {
  return new Intl.DateTimeFormat(locale, {
    ...FORMATS[format],
    timeZone: 'UTC'
  });
}

const asDate = (key: string) => new Date(`${key}T00:00:00Z`);

function formatKey(key: string, format: keyof typeof FORMATS, locale: string) {
  return formatter(format, locale).format(asDate(key));
}

function duration(seconds: number) {
  return seconds < HOUR
    ? `${Math.round(seconds / 60)} ${t('stats.year.share.minutes')}`
    : `${shortNumber(seconds / HOUR)} ${t('stats.year.share.hours')}`;
}

/** A share that isn't zero must not read "0%" (1h15m of 620h did). */
const percent = (share: number) =>
  share > 0 && share < 0.005 ? '<1%' : `${Math.round(share * 100)}%`;

const bookCount = (n: number) =>
  n === 1 ? t('stats.block.oneBook') : t('stats.year.books', { n });

function heatSection(
  data: PeriodSummary,
  kind: 'hour' | 'date',
  range: { from: string; to: string; hoursSince: string },
  { statistics, firstDayOfWeek, locale }: SummaryInput
): HeatSection {
  const { from, to, hoursSince } = range;
  if (kind === 'hour' && data.sessionStats) {
    const start = hoursSince > from ? hoursSince : from;
    const rows = hourRows(data.sessionStats.dowHourMatrix, start, to, firstDayOfWeek);
    const weekday = (day: number, width: 'short' | 'long', language = locale) =>
      // 2023-01-01 was a Sunday.
      new Intl.DateTimeFormat(language, {
        weekday: width,
        timeZone: 'UTC'
      }).format(new Date(Date.UTC(2023, 0, 1 + day)));
    const peak = deepest(rows);
    const missing = !!data.firstDay && data.firstDay.dateKey < start;
    return {
      kind: 'heat',
      title:
        t('stats.year.share.hourTitle') +
        (missing
          ? ` · ${t('stats.year.share.since', { date: formatKey(start, 'dayName', locale) })}`
          : ''),
      ...shades((peak?.value ?? 0) < 12 * 60 ? FINE_HOUR_STEPS : HOUR_STEPS),
      ticks: [0, 3, 6, 9, 12, 15, 18, 21].map((hour) => ({
        column: hour,
        label: String(hour)
      })),
      totalLabel: t('stats.year.share.perDay'),
      rows: rows.map((row) => ({
        label: weekday(Number(row.key), 'short', AXIS),
        cells: row.cells,
        total: row.total,
        totalText: String(Math.round(row.total / 60))
      })),
      peak: peak ?? undefined,
      note: peak
        ? t('stats.year.share.hourPeak', {
            day: weekday(Number(rows[peak.row].key), locale === 'zh' ? 'short' : 'long'),
            hour: new Intl.DateTimeFormat(locale, {
              hour: 'numeric',
              hour12: true,
              // Without it Chinese says 下午 for ten at night.
              ...(locale === 'zh' ? { dayPeriod: 'short' as const } : {})
            })
              .format(new Date(2026, 0, 1, peak.column))
              .replace('时', '点'),
            n: Math.max(1, Math.round(peak.value / 60))
          })
        : ''
    };
  }

  const { byDay, rows } = dateRows(statistics, from, to);
  const peak = deepest(rows);
  const manyYears = from.slice(0, 4) !== to.slice(0, 4);
  const rowKey = (row: number) => String(rows[row].key);
  const peakKey =
    peak &&
    (byDay
      ? `${rowKey(peak.row).slice(0, 7)}-${String(peak.column + 1).padStart(2, '0')}`
      : `${rowKey(peak.row).slice(0, 4)}-${String(peak.column + 1).padStart(2, '0')}-01`);
  return {
    kind: 'heat',
    title: t(byDay ? 'stats.year.share.dateTitle' : 'stats.year.share.monthTitle'),
    ...shades(byDay ? DAY_STEPS : MONTH_STEPS),
    ticks: byDay
      ? [1, 5, 10, 15, 20, 25, 30].map((day) => ({
          column: day - 1,
          label: formatKey(`2026-01-${String(day).padStart(2, '0')}`, 'day', AXIS)
        }))
      : Array.from({ length: 12 }, (_, month) => ({
          column: month,
          label: formatKey(`2026-${String(month + 1).padStart(2, '0')}-01`, 'month', AXIS)
        })),
    totalLabel: t('stats.year.share.total'),
    rows: rows.map((row, index) => {
      const key = String(row.key);
      const month = Number(key.slice(5, 7));
      // Past 14 rows there is room for one label in three: the quarters.
      const quarters = byDay && rows.length > 14;
      const first = quarters ? index < 3 : index === 0;
      const showYear = manyYears && (first || month === 1);
      return {
        label:
          quarters && month % 3 !== 1
            ? ''
            : formatKey(key, byDay ? (showYear ? 'yearMonth' : 'month') : 'year', AXIS),
        cells: row.cells,
        total: row.total,
        totalText: shortNumber(row.total / HOUR)
      };
    }),
    peak: peak ?? undefined,
    note:
      peak && peakKey
        ? t('stats.year.share.datePeak', {
            date: byDay
              ? formatKey(peakKey, manyYears ? 'full' : 'dayName', locale)
              : formatKey(peakKey, 'yearMonth', locale),
            time: duration(peak.value)
          })
        : ''
  };
}

/** Null when nothing was read in the period. */
export function buildSummary(input: SummaryInput): Summary | null {
  const { startDayHours, statistics, sessions, highlights, hidden, locale } = input;
  const todayKey = getDateKey(startDayHours);
  const firstKey = statistics.reduce(
    (first, { dateKey }) => (dateKey < first ? dateKey : first),
    todayKey
  );
  // Months before the first record would only be empty columns.
  const from = input.startDate < firstKey ? firstKey : input.startDate;
  const to = input.endDate > todayKey ? todayKey : input.endDate;
  const period = from <= to ? resolvePeriod(from, to, startDayHours) : null;
  if (!period) return null;
  const { endTs } = period;
  const data = computePeriodSummary({ period, statistics, sessions });
  if (!data.totalSeconds) return null;

  const rows = statistics.filter(({ dateKey }) => dateKey >= from && dateKey <= to);
  const finished = new Set(rows.filter((row) => row.completedBook).map((row) => row.title));
  const buckets = bucketRange(rows, from, to);
  const pages = buckets.reduce((sum, bucket) => sum + bucket.pages, 0);
  // Characters are counted in ten-thousands in Chinese and Japanese.
  const charUnit = locale === 'en' ? 1000 : 10_000;
  const chars = buckets.reduce((sum, bucket) => sum + bucket.chars, 0);
  /** Hours of the day are known only since sessions are recorded. */
  const hoursSince = sessions.length
    ? getDateKey(
        startDayHours,
        new Date(sessions.reduce((first, s) => Math.min(first, s.startTs), Infinity))
      )
    : '';
  const noHours = !data.sessionStats;
  const kind = noHours ? 'date' : input.grid;
  // Time added by hand or imported has a date but no hour.
  const lost =
    kind === 'hour'
      ? rows.reduce(
          (sum, { dateKey, readingTime }) =>
            dateKey >= hoursSince ? sum + (readingTime || 0) : sum,
          0
        ) - (data.sessionStats?.totalSeconds ?? 0)
      : 0;

  const build: Record<SummaryBlock, () => Section | null> = {
    overview: () => ({
      kind: 'stats',
      title: '',
      stats: [
        {
          label: t('stats.summary.totalTime'),
          value: duration(data.totalSeconds)
        },
        { label: t('stats.summary.readDays'), value: String(data.activeDays) },
        ...(chars || !pages
          ? [
              {
                label: t('stats.summary.totalChars'),
                value: t('stats.block.chars', {
                  n: shortNumber(chars / charUnit)
                })
              }
            ]
          : []),
        ...(pages ? [{ label: t('stats.block.panelPages'), value: shortNumber(pages) }] : []),
        {
          label: t('stats.summary.completedBooks'),
          value: String(finished.size)
        }
      ]
    }),
    trend: () => trendSection(),
    hours: () => heatSection(data, kind, { from, to, hoursSince }, input),
    playback: () => {
      const split = playbackSplit(rows);
      if (!split.tts && !split.typewriter) return null;
      const total = split.manual + split.tts + split.typewriter;
      return {
        kind: 'split',
        title: t('stats.block.playback'),
        parts: (['manual', 'tts', 'typewriter'] as const)
          .filter((key) => split[key])
          .map((key) => ({
            label: t(`stats.year.${key}`),
            share: split[key] / total,
            text: `${duration(split[key])} · ${percent(split[key] / total)}`
          })),
        detail: ''
      };
    },
    books: () => bookSection(),
    authors: () => {
      const authors = computeAuthorsList({ ...input, period }).filter(
        ({ author, seconds }) => author !== UNKNOWN_AUTHOR_KEY && seconds >= 60
      );
      if (!authors.length) return null;
      return {
        kind: 'list',
        title: t('stats.block.authors'),
        note:
          authors.length === 1
            ? t('stats.block.oneAuthor')
            : t('stats.block.authorCount', { n: authors.length }),
        rows: authors
          .sort((a, b) => b.seconds - a.seconds)
          .slice(0, input.authorLimit)
          .map(({ author, seconds, books }) => ({
            name: author,
            duration: duration(seconds),
            aside: bookCount(books.length)
          }))
      };
    },
    notes: () =>
      highlights && (highlights.totalHighlights || highlights.totalNotes)
        ? {
            kind: 'stats',
            title: t('stats.block.notes'),
            stats: [
              {
                label: t('stats.year.highlightCount'),
                value: highlights.totalHighlights.toLocaleString('en-US')
              },
              {
                label: t('stats.year.noteCount'),
                value: highlights.totalNotes.toLocaleString('en-US')
              },
              {
                label: t('stats.year.highlightChars'),
                value: highlights.totalCharacters.toLocaleString('en-US')
              },
              {
                label: t('stats.year.highlightDays'),
                value: String(highlights.daysWithHighlights)
              }
            ]
          }
        : null,
    structure: () => {
      const languageByTitle = new Map<string, string>();
      for (const { title, language } of [...input.dataMetas, ...input.bookMetadata]) {
        if (language) languageByTitle.set(title, language);
      }
      const mix = bookStructure(rows, languageByTitle);
      const total = mix.textSeconds + mix.imageSeconds;
      return {
        kind: 'split',
        title: t('stats.block.structure'),
        parts: [
          {
            label: t('stats.year.textBooks'),
            share: mix.textSeconds / total,
            text: `${duration(mix.textSeconds)} · ${bookCount(mix.textBooks)}`
          },
          {
            label: t('stats.year.imageBooks'),
            share: mix.imageSeconds / total,
            text: `${duration(mix.imageSeconds)} · ${bookCount(mix.imageBooks)}`
          }
        ].filter(({ share }) => share),
        // The code, not a translated name: a book can be in any language.
        detail: mix.byLanguage
          .slice(0, 5)
          .map(
            ({ language, seconds }) =>
              `${language.toUpperCase() || t('stats.year.langUnknown')} ${duration(seconds)}`
          )
          .join(' · ')
      };
    }
  };

  function trendSection(): TrendSection {
    const mode = bucketMode(from, to);
    const manyYears = from.slice(0, 4) !== to.slice(0, 4);
    // The totals stand right above when the overview is on.
    const totals = hidden.has('overview');
    return {
      kind: 'trend',
      title: t('stats.block.trend'),
      extremesLabel: t('stats.year.share.extremes'),
      columnsLabel: t(`stats.year.share.by.${mode}`),
      columns: buckets.map(({ startKey, whole }, index) => ({
        whole,
        label: formatKey(
          startKey,
          mode === 'day'
            ? 'day'
            : mode === 'week'
              ? 'monthDay'
              : mode === 'year'
                ? 'year'
                : manyYears && (index === 0 || startKey.slice(5, 7) === '01')
                  ? 'yearMonth'
                  : 'month',
          AXIS
        )
      })),
      panels: [
        {
          name: totals
            ? t('stats.year.share.panelTime', {
                n: shortNumber(data.totalSeconds / HOUR)
              })
            : t('stats.block.panelTime'),
          values: buckets.map((bucket) => bucket.seconds / HOUR)
        },
        {
          name: totals
            ? t('stats.year.share.panelDays', { n: data.activeDays })
            : t('stats.block.panelDays'),
          values: buckets.map((bucket) => bucket.days),
          wholeNumbers: true
        },
        chars
          ? {
              name: totals
                ? t('stats.year.share.panelChars', {
                    n: shortNumber(chars / charUnit)
                  })
                : t('stats.block.panelChars'),
              values: buckets.map((bucket) => bucket.chars / charUnit)
            }
          : {
              name: totals
                ? t('stats.year.share.panelPages', { n: shortNumber(pages) })
                : t('stats.block.panelPages'),
              values: buckets.map((bucket) => bucket.pages),
              wholeNumbers: true
            }
      ]
    };
  }

  function bookSection(): ListSection | null {
    const metaByTitle = new Map(input.dataMetas.map((meta) => [meta.title, meta]));
    const secondsByTitle = new Map<string, number>();
    for (const row of rows) {
      secondsByTitle.set(row.title, (secondsByTitle.get(row.title) || 0) + (row.readingTime || 0));
    }
    const read = [...secondsByTitle]
      .map(([title, seconds]) => ({ title, seconds }))
      // Under a minute is opening a book, not reading it.
      .filter(({ title, seconds }) => seconds >= 60 || finished.has(title))
      .sort((a, b) => b.seconds - a.seconds);
    const top = read.slice(0, input.bookLimit);
    const names = top.map((book) => shownTitleNow(book.title));

    const position = (title: string) => {
      if (finished.has(title)) return 1;
      const meta = metaByTitle.get(title);
      // The bookmark says where the reader is now. That is also where they were
      // when the range ended, unless it has moved since.
      if (meta?.progress !== undefined) {
        return (meta.bookmarkedAt ?? 0) < endTs ? meta.progress : undefined;
      }
      // Paper books have no bookmark, only what was entered by hand.
      const total = input.manualBooks.find((book) => book.title === title)?.totalCharacters;
      if (!total) return undefined;
      const readChars = statistics.reduce(
        (sum, row) =>
          row.title === title && row.dateKey <= to ? sum + (row.charactersRead || 0) : sum,
        0
      );
      return readChars ? Math.min(1, readChars / total) : undefined;
    };

    if (!top.length) return null;
    return {
      kind: 'list',
      title: t(top.length === read.length ? 'stats.year.share.allBooks' : 'stats.year.share.books'),
      note: [
        t('stats.year.share.readCount', { n: read.length }),
        finished.size ? t('stats.year.share.finished', { n: finished.size }) : ''
      ]
        .filter(Boolean)
        .join(' · '),
      rows: top.map((book, index) => {
        const at = input.withProgress ? position(book.title) : undefined;
        return {
          // Two formats of one book look like a mistake without this.
          name:
            names.filter((name) => name === names[index]).length > 1
              ? bookLabelNow(book.title)
              : names[index],
          duration: book.seconds ? duration(book.seconds) : '',
          progress: at,
          aside:
            at === undefined
              ? undefined
              : finished.has(book.title)
                ? t('stats.year.share.done')
                : percent(at)
        };
      })
    };
  }

  const sections: CardSection[] = [];
  const empty: SummaryBlock[] = [];
  for (const id of SUMMARY_BLOCKS) {
    if (hidden.has(id)) continue;
    const section = build[id]();
    if (section) sections.push({ id, ...section });
    else empty.push(id);
  }

  const week = weekSplit(rows);
  const weekPart = (seconds: number, days: number) =>
    `${duration(seconds)} · ${t('stats.year.days', { n: days })}`;
  return {
    card: {
      title: t('stats.year.share.title'),
      range:
        from === to
          ? formatKey(from, 'full', locale)
          : formatter('full', locale).formatRange(asDate(from), asDate(to)),
      sections
    },
    from,
    to,
    empty,
    noHours,
    withoutHours: lost > HOUR ? duration(lost) : '',
    week: {
      weekday: weekPart(week.weekdaySeconds, week.weekdayDays),
      weekend: weekPart(week.weekendSeconds, week.weekendDays)
    }
  };
}
