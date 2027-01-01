import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addEngineSample,
  resolvePaces,
  secondsLeft,
  startManualTrack,
  trackManual,
  type ManualTrack
} from '../src/lib/components/book-reader/finish-estimate.ts';

const base = { bookRows: [], otherRows: [], ttsRate: 1, typewriterSpeed: 10 };
const seeded = (...rows: Parameters<typeof startManualTrack>[1]) =>
  startManualTrack(undefined, rows).sample;
const perMinute = (track: ManualTrack) =>
  (resolvePaces({ ...base, manualSample: track.sample }).manual?.charsPerSecond ?? 0) * 60;
/** `minutes` of reading pages of 400 characters, one tick a second. */
function read(track: ManualTrack, minutes: number, charsPerMinute: number): ManualTrack {
  const perPage = Math.round((400 / charsPerMinute) * 60);
  let next = track;
  for (let second = 1; second <= minutes * 60; second += 1) {
    next = trackManual(next, second % perPage ? 0 : 400, 1);
  }
  return next;
}
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} vs ${b}`);

test('an evening of listening does not slow the manual estimate down', () => {
  const row = {
    readingTime: 3600 + 7200,
    charactersRead: 36000 + 28800,
    ttsSeconds: 7200,
    ttsCharacters: 28800
  };
  const paces = resolvePaces({ ...base, bookRows: [row], manualSample: seeded(row) });
  near(paces.manual!.charsPerSecond, 10);
  near(paces.tts!.charsPerSecond, 4);
  near(secondsLeft(36000, paces.manual!), 3600);
  assert.equal(paces.manual!.guess, false);
});

test('a book with too little history borrows from other books and says so', () => {
  const paces = resolvePaces({
    ...base,
    manualSample: seeded({ readingTime: 60, charactersRead: 5000 }),
    otherRows: [{ readingTime: 6000, charactersRead: 48000 }]
  });
  near(paces.manual!.charsPerSecond, 8);
  assert.equal(paces.manual!.guess, true);
});

test('nothing recorded anywhere: no manual or voice number, the typewriter still has one', () => {
  const paces = resolvePaces(base);
  assert.equal(paces.manual, null);
  assert.equal(paces.tts, null);
  assert.equal(paces.typewriter!.guess, true);
});

test('changing the speed changes the estimate without playing again', () => {
  const sample = addEngineSample(undefined, 1200, 200, 1.5);
  near(resolvePaces({ ...base, ttsSample: sample, ttsRate: 1.5 }).tts!.charsPerSecond, 6);
  near(resolvePaces({ ...base, ttsSample: sample, ttsRate: 1 }).tts!.charsPerSecond, 4);
});

test('a minute of playback is enough at any speed it is then set to', () => {
  const sample = addEngineSample(undefined, 280, 70, 1);
  const { tts } = resolvePaces({ ...base, ttsSample: sample, ttsRate: 2 });
  near(tts!.charsPerSecond, 8);
  assert.equal(tts!.guess, false);
});

test('a new voice takes over from the old one', () => {
  let sample = undefined as ReturnType<typeof addEngineSample> | undefined;
  for (let i = 0; i < 3600; i += 10) sample = addEngineSample(sample, 40, 10, 1);
  for (let i = 0; i < 7200; i += 10) sample = addEngineSample(sample, 80, 10, 1);
  const { tts } = resolvePaces({ ...base, ttsSample: sample });
  assert.ok(tts!.charsPerSecond > 7.5, `${tts!.charsPerSecond}`);
});

test('going backwards more than forwards gives no negative time', () => {
  const paces = resolvePaces({
    ...base,
    manualSample: seeded({ readingTime: 900, charactersRead: 0 })
  });
  assert.equal(paces.manual, null);
  assert.equal(secondsLeft(-50, paces.typewriter!), 0);
});

test('reading slower soon shows, however long the book was read fast', () => {
  const tenHoursFast = startManualTrack(undefined, [
    { readingTime: 36000, charactersRead: 360000 }
  ]);
  const after = (minutes: number) => perMinute(read(tenHoursFast, minutes, 300));
  near(perMinute(tenHoursFast), 600);
  assert.ok(after(30) < 420, `${after(30)} after half an hour`);
  assert.ok(after(60) < 340, `${after(60)} after an hour`);
});

test('leafing through the book is not reading it', () => {
  let track = read(startManualTrack(undefined, []), 20, 300);
  const before = perMinute(track);
  // A page a second for a minute, then a page every three seconds.
  for (let i = 0; i < 60; i += 1) track = trackManual(track, 400, 1);
  for (let i = 0; i < 60; i += 1) track = trackManual(track, i % 3 ? 0 : 400, 1);
  near(perMinute(track), before);
  track = read(track, 20, 300);
  assert.ok(Math.abs(perMinute(track) - 300) < 25, `${perMinute(track)}`);
});

test('scrolling a screen in several steps counts as one move', () => {
  let track = startManualTrack(undefined, []);
  for (let screen = 0; screen < 20; screen += 1) {
    for (let i = 0; i < 56; i += 1) track = trackManual(track, 0, 1);
    for (const step of [150, 0, 150, 100]) track = trackManual(track, step, 1);
  }
  assert.ok(Math.abs(perMinute(track) - 400) < 30, `${perMinute(track)}`);
});

test('a page that never rests is still measured', () => {
  let track = startManualTrack(undefined, []);
  for (let i = 0; i < 1200; i += 1) track = trackManual(track, 6, 1);
  near(perMinute(track), 360);
});

test('idle time taken back does not slow the pace', () => {
  let track = read(startManualTrack(undefined, []), 20, 400);
  const before = perMinute(track);
  for (let i = 0; i < 330; i += 1) track = trackManual(track, 0, 1);
  track = trackManual(track, 0, -300);
  track = read(track, 1, 400);
  assert.ok(Math.abs(perMinute(track) - before) < 15, `${perMinute(track)} vs ${before}`);
});

test('Kindle days have no characters and do not slow the pace', () => {
  const rows = [
    { readingTime: 3600, charactersRead: 18000 },
    { readingTime: 36000, charactersRead: 0 }
  ];
  near(perMinute(startManualTrack(undefined, rows)), 300);
  near(resolvePaces({ ...base, otherRows: rows }).manual!.charsPerSecond, 5);
});
