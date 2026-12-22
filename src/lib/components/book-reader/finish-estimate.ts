/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, AutoBook Authors
 * All rights reserved.
 *
 * How fast this reader gets through text by each means — turning pages, the
 * typewriter, the voice — so the time left in a book can be told for each.
 *
 * One average over all three (what the tracker used to do) is right for none
 * of them.
 */

import type { PlaybackMode } from '$lib/components/book-reader/playback-progress';
import type { BooksDbStatistic } from '$lib/data/database/books-db/versions/books-db';

export interface ReadingPace {
  charsPerSecond: number;
  /** Not measured on this book: taken from other books, or a default. */
  guess: boolean;
}

export type ReadingPaces = Record<PlaybackMode, ReadingPace | null>;

/** What an engine delivered. `speedSeconds` is its time multiplied by the speed
 *  it was set to, so the pace still holds after the speed is changed. */
export interface EngineSample {
  characters: number;
  seconds: number;
  speedSeconds: number;
}

type Row = Pick<
  BooksDbStatistic,
  | 'readingTime'
  | 'charactersRead'
  | 'ttsSeconds'
  | 'ttsCharacters'
  | 'typewriterSeconds'
  | 'typewriterCharacters'
>;

/** Below this much manual reading, one long look at a page decides the speed. */
const MIN_MANUAL_SECONDS = 600;
const MIN_ENGINE_SECONDS = 60;
/** Older samples fade once this much is collected: voices get switched. */
const SAMPLE_WINDOW_SECONDS = 1800;
/** The typewriter's speed counts every character, the book's length leaves out
 *  punctuation. Its share in Chinese prose; only used until it has run once. */
const TYPEWRITER_COUNTED_SHARE = 0.85;

function manualPace(rows: Row[]): number | null {
  let seconds = 0;
  let characters = 0;
  for (const row of rows) {
    seconds += row.readingTime - (row.ttsSeconds || 0) - (row.typewriterSeconds || 0);
    characters += row.charactersRead - (row.ttsCharacters || 0) - (row.typewriterCharacters || 0);
  }
  return seconds >= MIN_MANUAL_SECONDS && characters > 0 ? characters / seconds : null;
}

function voicePace(rows: Row[]): number | null {
  let seconds = 0;
  let characters = 0;
  for (const row of rows) {
    seconds += row.ttsSeconds || 0;
    characters += row.ttsCharacters || 0;
  }
  return seconds >= MIN_ENGINE_SECONDS && characters > 0 ? characters / seconds : null;
}

export function addEngineSample(
  sample: EngineSample | undefined,
  characters: number,
  seconds: number,
  speed: number
): EngineSample {
  const next = {
    characters: (sample?.characters || 0) + characters,
    seconds: (sample?.seconds || 0) + seconds,
    speedSeconds: (sample?.speedSeconds || 0) + seconds * speed
  };
  if (next.seconds > SAMPLE_WINDOW_SECONDS) {
    next.characters /= 2;
    next.seconds /= 2;
    next.speedSeconds /= 2;
  }
  return next;
}

function samplePace(sample: EngineSample | undefined, speed: number): number | null {
  if (!sample || sample.characters <= 0 || sample.seconds < MIN_ENGINE_SECONDS) return null;
  return (sample.characters / sample.speedSeconds) * speed;
}

export function resolvePaces(input: {
  bookRows: Row[];
  otherRows: Row[];
  ttsSample?: EngineSample;
  typewriterSample?: EngineSample;
  ttsRate: number;
  typewriterSpeed: number;
}): ReadingPaces {
  const pick = (measured: number | null, fallback: number | null): ReadingPace | null => {
    if (measured) return { charsPerSecond: measured, guess: false };
    return fallback ? { charsPerSecond: fallback, guess: true } : null;
  };
  return {
    manual: pick(manualPace(input.bookRows), manualPace(input.otherRows)),
    typewriter: pick(
      samplePace(input.typewriterSample, input.typewriterSpeed),
      input.typewriterSpeed * TYPEWRITER_COUNTED_SHARE
    ),
    // ponytail: the history does not say which rate it was read at; it only
    // stands in until a minute of playback has been measured.
    tts: pick(
      samplePace(input.ttsSample, input.ttsRate),
      voicePace(input.bookRows) ?? voicePace(input.otherRows)
    )
  };
}

export function secondsLeft(characters: number, pace: ReadingPace): number {
  return Math.max(0, characters) / pace.charsPerSecond;
}
