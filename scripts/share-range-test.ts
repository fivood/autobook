import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bucketMode,
  bucketRange,
  dateRows,
  deepest,
  extremes,
  hourRows,
  niceStep
} from '../src/lib/components/statistics/statistics-summary/share-range.ts';

const row = (dateKey: string, readingTime: number, extra = {}) =>
  ({ title: 'a', dateKey, readingTime, charactersRead: 10, ...extra }) as any;

test('the span picks the columns', () => {
  assert.equal(bucketMode('2026-01-01', '2026-01-31'), 'day');
  assert.equal(bucketMode('2026-01-01', '2026-02-01'), 'week');
  assert.equal(bucketMode('2026-01-01', '2026-12-31'), 'month');
  assert.equal(bucketMode('2024-01-01', '2026-12-31'), 'year');
});

test('buckets add up, ignore other days, and know which are cut short', () => {
  const buckets = bucketRange(
    [
      row('2025-07-09', 999),
      row('2025-07-10', 60),
      row('2025-07-10', 60, { title: 'b', sectionsTotal: 50, sectionsRead: 7 }),
      row('2026-06-30', 30)
    ],
    '2025-07-10',
    '2026-06-30'
  );
  assert.equal(buckets.length, 12);
  assert.deepEqual(buckets[0], {
    startKey: '2025-07-10',
    seconds: 120,
    days: 1,
    chars: 10,
    pages: 7,
    whole: false
  });
  assert.equal(buckets[11].whole, true);
  assert.equal(buckets.reduce((sum, bucket) => sum + bucket.seconds, 0), 150);
});

test('a month cut short is never the lowest', () => {
  assert.deepEqual(extremes([5, 3, 1], [true, true, false]), [0, 1]);
  assert.deepEqual(extremes([1, 5, 3], [false, true, true]), [1, 2]);
  assert.equal(extremes([2, 2], [true, true]), null);
});

test('three steps always hold the largest value', () => {
  for (const max of [0.05, 1, 7, 29.9, 30, 41, 151, 312]) {
    assert.ok(niceStep(max) * 3 >= max * 0.999, String(max));
  }
  assert.equal(niceStep(41), 15);
  assert.equal(niceStep(1, true), 1);
  assert.equal(niceStep(0), 1);
});

test('hours are averaged over how often the weekday came round', () => {
  const matrix = Array.from({ length: 7 }, () => new Array(24).fill(0));
  matrix[1][22] = 1200;
  // Thursday to the second Monday: two Mondays, one Wednesday.
  const rows = hourRows(matrix, '2026-01-01', '2026-01-12');
  assert.equal(rows[0].key, 1);
  assert.equal(rows[0].cells[22], 600);
  assert.equal(rows[6].key, 0);
  assert.deepEqual(deepest(rows), { row: 0, column: 22, value: 600 });
  // One Thursday only: the other weekdays never happened, which is not zero.
  assert.equal(hourRows(matrix, '2026-01-01', '2026-01-01')[0].cells[22], null);
});

test('dates sit under their own day, and missing days stay blank', () => {
  const { byDay, rows } = dateRows([row('2026-02-28', 90)], '2026-01-30', '2026-02-28');
  assert.equal(byDay, true);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].cells[28], null);
  assert.equal(rows[0].cells[29], 0);
  assert.equal(rows[1].cells[27], 90);
  assert.equal(rows[1].cells[30], null);
});

test('many years fall back to a cell per month', () => {
  const { byDay, rows } = dateRows([row('2024-03-05', 60), row('2024-03-06', 60)], '2022-01-01', '2026-12-31');
  assert.equal(byDay, false);
  assert.equal(rows.length, 5);
  assert.equal(rows[2].cells[2], 120);
});
