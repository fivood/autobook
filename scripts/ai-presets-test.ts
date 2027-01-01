import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AI_PRESETS, geminiTextModels, inferPresetId } from '../src/lib/data/ai/ai-presets.ts';
import { AiHttpError, AiTimeoutError, classifyAiError } from '../src/lib/data/ai/ai-client.ts';

/**
 * inferPresetId runs once on every existing setup when presets arrive. If it
 * misreads one, the settings page shows the wrong provider — and picking the
 * "right" one from there overwrites a working base URL. Anything it does not
 * recognise must land on 自定义 with the URL untouched.
 */
test('existing setups are recognised, unknown ones become custom', () => {
  assert.equal(inferPresetId('anthropic', ''), 'anthropic');
  assert.equal(inferPresetId('anthropic', 'https://api.anthropic.com/'), 'anthropic');
  assert.equal(inferPresetId('anthropic', 'https://my-proxy.example/anthropic'), 'custom-anthropic');
  assert.equal(inferPresetId('openai', ''), 'openai');
  // With or without /v1 and a trailing slash, as people paste them.
  assert.equal(inferPresetId('openai', 'https://api.deepseek.com/v1/'), 'deepseek');
  assert.equal(inferPresetId('openai', 'https://openrouter.ai/api/v1'), 'openrouter');
  assert.equal(inferPresetId('openai', 'HTTPS://API.SILICONFLOW.CN/v1'), 'siliconflow');
  assert.equal(inferPresetId('openai', 'http://127.0.0.1:11434/v1'), 'custom');
});

test('preset ids are unique; each has a name and an https base URL', () => {
  const ids = AI_PRESETS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const p of AI_PRESETS) {
    assert.ok(p.name || p.labelKey, `${p.id} has no name`);
    if (p.group !== 'custom') assert.match(p.baseUrl || 'https://api.anthropic.com', /^https:\/\//);
  }
});

/**
 * The same problem arrives as different statuses: an empty account is 402 at
 * DeepSeek, 429 insufficient_quota at OpenAI, 400 Arrearage at 百炼. Telling
 * someone to "slow down" when they need to top up is the failure this pins.
 */
test('errors are classified by what the reader should do', () => {
  const http = (status: number, body = '') => new AiHttpError('OpenAI', status, body);
  assert.equal(classifyAiError(http(401)), 'auth');
  assert.equal(classifyAiError(http(400, '{"error":{"message":"API key not valid. Please pass a valid API key."}}')), 'auth');
  assert.equal(classifyAiError(http(402, 'Insufficient Balance')), 'balance');
  assert.equal(classifyAiError(http(429, '{"error":{"code":"insufficient_quota"}}')), 'balance');
  assert.equal(classifyAiError(http(400, '{"code":"Arrearage"}')), 'balance');
  assert.equal(classifyAiError(http(429, 'Your project has exceeded its monthly spending cap.')), 'balance');
  assert.equal(classifyAiError(http(429, 'Rate limit reached')), 'rate');
  assert.equal(classifyAiError(http(400, 'Model Not Exist')), 'model');
  assert.equal(classifyAiError(http(404, 'not found')), 'model');
  assert.equal(classifyAiError(http(403, '{"error":{"code":"unsupported_country_region_territory"}}')), 'region');
  assert.equal(classifyAiError(http(503)), 'server');
  assert.equal(classifyAiError(new TypeError('Failed to fetch')), 'network');
  assert.equal(classifyAiError('error sending request for url (https://x)'), 'network');
  assert.equal(classifyAiError('url not allowed on the configured scope: http://192.168.1.5:11434/api/tags'), 'insecure');
  assert.equal(classifyAiError(new AiTimeoutError('OpenAI')), 'timeout');
  assert.equal(classifyAiError(new DOMException('x', 'AbortError')), 'cancelled');
});

/**
 * The HTTP plugin ignores CORS, so whatever its scope allows, a script smuggled
 * in by a book could read too. Plain http is where routers and NAS boxes live.
 * Don't add `http://[::1]:*`: the plugin can't parse it, and one bad entry
 * makes every model request fail.
 */
test('plain http is allowed to this computer only', () => {
  const capability = JSON.parse(readFileSync(new URL('../src-tauri/capabilities/default.json', import.meta.url), 'utf8'));
  const scope = capability.permissions.find((p: { identifier?: string }) => p.identifier === 'http:default');
  const plain = scope.allow.map((e: { url: string }) => e.url).filter((u: string) => !u.startsWith('https://'));
  assert.deepEqual(plain, ['http://localhost:*', 'http://127.0.0.1:*']);
});

/**
 * Gemini returns ~55 models; the picker showed them all and a reader had no
 * way to tell a music or robotics model from a chat one. Only the newest
 * pro / flash / flash-lite and the -latest aliases should survive.
 */
test('Gemini list narrows to the newest text models', () => {
  const ids = [
    'aqa', 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro', 'gemini-2.5-computer-use-preview-10-2025',
    'gemini-3-flash-preview', 'gemini-3.1-flash-lite', 'gemini-3.1-flash-lite-preview', 'gemini-3.1-flash-live-preview',
    'gemini-3.1-pro-preview', 'gemini-3.1-pro-preview-customtools', 'gemini-3.5-flash', 'gemini-3.5-flash-lite',
    'gemini-3.5-transcribe', 'gemini-3.8-flash', 'gemini-3.8-live', 'gemini-flash-latest', 'gemini-flash-lite-latest',
    'gemini-pro-latest', 'gemini-nano-banana-3', 'gemini-robotics-er-2-preview', 'gemma-4-31b-it', 'lyria-4',
    'deep-research-preview-04-2026'
  ];
  assert.deepEqual(geminiTextModels(ids).sort(), [
    'gemini-3.1-pro-preview',
    'gemini-3.5-flash-lite',
    'gemini-3.8-flash',
    'gemini-flash-latest',
    'gemini-flash-lite-latest',
    'gemini-pro-latest'
  ]);
  // A stable release beats its own preview; a newer preview beats an older stable.
  assert.deepEqual(geminiTextModels(['gemini-4-pro-preview', 'gemini-4-pro', 'gemini-3.9-pro']), ['gemini-4-pro']);
  assert.deepEqual(geminiTextModels(['gemini-2.5-pro', 'gemini-3.1-pro-preview']), ['gemini-3.1-pro-preview']);
  // The preset's default has to be one the filter keeps.
  assert.ok(geminiTextModels(ids).includes(AI_PRESETS.find((p) => p.id === 'gemini')!.model));
});
