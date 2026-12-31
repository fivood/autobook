/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, AutoBook Authors
 * All rights reserved.
 *
 * What the summary shows beyond plain totals. Pure; the rows are already cut
 * to the period and the title filter.
 */

import type { BooksDbStatistic } from '$lib/data/database/books-db/versions/books-db';

/** How the time was spent. `manual` is the remainder: rows written before the
 * playback split existed have no seconds per engine at all. */
export interface PlaybackSplit {
  manual: number;
  tts: number;
  typewriter: number;
}

export interface WeekSplit {
  weekdaySeconds: number;
  weekendSeconds: number;
  weekdayDays: number;
  weekendDays: number;
}

/**
 * What kind of books were read.
 *
 * "Image" here means page-measured — the tracker recorded a page total for
 * the book instead of characters, which is exactly the comic / un-OCR'd scan
 * case. There is no stored format field to ask, and inventing one from the
 * file extension would be a guess; how the book was *counted* is a fact.
 */
export interface BookStructure {
  textSeconds: number;
  textBooks: number;
  imageSeconds: number;
  imageBooks: number;
  /** Descending by time. `language` is '' for books with none recorded. */
  byLanguage: { language: string; seconds: number; books: number }[];
}

export function playbackSplit(rows: BooksDbStatistic[]): PlaybackSplit {
  let total = 0;
  let tts = 0;
  let typewriter = 0;
  for (const row of rows) {
    total += row.readingTime || 0;
    tts += row.ttsSeconds || 0;
    typewriter += row.typewriterSeconds || 0;
  }
  return { manual: Math.max(0, total - tts - typewriter), tts, typewriter };
}

export function weekSplit(rows: BooksDbStatistic[]): WeekSplit {
  const perDay = new Map<string, number>();
  for (const { dateKey, readingTime } of rows) {
    if (readingTime) perDay.set(dateKey, (perDay.get(dateKey) || 0) + readingTime);
  }
  const split = {
    weekdaySeconds: 0,
    weekendSeconds: 0,
    weekdayDays: 0,
    weekendDays: 0
  };
  for (const [dateKey, seconds] of perDay) {
    const weekday = new Date(`${dateKey}T00:00:00Z`).getUTCDay();
    if (weekday === 0 || weekday === 6) {
      split.weekendSeconds += seconds;
      split.weekendDays += 1;
    } else {
      split.weekdaySeconds += seconds;
      split.weekdayDays += 1;
    }
  }
  return split;
}

export function bookStructure(
  rows: BooksDbStatistic[],
  languageByTitle: Map<string, string>
): BookStructure {
  const perTitle = new Map<string, { seconds: number; pages: number }>();
  for (const row of rows) {
    const book = perTitle.get(row.title) || { seconds: 0, pages: 0 };
    book.seconds += row.readingTime || 0;
    book.pages += row.sectionsTotal ? row.sectionsRead || 0 : 0;
    perTitle.set(row.title, book);
  }
  const structure = {
    textSeconds: 0,
    textBooks: 0,
    imageSeconds: 0,
    imageBooks: 0
  };
  const languages = new Map<string, { seconds: number; books: number }>();
  for (const [title, { seconds, pages }] of perTitle) {
    // Under a minute is opening a book, not reading it.
    if (seconds < 60) continue;
    if (pages) {
      structure.imageSeconds += seconds;
      structure.imageBooks += 1;
    } else {
      structure.textSeconds += seconds;
      structure.textBooks += 1;
    }
    // 'zh-CN' and 'zh' are the same shelf to a reader.
    const language = (languageByTitle.get(title) || '').split('-')[0].toLowerCase();
    const entry = languages.get(language) || { seconds: 0, books: 0 };
    entry.seconds += seconds;
    entry.books += 1;
    languages.set(language, entry);
  }
  return {
    ...structure,
    byLanguage: [...languages]
      .map(([language, entry]) => ({ language, ...entry }))
      .sort((a, b) => b.seconds - a.seconds)
  };
}
