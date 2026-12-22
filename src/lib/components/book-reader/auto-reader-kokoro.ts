/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, AutoBook Authors
 * All rights reserved.
 *
 * Kokoro-82M offline TTS — runs an ONNX model entirely in WebView2 via
 * onnxruntime-web (bundled with kokoro-js), inside kokoro.worker.ts: the page
 * CSP blocks it on the main thread (see there). After first download the
 * models are cached by transformers.js / browser Cache API so subsequent
 * launches need no network.
 *
 * Playback, position tracking and prefetch live in BlobAutoReader. Inference
 * is seconds per sentence on the single WASM thread, which is precisely the
 * dead air the prefetch pipeline removes — but for the same reason the depth
 * stays at 1, so warming the next sentence never competes with the one
 * currently being waited on.
 *
 * Model loading is **opt-in**: nothing fetches until the user clicks
 * "下载并启用" in settings, which sets `kokoroAccepted$`.
 */

import { BlobAutoReader } from './auto-reader-blob-base';
import { tImmediate } from '$lib/i18n';
import {
  KOKORO_MODEL_REPOS,
  kokoroAccepted$,
  kokoroLoadStatus$,
  kokoroModel$,
  kokoroVoiceId$,
  type KokoroLoadStatus,
  type KokoroModelId
} from '$lib/data/store';
import type { KokoroRequest, KokoroResponse } from './kokoro.worker';
import { kokoroModelForLang, langSlotOf } from '$lib/data/tts/voice-by-lang';

const KOKORO_DOWNLOADED_KEY = 'kokoroDownloaded';

function markKokoroDownloaded(modelId: KokoroModelId) {
  try {
    const raw = localStorage.getItem(KOKORO_DOWNLOADED_KEY);
    const set = new Set<string>(raw ? (JSON.parse(raw) as string[]) : []);
    set.add(modelId);
    localStorage.setItem(KOKORO_DOWNLOADED_KEY, JSON.stringify([...set]));
  } catch {
    // Persist failure only loses the ready hint; TTS still works.
  }
}

/** Whether a Kokoro variant has been downloaded (any prior session). */
export function isKokoroDownloaded(modelId: KokoroModelId): boolean {
  try {
    const raw = localStorage.getItem(KOKORO_DOWNLOADED_KEY);
    if (!raw) return false;
    return (JSON.parse(raw) as string[]).includes(modelId);
  } catch {
    return false;
  }
}

type KokoroReply = Exclude<KokoroResponse, { type: 'progress' | 'error' }>;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

let worker: Worker | null = null;
let nextRequestId = 1;
const pending = new Map<
  number,
  {
    resolve: (reply: KokoroReply) => void;
    reject: (err: Error) => void;
    onProgress?: (p: Extract<KokoroResponse, { type: 'progress' }>) => void;
  }
>();

function kokoroWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./kokoro.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (event: MessageEvent<KokoroResponse>) => {
    const msg = event.data;
    const waiter = pending.get(msg.id);
    if (!waiter) return;
    if (msg.type === 'progress') {
      waiter.onProgress?.(msg);
      return;
    }
    pending.delete(msg.id);
    if (msg.type === 'error') waiter.reject(new Error(msg.message));
    else waiter.resolve(msg);
  };
  worker.onerror = (event) => resetKokoroWorker(new Error(event.message || 'Kokoro worker failed to start'));
  return worker;
}

function ask(
  req: DistributiveOmit<KokoroRequest, 'id'>,
  onProgress?: (p: Extract<KokoroResponse, { type: 'progress' }>) => void
): Promise<KokoroReply> {
  const id = nextRequestId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    kokoroWorker().postMessage({ ...req, id });
  });
}

/** End the worker: every loaded model goes with it, and so does a download
 *  that stalled — which, on the page, could only be abandoned, not stopped. */
function resetKokoroWorker(reason = new Error('Kokoro was reset')) {
  worker?.terminate();
  worker = null;
  for (const waiter of pending.values()) waiter.reject(reason);
  pending.clear();
  modelLoads.clear();
}

// One in-flight/settled load per model id, resolving to that model's voice
// ids. Switching variant in settings keeps the earlier one loaded in the
// worker in case the user flips back.
const modelLoads = new Map<KokoroModelId, Promise<string[]>>();

const repoFor = (modelId: KokoroModelId) => KOKORO_MODEL_REPOS[modelId] ?? KOKORO_MODEL_REPOS['v1.1-zh'];

function loadModel(
  modelId: KokoroModelId,
  onProgress: (status: KokoroLoadStatus) => void
): Promise<string[]> {
  const cached = modelLoads.get(modelId);
  if (cached) return cached;

  const promise = (async () => {
    onProgress({
      phase: 'loading',
      message: tImmediate('kokoro.status.loading', { model: modelId }),
      loaded: 0,
      total: 0,
      modelId,
      lastProgressAt: Date.now()
    });
    const reply = await ask({ type: 'load', repo: repoFor(modelId) }, (p) =>
      onProgress({
        phase: 'loading',
        message: p.file
          ? tImmediate('kokoro.status.downloadingFile', { file: p.file })
          : tImmediate('kokoro.status.downloading'),
        loaded: p.loaded,
        total: p.total,
        modelId,
        lastProgressAt: Date.now()
      })
    );
    onProgress({ phase: 'ready', message: '', loaded: 0, total: 0, modelId });
    markKokoroDownloaded(modelId);
    return reply.type === 'loaded' ? reply.voices : [];
  })().catch((err) => {
    modelLoads.delete(modelId);
    onProgress({
      phase: 'errored',
      message: err?.message || String(err),
      loaded: 0,
      total: 0,
      modelId
    });
    throw err;
  });
  modelLoads.set(modelId, promise);
  return promise;
}

