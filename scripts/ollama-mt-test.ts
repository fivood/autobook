/**
 * Request shape for translation-only models on Ollama. Hy-MT2 hung or returned
 * empty paragraphs when it got the workbench's JSON prompt or the chat template
 * its Ollama build ships with.
 * Run: node --experimental-strip-types scripts/ollama-mt-test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OllamaMtProvider, buildMtPrompt } from '../src/lib/data/translation/ollama-mt-provider.ts';

const segment = (id: string, source: string) => ({
  id, source, documentId: 'd', filePath: 'p', start: 0, end: 1, kind: 'text' as const, contextPath: 'c'
});

function setup(reply: object) {
  const calls: { url: string; body: any }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(reply));
  }) as unknown as typeof fetch;
  return { calls, provider: new OllamaMtProvider({ baseUrl: 'http://127.0.0.1:11434/', fetchImpl }) };
}

const request = (model: string, ...sources: string[]) => ({
  model,
  sourceLanguage: 'en',
  targetLanguage: 'zh-CN',
  segments: sources.map((source, i) => segment(`s${i}`, source)),
  glossary: []
});

test('one plain-text request per segment, with the 7B\'s own markers', async () => {
  const { calls, provider } = setup({ response: ' 你好 ', done_reason: 'stop' });
  const out = await provider.translate(request('maternion/hy-mt2:7b', 'Hello', 'Bye'));
  assert.deepEqual(out, [{ segmentId: 's0', target: '你好' }, { segmentId: 's1', target: '你好' }]);
  assert.equal(calls[0].url, 'http://127.0.0.1:11434/api/generate');
  assert.equal(calls[0].body.raw, true);
  assert.equal(calls[0].body.format, undefined);
  assert.match(calls[0].body.prompt, /^<\|startoftext\|>将以下文本翻译为简体中文[^]*\n\nHello<\|extra_0\|>$/);
});

test('other translation models keep the template they ship with', async () => {
  const { calls, provider } = setup({ response: '你好', done_reason: 'stop' });
  await provider.translate(request('hy-mt2:1.8b', 'Hello'));
  assert.equal(calls[0].body.raw, undefined);
  assert.match(calls[0].body.prompt, /^将以下文本翻译为简体中文/);
});

test('an empty or cut-off answer is an error, not a finished translation', async () => {
  await assert.rejects(setup({ response: '', done_reason: 'stop' }).provider.translate(request('hy-mt2:7b', 'Hello')), /empty/);
  await assert.rejects(setup({ response: '你', done_reason: 'length' }).provider.translate(request('hy-mt2:7b', 'Hello')), /context/);
});

test('only glossary terms found in the segment are sent; free-text targets survive', () => {
  const term = (source: string, target: string, approved = true) => ({ id: source, source, target, rule: 'preferred' as const, approved });
  const glossary = [term('Joppa', '雅法'), term('Thebes', '底比斯'), term('King', '王', false)];
  const prompt = buildMtPrompt('The King of joppa', { targetLanguage: 'ja', glossary });
  assert.match(prompt, /^参考下面的翻译：\nJoppa 翻译成 雅法\n\n将以下文本翻译为日语/);
  assert.match(buildMtPrompt('x', { targetLanguage: '文言文', glossary: [] }), /翻译为文言文/);
  assert.match(buildMtPrompt('x', { targetLanguage: 'zh-TW', glossary: [] }), /翻译为繁体中文/);
});
