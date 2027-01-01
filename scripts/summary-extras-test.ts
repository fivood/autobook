import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bookStructure,
  playbackSplit,
  weekSplit
} from '../src/lib/components/statistics/statistics-summary/summary-extras.ts';

const row = (title: string, dateKey: string, readingTime: number, extra = {}) =>
  ({ title, dateKey, readingTime, charactersRead: 10, ...extra }) as any;

const rows = [
  // 2026-01-03 is a Saturday, 2026-01-05 a Monday.
  row('novel', '2026-01-03', 100, { ttsSeconds: 30 }),
  row('comic', '2026-01-03', 60, { sectionsTotal: 80, sectionsRead: 5 }),
  row('novel', '2026-01-05', 200, { typewriterSeconds: 20 }),
  row('opened only', '2026-01-05', 5)
];

test('manual time is what the engines did not do, never negative', () => {
  assert.deepEqual(playbackSplit(rows), {
    manual: 315,
    tts: 30,
    typewriter: 20
  });
  assert.equal(playbackSplit([row('a', '2026-01-03', 10, { ttsSeconds: 15 })]).manual, 0);
});

test('two books on one day are one day', () => {
  assert.deepEqual(weekSplit(rows), {
    weekdaySeconds: 205,
    weekendSeconds: 160,
    weekdayDays: 1,
    weekendDays: 1
  });
});

test('page-measured books are images, regional languages count together', () => {
  const languages = new Map([
    ['novel', 'zh-CN'],
    ['comic', 'zh']
  ]);
  assert.deepEqual(bookStructure(rows, languages), {
    textSeconds: 300,
    textBooks: 1,
    imageSeconds: 60,
    imageBooks: 1,
    byLanguage: [{ language: 'zh', seconds: 360, books: 2 }]
  });
});
