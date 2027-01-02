// Self-check for the sync payload and the statistics page's numbers.
// `npm test` bundles and runs it; a failed assertion exits non-zero.

import { strict as assert } from 'node:assert';
import en from '../src/lib/i18n/en';
import ja from '../src/lib/i18n/ja';
import zh from '../src/lib/i18n/zh';
import {
  addDays,
  cleanTitle,
  heatWeeks,
  mergeDays,
  streaks,
  summarize,
  type DayRow
} from '../src/lib/reading-summary';
import { pendingBatches, type LocalStats, type RemoteState } from '../src/lib/sync-client';

const ME = 'aaaaaaaaaaaaaaaa';
const PC = 'bbbbbbbbbbbbbbbb';

// Only days the server is behind on are sent, with their split.
{
  const local: LocalStats = {
    books: { 三体: { '2027-01-01': 600, '2027-01-02': 90 }, 'a.pdf': { '2027-01-02': 30 } },
    booksChars: { 三体: { '2027-01-01': 5000, '2027-01-02': 700 } },
    modes: { 三体: { '2027-01-02': { twSeconds: 60, twChars: 500 } } }
  };
  const remote: RemoteState = {
    v: 1,
    books: {
      三体: {
        '2027-01-01': { clients: { [ME]: 600, [PC]: 50 }, charsClients: { [ME]: 5000 } },
        '2027-01-02': { clients: { [ME]: 40 }, charsClients: { [ME]: 700 } }
      }
    }
  };
  assert.deepEqual(pendingBatches(local, remote, ME), [
    {
      days: 2,
      payload: {
        books: {
          三体: {
            '2027-01-02': {
              clients: { [ME]: 90 },
              charsClients: { [ME]: 700 },
              modes: { [ME]: { twSeconds: 60, twChars: 500 } }
            }
          },
          'a.pdf': { '2027-01-02': { clients: { [ME]: 30 } } }
        }
      }
    }
  ]);
  // Another device being ahead of us is not us being up to date.
  const onlyPc: RemoteState = { v: 1, books: { b: { '2027-01-02': { clients: { [PC]: 999 } } } } };
  assert.equal(pendingBatches({ books: { b: { '2027-01-02': 5 } } }, onlyPc, ME).length, 1);
  // The worker clamps a day at 24 h; more than that must still settle.
  const full: RemoteState = { v: 1, books: { b: { '2027-01-02': { clients: { [ME]: 86400 } } } } };
  assert.deepEqual(pendingBatches({ books: { b: { '2027-01-02': 90000 } } }, full, ME), []);
}

// A long history is split into bodies the worker accepts, losing no day.
{
  const books: LocalStats['books'] = {};
  const booksChars: NonNullable<LocalStats['booksChars']> = {};
  for (let b = 0; b < 40; b++) {
    const title = `奥斯曼帝国的崛起与衰落 ${b}`;
    books[title] = {};
    booksChars[title] = {};
    for (let d = 0; d < 50; d++) {
      books[title][addDays('2026-01-01', d)] = 1800;
      booksChars[title][addDays('2026-01-01', d)] = 15000;
    }
  }
  const batches = pendingBatches({ books, booksChars }, undefined, ME);
  assert.ok(batches.length > 1);
  let days = 0;
  for (const { payload, days: counted } of batches) {
    assert.ok(Buffer.byteLength(JSON.stringify(payload)) <= 64 * 1024);
    const actual = Object.values(payload.books).reduce((n, v) => n + Object.keys(v).length, 0);
    assert.equal(counted, actual);
    days += actual;
  }
  assert.equal(days, 2000);
}

