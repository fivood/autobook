import { fetch as httpFetch } from '@tauri-apps/plugin-http';
import type { AiFetch } from '$lib/data/ai/ai-client';

/**
 * Model requests through the Tauri HTTP plugin, which is not bound by CORS
 * (see `aiFetch` in ai-client.ts for which providers needed this).
 *
 * The plugin reports a cancelled request as `Error('Request cancelled')`, and
 * a body read cut off by the abort as a bare string. Everything that calls a
 * model reads `err.name === 'AbortError'` as "the user stopped it" — the
 * auto-tag job marks such a run finished rather than failed, the reader
 * drawer shows no error — so both are turned back into a real AbortError.
 */
function abortError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError');
}

export const tauriAiFetch: AiFetch = async (input, init) => {
  const signal = init?.signal ?? undefined;
  // The plugin stamps every request with the page's Origin, which in the
  // installed Windows app is http://tauri.localhost. Ollama answers any
  // origin missing from its allow-list (localhost, 127.0.0.1, tauri://*) with
  // a 403, so the CORS fix would still have needed OLLAMA_ORIGINS there —
  // while dev, at localhost:5281, sailed through. An empty value makes the
  // plugin drop the header (needs its `unsafe-headers` feature); model APIs
  // don't look at it.
  const headers = new Headers(init?.headers);
  headers.set('Origin', '');
  let res: Response;
  try {
    res = await httpFetch(input, { ...init, headers });
  } catch (err) {
    throw signal?.aborted ? abortError() : err;
  }
  if (!res.body || !signal) return res;

  const reader = res.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (err) {
        controller.error(signal.aborted ? abortError() : err);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    }
  });
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
};
