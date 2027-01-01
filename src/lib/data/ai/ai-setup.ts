import { invoke } from '@tauri-apps/api/core';
import {
  aiApiKey$,
  aiBaseUrl$,
  aiModel$,
  aiPreset$,
  aiProvider$
} from '$lib/data/store';
import {
  chatOnce,
  classifyAiError,
  listModels,
  type AiClientOpts,
  type AiProvider
} from '$lib/data/ai/ai-client';
import { findPreset } from '$lib/data/ai/ai-presets';
import { tImmediate } from '$lib/i18n';

/** Secret names allow only [A-Za-z0-9_] (secrets.rs). */
function stashName(presetId: string): string {
  return `aiApiKey_${presetId.replace(/[^A-Za-z0-9]/g, '_')}`;
}

/**
 * Fill the cloud fields from a preset. The key in use is set aside under the
 * old preset's name first, so trying another provider and coming back does
 * not mean pasting the key again — and a DeepSeek key is never sent to
 * OpenRouter just because it was still in the field.
 *
 * The active key keeps its old slot (`aiApiKey`), which older builds sharing
 * the credential store still read.
 */
export async function switchPreset(id: string): Promise<void> {
  const preset = findPreset(id);
  const oldId = aiPreset$.getValue();
  if (!preset || id === oldId) return;

  const key = aiApiKey$.getValue();
  let nextKey = '';
  try {
    if (oldId && key) await invoke('secret_set', { name: stashName(oldId), value: key });
    nextKey = (await invoke<string | null>('secret_get', { name: stashName(id) })) || '';
  } catch (err) {
    // No credential store (plain browser tab) or it refused: keep the key in
    // the field rather than lose it. Worst case it is offered to the wrong
    // provider and 测试连接 says so.
    console.warn('[ai-setup] key stash unavailable', err);
    nextKey = key;
  }
  // A key typed before any preset was chosen was meant for this one.
  if (!oldId && !nextKey) nextKey = key;

  aiPreset$.next(id);
  // Provider first: changing it clears the model (store.ts).
  aiProvider$.next(preset.protocol);
  if (preset.group !== 'custom') aiBaseUrl$.next(preset.baseUrl);
  aiModel$.next(preset.model);
  if (nextKey !== key) aiApiKey$.next(nextKey);
}

export function currentCloudOpts(): AiClientOpts {
  return {
    provider: (aiProvider$.getValue() as AiProvider) || 'anthropic',
    apiKey: aiApiKey$.getValue().trim(),
    baseUrl: aiBaseUrl$.getValue().trim(),
    model: aiModel$.getValue().trim()
  };
}

export interface ConnectionResult {
  ok: boolean;
  /** Plain-language outcome. */
  message: string;
  /** Raw provider text, for 「详情」. */
  detail?: string;
  models: string[];
}

/**
 * List the models (when the provider supports it), then send one tiny
 * request with the chosen model. The list alone proves the key; the request
 * proves the model too — a retired model name fails only there.
 */
export async function testConnection(signal?: AbortSignal): Promise<ConnectionResult> {
  const opts = currentCloudOpts();
  let models: string[] = [];
  try {
    models = await listModels(opts, signal);
  } catch (err) {
    // Some compatible servers have no /models; only a key problem is final.
    const kind = classifyAiError(err);
    if (kind === 'auth' || kind === 'network' || kind === 'region' || kind === 'cancelled') {
      return { ok: false, models, ...describeAiError(err, opts.model) };
    }
  }
  const preset = findPreset(aiPreset$.getValue());
  if (preset?.filterModels) {
    const kept = preset.filterModels(models);
    // A provider-side rename that empties the filter shouldn't hide everything.
    if (kept.length) models = kept;
  }
  // No model yet (a preset picked before it had a default, or a cleared
  // field) but the preset's own pick is on offer: take it and test it, rather
  // than make the reader choose from a list they can't judge.
  if (!opts.model && preset?.model && models.includes(preset.model)) {
    opts.model = preset.model;
    aiModel$.next(preset.model);
  }
  if (!opts.model) {
    return models.length
      ? { ok: true, models, message: tImmediate('ai.test.pickModel', { n: models.length }) }
      : { ok: false, models, message: tImmediate('ai.needModel') };
  }
  const started = performance.now();
  try {
    await chatOnce(opts, {
      system: 'Reply with OK.',
      messages: [{ role: 'user', content: 'ping' }],
      maxTokens: 16,
      silenceTimeoutMs: 30_000,
      signal
    });
  } catch (err) {
    return { ok: false, models, ...describeAiError(err, opts.model) };
  }
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  return {
    ok: true,
    models,
    message: models.length
      ? tImmediate('ai.test.okModels', { seconds, n: models.length })
      : tImmediate('ai.test.ok', { seconds })
  };
}

/** What to tell the reader, plus the provider's own words for 「详情」. */
export function describeAiError(err: unknown, model = ''): { message: string; detail: string } {
  const kind = classifyAiError(err);
  const raw = (err as { message?: string })?.message ?? String(err);
  const detail = raw.length > 300 ? `${raw.slice(0, 300)}…` : raw;
  // The timeout text is already written for people (ai-client, via the layout).
  if (kind === 'timeout') return { message: raw, detail: '' };
  const status = (err as { status?: number })?.status ?? '';
  return { message: tImmediate(`ai.error.${kind}`, { model, status }), detail };
}
