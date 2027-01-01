import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isDeleted,
  isInflatedByOldSync,
  mergedTotal
} from '../src/lib/data/sync/sync-reconcile.ts';
import { formatDuration } from '../src/lib/components/statistics/statistics-format.ts';

/**
 * Reading time was inflated twice by the sync merge (see sync-reconcile.ts):
 * once before 1.28.2 (hundreds of hours on a day read for half an hour on the
 * PWA), and again in 1.62.0 for any day not yet pushed (+8 min per pull on a
 * day another device read for 8 min — measured on a real library).
 */

/** Replays pulls the way applyRemoteToLocal does: only ever grows, baseline kept. */
function pull(state: { total: number; baseline: number }, othersNow: number) {
  const desired = mergedTotal(state.total, state.baseline, othersNow);
  return { total: Math.max(state.total, desired), baseline: othersNow };
}

test('a day read only on another device stays at that device\'s time across pulls', () => {
  // The row is created by the first pull with the others' share, baseline set.
  let state = { total: 495, baseline: 495 };
  for (let i = 0; i < 10; i += 1) state = pull(state, 495);
  assert.equal(state.total, 495);
});

test('own reading plus another device: first pull adds theirs once, later pulls add nothing', () => {
  let state = { total: 58 * 60, baseline: 0 };
  state = pull(state, 495);
  assert.equal(state.total, 58 * 60 + 495);
  for (let i = 0; i < 10; i += 1) state = pull(state, 495);
  assert.equal(state.total, 58 * 60 + 495);
  // The other device reads 2 more minutes: only the difference arrives.
  state = pull(state, 495 + 120);
  assert.equal(state.total, 58 * 60 + 495 + 120);
});

test('a manual edit down survives the next pull', () => {
  let state = { total: 74 * 60, baseline: 495 };
  state = { ...state, total: 60 * 60 };
  state = pull(state, 495);
  assert.equal(state.total, 60 * 60);
});

test('rows inflated by the pre-1.28.2 loop are recognised, real reading is not', () => {
  const none = { chars: 0, ttsSeconds: 0, typewriterSeconds: 0 };
  // 357 h on a day the PWA read 30 min; this device recorded no progress.
  assert.ok(isInflatedByOldSync({ seconds: 357 * 3600, ...none }, { seconds: 1800, ...none }));
  // Same, with the other device's characters synced.
  assert.ok(
    isInflatedByOldSync(
      { seconds: 7200, chars: 4806, ttsSeconds: 0, typewriterSeconds: 0 },
      { seconds: 495, chars: 4806, ttsSeconds: 0, typewriterSeconds: 0 }
    )
  );
  // This device read too (characters beyond the other device's).
  assert.ok(
    !isInflatedByOldSync(
      { seconds: 74 * 60, chars: 38448, ttsSeconds: 0, typewriterSeconds: 0 },
      { seconds: 495, chars: 4806, ttsSeconds: 0, typewriterSeconds: 0 }
    )
  );
  // This device listened (TTS) without the reader counting characters.
  assert.ok(
    !isInflatedByOldSync(
      { seconds: 3600, chars: 0, ttsSeconds: 3000, typewriterSeconds: 0 },
      { seconds: 600, ...none }
    )
  );
  // Nothing synced from elsewhere: never touched.
  assert.ok(!isInflatedByOldSync({ seconds: 3600, ...none }, { seconds: 0, ...none }));
});

test('deleted ranges', () => {
  const deleted = { A: [['', '2026-12-16'] as [string, string]], B: [['2026-07-01', '2026-07-05'] as [string, string]] };
  assert.ok(isDeleted(deleted, 'A', '2026-06-30'));
  assert.ok(!isDeleted(deleted, 'A', '2026-12-17'));
  assert.ok(isDeleted(deleted, 'B', '2026-07-05'));
  assert.ok(!isDeleted(deleted, 'B', '2026-07-06'));
  assert.ok(!isDeleted(deleted, 'C', '2026-07-01'));
});

test('durations never show 60 minutes', () => {
  assert.equal(formatDuration(7 * 3600 + 59 * 60 + 40), '8h');
  assert.equal(formatDuration(3570), '1h');
  assert.equal(formatDuration(3600 + 125), '1h2m');
  assert.equal(formatDuration(45), '45s');
});
