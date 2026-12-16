/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { Observable } from 'rxjs';
import { isTauri } from '$lib/data/env';
import { engineForLang, langSlotOf } from '$lib/data/tts/voice-by-lang';
import { AutoReaderContinuous } from './auto-reader';
import { AutoReaderCustom } from './auto-reader-custom';
import { AutoReaderEdge } from './auto-reader-edge';
import { AutoReaderKokoro } from './auto-reader-kokoro';
import { AutoReaderSapi } from './auto-reader-sapi';
import type { AutoReader } from './types';

/** `language`: the book's — the engine is chosen per language (voice-by-lang.ts). */
export function createAutoReader(language: string | undefined, destroy$: Observable<void>): AutoReader {
  const engine = engineForLang(langSlotOf(language));
  // Kokoro is browser-side ONNX so it's available in both Tauri and web builds.
  if (engine === 'kokoro') return new AutoReaderKokoro(destroy$);
  if (isTauri()) {
    if (engine === 'sapi') return new AutoReaderSapi(destroy$);
    if (engine === 'custom') return new AutoReaderCustom(destroy$);
    // Edge TTS uses a WSS pipe to Microsoft's consumer endpoint — needs the
    // Rust command that speaks the framing protocol.
    if (engine === 'edge') return new AutoReaderEdge(destroy$);
  }
  return new AutoReaderContinuous(destroy$);
}