// Own numbers come from local only; the two names of one book add up.
{
  assert.equal(cleanTitle('三体.txt'), '三体');
  assert.equal(cleanTitle('Vol.1'), 'Vol.1');
  assert.equal(cleanTitle('か\u3099'), 'が');
  const rows = mergeDays(
    {
      books: { 三体: { '2027-01-02': 100 }, '三体.txt': { '2027-01-02': 20 } },
      booksChars: { 三体: { '2027-01-02': 1000 } },
      modes: { '三体.txt': { '2027-01-02': { twSeconds: 20 } } }
    },
    {
      v: 1,
      books: {
        '三体.txt': {
          '2027-01-02': {
            clients: { [ME]: 15, [PC]: 300 },
            charsClients: { [PC]: 2000 },
            modes: { [ME]: { twSeconds: 15 }, [PC]: { ttsSeconds: 200, twSeconds: 50 } }
          }
        }
      }
    },
    ME
  );
  assert.deepEqual(rows, [
    { book: '三体', date: '2027-01-02', seconds: 420, chars: 3000, ttsSeconds: 200, twSeconds: 70 }
  ]);
  const { manualSeconds } = summarize(rows, 'week', '2027-01-02');
  assert.equal(manualSeconds, 150);
}

const row = (date: string, seconds: number, book = 'a'): DayRow => ({
  book,
  date,
  seconds,
  chars: 0,
  ttsSeconds: 0,
  twSeconds: 0
});

// Ranges and their bars. 2027-01-02 is a Saturday, so its week began in 2026.
{
  const today = '2027-01-02';
  const rows = [row(today, 60), row('2026-12-28', 30, 'b'), row('2026-12-27', 10), row('2026-03-05', 5)];
  const week = summarize(rows, 'week', today);
  assert.equal(week.seconds, 90);
  assert.deepEqual(week.bars.map((b) => b.seconds), [30, 0, 0, 0, 0, 60, 0]);
  assert.deepEqual(week.books.map((b) => b.book), ['a', 'b']);
  assert.deepEqual(week.days.map((d) => d.date), [today, '2026-12-28']);
  const month = summarize(rows, 'month', today);
  assert.deepEqual([month.seconds, month.bars.length, month.bars[1].seconds], [60, 31, 60]);
  const year = summarize(rows, 'year', today);
  assert.deepEqual([year.seconds, year.bars.length, year.bars[0].seconds], [60, 12, 60]);
  const all = summarize(rows, 'all', today);
  assert.equal(all.seconds, 105);
  assert.deepEqual(all.bars.map((b) => b.date.slice(0, 7)).slice(0, 2), ['2026-03', '2026-04']);
  assert.equal(all.bars.reduce((n, b) => n + b.seconds, 0), 105);
  const decade = summarize([...rows, row('2019-05-05', 7)], 'all', today);
  assert.deepEqual([decade.bars.length, decade.bars[0].seconds], [9, 7]);
  // Months until there are more than 24, whatever years they fall in.
  const months = (from: string) => summarize([row(from, 1)], 'all', today).bars.map((b) => b.unit);
  assert.deepEqual([months('2025-02-01').length, months('2025-02-01')[0]], [24, 'month']);
  assert.deepEqual([months('2025-01-31').length, months('2025-01-31')[0]], [3, 'year']);
  // Nothing read at all still draws an empty range.
  assert.equal(summarize([], 'all', today).bars.length, 1);
  // A device whose clock runs ahead.
  assert.equal(summarize([row('2027-01-03', 50)], 'week', today).seconds, 0);
}

// Streaks cross a month end, and today not being read yet doesn't end one.
{
  const rows = ['2026-12-30', '2026-12-31', '2027-01-01', '2026-11-01'].map((d) => row(d, 60));
  assert.deepEqual(streaks(rows, '2027-01-02'), { current: 3, longest: 3 });
  assert.deepEqual(streaks(rows, '2027-01-03'), { current: 0, longest: 3 });
  assert.deepEqual(streaks([], '2027-01-02'), { current: 0, longest: 0 });
}

// The calendar: 53 columns, whole weeks but the last, ending today.
{
  const weeks = heatWeeks([row('2027-01-02', 3600), row('2027-01-01', 1)], '2027-01-02');
  assert.equal(weeks.length, 53);
  assert.ok(weeks.slice(0, -1).every((week) => week.length === 7));
  assert.deepEqual(weeks[52].slice(-2).map((d) => [d.date, d.level]), [
    ['2027-01-01', 1],
    ['2027-01-02', 4]
  ]);
}

// A string missing from one language falls back to Chinese without a word.
for (const dict of [en, ja]) {
  assert.deepEqual(Object.keys(dict).sort(), Object.keys(zh).sort());
}

console.info('check-stats: ok');