async function generate(modelId: KokoroModelId, text: string, voice: string): Promise<Blob> {
  const reply = await ask({ type: 'generate', repo: repoFor(modelId), text, voice });
  if (reply.type !== 'audio') throw new Error(`Kokoro answered ${reply.type} to generate`);
  return reply.wav;
}

/** The settings preview, on the model and voice of the language slot being
 *  edited; the settings page has already checked the voice against it. */
export async function kokoroPreview(text: string, voice: string, modelId: KokoroModelId): Promise<Blob> {
  await loadModel(modelId, (s) => kokoroLoadStatus$.next(s));
  return generate(modelId, text, voice);
}

export class AutoReaderKokoro extends BlobAutoReader {
  protected readonly engineKey = 'kokoro';

  protected legacyVoiceId() {
    return kokoroVoiceId$.getValue();
  }

  /** No rate parameter in kokoro-js's generate() — base class uses playbackRate. */
  protected readonly synthesisHonorsRate = false;

  /** Inference is CPU-bound on one WASM thread; deeper prefetch would delay
   *  the sentence the listener is actually waiting for. */
  protected prefetchDepth = 1;

  protected canStart(): string | null {
    if (!kokoroAccepted$.getValue()) {
      return tImmediate('kokoro.status.notDownloaded');
    }
    return null;
  }

  protected async synthesize(text: string): Promise<Blob> {
    const modelId = kokoroModelForLang(langSlotOf(this._lang));
    let voices: string[];
    try {
      voices = await loadModel(modelId, (status) => kokoroLoadStatus$.next(status));
    } catch (err: any) {
      throw new Error(tImmediate('kokoro.status.loadFailed', { detail: err?.message || String(err) }));
    }

    // Validate the saved voice id against the model's actual voice list. The
    // two model variants ship disjoint voice sets (v1.0 has af_heart etc.,
    // v1.1-zh has zf_/zm_ plus af_maple/af_sol/bf_vale), so a saved voice
    // from one is guaranteed invalid on the other — kokoro.generate would
    // throw. Prefer a Chinese voice on v1.1-zh, English (af_) on v1.0.
    let voiceId = this._voiceId || kokoroVoiceId$.getValue();
    if (voices.length && (!voiceId || !voices.includes(voiceId))) {
      const preferChinese = modelId === 'v1.1-zh';
      const fallback =
        (preferChinese
          ? voices.find((v) => v.startsWith('zf_')) || voices.find((v) => v.startsWith('zm_'))
          : voices.find((v) => v === 'af_heart') || voices.find((v) => v.startsWith('af_'))) ||
        voices[0];
      console.warn(`[kokoro] voice ${voiceId || '(unset)'} not in ${modelId}; fell back to ${fallback}`);
      voiceId = fallback;
      // Into the language slot too, or the invalid id survives there and this
      // whole branch (console.warn included) reruns for every sentence.
      this.rememberVoice(voiceId);
      kokoroVoiceId$.next(voiceId);
    }

    return generate(modelId, text, voiceId);
  }
}

/** Pre-warm a model so the first sentence doesn't wait for download. */
export async function ensureKokoroLoaded(modelId: KokoroModelId = kokoroModel$.getValue() as KokoroModelId): Promise<void> {
  if (!kokoroAccepted$.getValue()) return;
  await loadModel(modelId, (s) => kokoroLoadStatus$.next(s));
}

/** Start over after a stall, so a retry re-runs `from_pretrained` instead of
 *  awaiting the stuck load. Ending the worker also stops the stuck download;
 *  files already in the browser Cache are not fetched again. */
export function invalidateKokoroSessionCache(_modelId: KokoroModelId): void {
  resetKokoroWorker();
}

/** Wipe the on-disk Kokoro cache for one model (transformers.js stores each
 *  shard under the browser Cache Storage keyed by the HuggingFace repo URL).
 *  After this returns, `ensureKokoroLoaded` on this model will re-download.
 *  Errors are silent — this is best-effort disk cleanup and any surviving
 *  entry will just be re-fetched or overwritten on next use. */
export async function deleteKokoroCache(modelId: KokoroModelId): Promise<void> {
  // The worker keeps loaded models in memory; drop them with the files.
  resetKokoroWorker();
  try {
    const raw = localStorage.getItem(KOKORO_DOWNLOADED_KEY);
    if (raw) {
      const set = new Set<string>(JSON.parse(raw) as string[]);
      set.delete(modelId);
      localStorage.setItem(KOKORO_DOWNLOADED_KEY, JSON.stringify([...set]));
    }
  } catch {
    // Best-effort flag cleanup.
  }
  const repo = KOKORO_MODEL_REPOS[modelId];
  if (!repo || typeof caches === 'undefined') return;
  try {
    for (const cacheName of await caches.keys()) {
      const cache = await caches.open(cacheName);
      for (const req of await cache.keys()) {
        if (req.url.includes(repo)) await cache.delete(req);
      }
    }
  } catch (err) {
    // Best-effort: Cache Storage may be missing in some WebViews; surviving
    // shards are self-correcting on next download.
    console.warn('[kokoro] cache delete failed:', err);
  }
}
