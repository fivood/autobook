import test from 'node:test';
import assert from 'node:assert/strict';
import { chatOnce, setAiFetch, streamChat } from '../src/lib/data/ai/ai-client.ts';

/**
 * Ollama turns thinking on by default for models that have it (gemma4,
 * qwen3.5), and nothing in the app shows the reasoning. Without
 * `think: false` one OCR-correction paragraph took 18.4 s instead of 1.2 s on
 * an RTX 3070 — and the dictionary gloss, auto-tag and the reader assistant's
 * first word all waited the same way. Both request paths must send it.
 */
function capture(reply: string) {
  const bodies: Record<string, unknown>[] = [];
  setAiFetch(async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(reply, { status: 200, headers: { 'content-type': 'application/json' } });
  });
  return bodies;
}

const opts = { provider: 'ollama' as const, apiKey: '', baseUrl: 'http://127.0.0.1:11434', model: 'gemma4:e4b' };
const req = { system: 's', messages: [{ role: 'user' as const, content: 'hi' }] };

test('one-shot Ollama calls turn thinking off', async () => {
  const bodies = capture(JSON.stringify({ message: { content: 'OK' }, done: true }));
  assert.equal(await chatOnce(opts, req), 'OK');
  assert.equal(bodies[0].think, false);
});

test('streamed Ollama calls turn thinking off', async () => {
  const bodies = capture(JSON.stringify({ message: { content: 'OK' }, done: true }) + '\n');
  let text = '';
  for await (const piece of streamChat(opts, req)) text += piece;
  assert.equal(text, 'OK');
  assert.equal(bodies[0].think, false);
});
