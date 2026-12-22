import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addEngineSample,
  resolvePaces,
  secondsLeft
} from '../src/lib/components/book-reader/finish-estimate.ts';

const base = { bookRows: [], otherRows: [], ttsRate: 1, typewriterSpeed: 10 };
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} vs ${b}`);

test('an evening of listening does not slow the manual estimate down', () => {
  const row = {
    readingTime: 3600 + 7200,
    charactersRead: 36000 + 28800,
    ttsSeconds: 7200,
    ttsCharacters: 28800
  };
  const paces = resolvePaces({ ...base, bookRows: [row] });
  near(paces.manual!.charsPerSecond, 10);
  near(paces.tts!.charsPerSecond, 4);
  near(secondsLeft(36000, paces.manual!), 3600);
  assert.equal(paces.manual!.guess, false);
});

test('a book with too little history borrows from other books and says so', () => {
  const paces = resolvePaces({
    ...base,
    bookRows: [{ readingTime: 60, charactersRead: 5000 }],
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
  const paces = resolvePaces({ ...base, bookRows: [{ readingTime: 900, charactersRead: 0 }] });
  assert.equal(paces.manual, null);
  assert.equal(secondsLeft(-50, paces.typewriter!), 0);
});
