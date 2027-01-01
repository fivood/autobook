/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, AutoBook Authors
 * All rights reserved.
 *
 * Worker half of auto-reader-kokoro.ts. Kokoro runs here, not on the page:
 * transformers.js loads ONNX Runtime's glue from jsDelivr and compiles WASM,
 * and the page CSP forbids both ("no available backend found"). Vite emits
 * this file as plain .js, which Tauri serves without a CSP — it adds one only
 * to .html. Through 1.63.0 Kokoro ran on the page and never spoke in the
 * installed app; dev serves no CSP, so it worked there.
 */

import { KokoroTTS, type GenerateOptions } from 'kokoro-js';

export type KokoroRequest =
  | { id: number; type: 'load'; repo: string }
  | { id: number; type: 'generate'; repo: string; text: string; voice: string };

export type KokoroResponse =
  | { id: number; type: 'progress'; file?: string; loaded: number; total: number }
  | { id: number; type: 'loaded'; voices: string[] }
  | { id: number; type: 'audio'; wav: Blob }
  | { id: number; type: 'error'; message: string };

const post = (msg: KokoroResponse) => self.postMessage(msg);

const models = new Map<string, Promise<KokoroTTS>>();

/** Download progress goes to the request that started the load; the page
 *  dedupes loads per model, so nobody else is waiting on it. */
function load(repo: string, id: number): Promise<KokoroTTS> {
  let model = models.get(repo);
  if (!model) {
    model = KokoroTTS.from_pretrained(repo, {
      dtype: 'q8',
      device: 'wasm',
      progress_callback: (info: { status?: string; file?: string; loaded?: number; total?: number }) => {
        if (info?.status === 'progress' || info?.status === 'download') {
          post({ id, type: 'progress', file: info.file, loaded: Number(info.loaded || 0), total: Number(info.total || 0) });
        }
      }
    });
    model.catch(() => models.delete(repo));
    models.set(repo, model);
  }
  return model;
}

self.onmessage = async (event: MessageEvent<KokoroRequest>) => {
  const req = event.data;
  try {
    const tts = await load(req.repo, req.id);
    if (req.type === 'load') {
      post({ id: req.id, type: 'loaded', voices: Object.keys(tts.voices ?? {}) });
      return;
    }
    // The page checks the voice against this model's list before asking.
    const audio = await tts.generate(req.text, { voice: req.voice as GenerateOptions['voice'] });
    post({ id: req.id, type: 'audio', wav: audio.toBlob() });
  } catch (err) {
    post({ id: req.id, type: 'error', message: (err as Error)?.message || String(err) });
  }
};
