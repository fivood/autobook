import test from 'node:test';
import assert from 'node:assert/strict';
import { computeBooksList } from '../src/lib/components/statistics/books-summary.ts';
import { bookmarkProgress } from '../src/lib/functions/bookmark-progress.ts';

test('bookmark progress reads every shape it was ever stored in', () => {
  const read = (bookmark: object, chars = 0) => bookmarkProgress(bookmark as any, chars);
  assert.equal(read({ progress: 0.45 }), 0.45);
  assert.equal(read({ progress: '45%' }), 0.45);
  assert.equal(read({ exploredCharCount: 50 }, 200), 0.25);
  assert.equal(read({ progress: 0 }), 0);
  assert.equal(read({}, 200), undefined);
});

test('the books list shows the position, not the characters read in the period', () => {
  const row = (title: string, extra = {}) =>
    ({ title, dateKey: '2026-07-01', readingTime: 60, charactersRead: 100, ...extra }) as any;
  const rows = computeBooksList({
    period: { startDateKey: '2026-07-01', endDateKey: '2026-07-31' } as any,
    statistics: [row('书签'), row('读完', { completedBook: 1 }), row('纸书'), row('不知道')],
    manualBooks: [{ title: '纸书', totalCharacters: 400 } as any],
    dataMetas: [
      { title: '书签', characters: 100, progress: 0.3 },
      { title: '读完', characters: 100, progress: 0.02 }
    ]
  });
  const progress = Object.fromEntries(rows.map((r) => [r.title, r.progress]));
  assert.deepEqual(progress, { 书签: 0.3, 读完: 1, 纸书: 0.25, 不知道: undefined });
});
