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
/** Nobody reads 3,000 characters a minute: pages going by faster than this are
 *  being leafed through, to find a place or to look ahead. */
const LEAFING_CHARS_PER_SECOND = 50;
/** One move can take several ticks (a scroll with short stops in it), so it is
 *  judged once nothing has moved for this long — or, when the page never rests,
 *  every `MOVE_MAX_SECONDS`. */
const MOVE_SETTLE_SECONDS = 5;
const MOVE_MAX_SECONDS = 30;
/** The typewriter's speed counts every character, the book's length leaves out
 *  punctuation. Its share in Chinese prose; only used until it has run once. */
const TYPEWRITER_COUNTED_SHARE = 0.85;

function manualPace(rows: Row[]): number | null {
  let seconds = 0;
  let characters = 0;
  for (const row of rows) {
    // Kindle days are imported with their time but no characters.
    if (!row.charactersRead) continue;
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

/** Manual reading since the last move that was judged, and the pace so far. */
export interface ManualTrack {
  sample?: EngineSample;
  characters: number;
  seconds: number;
  /** Seconds since the current move began; 0 while the page rests. */
  moving: number;
  /** Seconds since anything last moved. */
  still: number;
}

/** What a book already has recorded, weighing no more than a quarter of an
 *  hour so that reading on soon outweighs it. */
export function startManualTrack(sample: EngineSample | undefined, bookRows: Row[]): ManualTrack {
  const pace = manualPace(bookRows);
  const seconds = SAMPLE_WINDOW_SECONDS / 2;
  return {
    sample:
      sample ?? (pace ? { characters: pace * seconds, seconds, speedSeconds: seconds } : undefined),
    characters: 0,
    seconds: 0,
    moving: 0,
    still: 0
  };
}

/** One tick of manual reading. The time spent on a page counts towards the move
 *  that leaves it; `seconds` is negative when idle time is taken back. */
export function trackManual(track: ManualTrack, characters: number, seconds: number): ManualTrack {
  const next: ManualTrack = {
    sample: track.sample,
    characters: track.characters + characters,
    seconds: Math.max(0, track.seconds + seconds),
    moving: characters || track.moving ? track.moving + Math.max(1, seconds) : 0,
    still: characters ? 0 : track.still + seconds
  };
  if (!next.moving || (next.still < MOVE_SETTLE_SECONDS && next.moving < MOVE_MAX_SECONDS)) {
    return next;
  }
  const leafing = Math.abs(next.characters) > LEAFING_CHARS_PER_SECOND * next.seconds;
  return {
    sample: leafing ? next.sample : addEngineSample(next.sample, next.characters, next.seconds, 1),
    characters: 0,
    seconds: 0,
    moving: 0,
    still: 0
  };
}

function samplePace(
  sample: EngineSample | undefined,
  speed: number,
  minSeconds = MIN_ENGINE_SECONDS
): number | null {
  if (!sample || sample.characters <= 0 || sample.seconds < minSeconds) return null;
  return (sample.characters / sample.speedSeconds) * speed;
}

export function resolvePaces(input: {
  bookRows: Row[];
  otherRows: Row[];
  manualSample?: EngineSample;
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
    manual: pick(
      samplePace(input.manualSample, 1, MIN_MANUAL_SECONDS),
      manualPace(input.otherRows)
    ),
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
