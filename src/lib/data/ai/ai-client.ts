export type AiProvider = 'anthropic' | 'openai' | 'ollama';

/**
 * How long the app waits on complete silence from a model endpoint before
 * giving up. Generous on purpose: Ollama loading a large model on the first
 * request legitimately takes a minute or more, and the clock resets on every
 * token, so this only fires when nothing at all is arriving.
 *
 * Every call here used to be unbounded. An endpoint that accepts the
 * connection and then stalls — a busy Ollama, a half-open proxy tunnel, a
 * cloud endpoint that hangs — left `await reader.read()` waiting forever:
 * the reader drawer spun with no error, and the batch jobs sat on "running"
 * with their abort controller still held, so no new run could start.
 */
const SILENCE_TIMEOUT_MS = 180_000;

/**
 * Wording of the timeout error. This module stays free of app imports so the
 * node tests can load it; the root layout swaps in the i18n version at startup
 * (`setAiTimeoutText`), which every caller that shows `err.message` picks up.
 */
let timeoutText = (label: string, seconds: number) =>
  `${label} 在 ${seconds} 秒内没有任何响应。` +
  '请检查模型服务是否在运行、地址是否正确；本地模型首次加载较慢时可以稍后重试。';

export function setAiTimeoutText(fn: (label: string, seconds: number) => string) {
  timeoutText = fn;
}

/** Thrown when SILENCE_TIMEOUT_MS elapses with nothing arriving. */
export class AiTimeoutError extends Error {
  constructor(label: string, timeoutMs = SILENCE_TIMEOUT_MS) {
    super(timeoutText(label, Math.round(timeoutMs / 1000)));
    this.name = 'AiTimeoutError';
  }
}

/**
 * The fetch every model request goes through. Plain browser fetch is subject
 * to CORS, and OpenAI, 智谱, 火山方舟 and Ollama Cloud send no CORS headers at
 * all — from the app's origin they were simply unreachable, and a local Ollama
 * needed OLLAMA_ORIGINS edited before it could be found. The root layout swaps
 * in the Tauri HTTP plugin (`tauri-ai-fetch.ts`); this module stays free of
 * Tauri imports so the node tests can load it.
 */
export type AiFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

let fetchImpl: AiFetch = (input, init) => fetch(input, init);

export function setAiFetch(fn: AiFetch) {
  fetchImpl = fn;
}

export const aiFetch: AiFetch = (input, init) => fetchImpl(input, init);

/**
 * A non-2xx answer from a model endpoint. Kept as its own type so the status
 * survives to the UI — callers used to get only a message string and the
 * reader saw `OpenAI 401: {...}` with no idea what to do about it.
 */
export class AiHttpError extends Error {
  // Plain fields, not parameter properties: the node tests run in
  // strip-only TypeScript mode, which rejects those.
  readonly label: string;
  readonly status: number;
  readonly body: string;
  constructor(label: string, status: number, body: string) {
    super(`${label} ${status}: ${body}`);
    this.name = 'AiHttpError';
    this.label = label;
    this.status = status;
    this.body = body;
  }
}

export type AiErrorKind =
  | 'auth'
  | 'balance'
  | 'model'
  | 'rate'
  | 'region'
  | 'server'
  | 'network'
  | 'insecure'
  | 'timeout'
  | 'cancelled'
  | 'unknown';

/**
 * What went wrong, in terms a reader can act on. Providers disagree on status
 * codes for the same problem (an empty balance is 402 at DeepSeek, 429
 * `insufficient_quota` at OpenAI, 400 `Arrearage` at 百炼, 429 "monthly
 * spending cap" at Gemini), so the body is checked before the status.
 */
export function classifyAiError(err: unknown): AiErrorKind {
  if (err instanceof AiTimeoutError) return 'timeout';
  if ((err as { name?: string })?.name === 'AbortError') return 'cancelled';
  if (err instanceof AiHttpError) {
    const body = err.body;
    if (/unsupported_country|region.*not supported|not available in your (country|region)/i.test(body))
      return 'region';
    if (/insufficient.?(balance|quota|credit)|arrearage|余额不足|欠费|exceeded your current quota|spend(ing)? cap/i.test(body))
      return 'balance';
    // Gemini answers a bad key with 400 INVALID_ARGUMENT, not 401.
    if (err.status === 401 || err.status === 403 || /api.?key.{0,20}(not valid|invalid)|(invalid|incorrect).{0,20}api.?key/i.test(body))
      return 'auth';
    if (err.status === 402) return 'balance';
    if (
      err.status === 404 ||
      /model.{0,40}(not.?exist|not.?found|does not exist|unknown|invalid)|(unknown|invalid|no such) model|model_not_found/i.test(body)
    )
      return 'model';
    if (err.status === 429) return 'rate';
    if (err.status >= 500) return 'server';
    return 'unknown';
  }
  // Plain http is allowed to this computer only (http scope in
  // src-tauri/capabilities/default.json); anything else never leaves the app.
  if (/not allowed on the configured scope/i.test((err as Error)?.message ?? String(err))) return 'insecure';
  // Browser fetch fails with TypeError; the Tauri plugin rejects with a bare
  // string from reqwest ("error sending request for url …").
  if (err instanceof TypeError || typeof err === 'string') return 'network';
  return 'unknown';
}

/**
 * Abort signal that fires on the caller's abort OR on silence.
 *
 * The distinction matters more than it looks: callers treat `AbortError` as
 * "the user cancelled" — the auto-tag job marks such a run *finished* rather
 * than failed. A timeout surfacing as a plain AbortError would therefore be
 * reported to the user as a successful, complete run.
 */
function silenceGuard(
  caller: AbortSignal | undefined,
  label: string,
  timeoutMs = SILENCE_TIMEOUT_MS
) {
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  const onCallerAbort = () => ctrl.abort();
  const bump = () => {
    if (timedOut) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, timeoutMs);
  };

  if (caller?.aborted) ctrl.abort();
  else caller?.addEventListener('abort', onCallerAbort);
  bump();

  return {
    signal: ctrl.signal,
    bump,
    dispose() {
      clearTimeout(timer);
      caller?.removeEventListener('abort', onCallerAbort);
    },
    /** `err`, replaced by a timeout error when silence is what aborted it. */
    wrap(err: unknown): unknown {
      return timedOut ? new AiTimeoutError(label, timeoutMs) : err;
    }
  };
}

export interface AiMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiClientOpts {
  provider: AiProvider;
  apiKey: string;
  baseUrl?: string;
  model: string;
}

export interface StreamRequest {
  system: string;
  messages: AiMessage[];
  maxTokens?: number;
  signal?: AbortSignal;
  /** Override the silence timeout (the reader assistant's setting, tests). */
  silenceTimeoutMs?: number;
  /**
   * Context window to ask a local Ollama model for. Ollama's default is a few
   * thousand tokens and it silently drops the *start* of a longer prompt —
   * the system prompt with the spoiler rules goes first. Ignored elsewhere:
   * cloud and OpenAI-compatible servers size their own context.
   */
  contextTokens?: number;
}

export async function* streamChat(
  opts: AiClientOpts,
  req: StreamRequest
): AsyncGenerator<string, void, void> {
  if (opts.provider === 'anthropic') {
    yield* streamAnthropic(opts, req);
  } else if (opts.provider === 'ollama') {
    yield* streamOllama(opts, req);
  } else {
    yield* streamOpenAi(opts, req);
  }
}

/**
 * One request, one string back. Short tasks — glossing a word, naming a
 * chapter, suggesting tags — have no use for streaming, and a plain awaited
 * call keeps their call sites free of generator plumbing.
 */
export async function chatOnce(
  opts: AiClientOpts,
  req: StreamRequest & { jsonMode?: boolean }
): Promise<string> {
  if (opts.provider === 'ollama') {
    const base = (opts.baseUrl || 'http://127.0.0.1:11434').replace(/\/$/, '');
    const guard = silenceGuard(req.signal, 'Ollama', req.silenceTimeoutMs);
    try {
      const res = await aiFetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: opts.model,
          stream: false,
          // Thinking models (gemma4, qwen3.5) otherwise reason before every
          // answer, and nothing here shows the reasoning: one OCR-correction
          // paragraph on an RTX 3070 took 18.4 s with it, 1.2 s without, same
          // fixes. Models without thinking ignore the field.
          think: false,
          ...(req.jsonMode ? { format: 'json' } : {}),
          options: { temperature: 0, ...(req.contextTokens ? { num_ctx: req.contextTokens } : {}) },
          messages: [{ role: 'system', content: req.system }, ...req.messages]
        }),
        signal: guard.signal
      });
      if (!res.ok) throw new AiHttpError('Ollama', res.status, await safeReadBody(res));
      const data = await res.json();
      return String(data?.message?.content ?? data?.response ?? '').trim();
    } catch (err) {
      throw guard.wrap(err);
    } finally {
      guard.dispose();
    }
  }

  // Anthropic and OpenAI-compatible endpoints both stream cleanly, so the
  // simplest correct implementation is to drain the existing generator rather
  // than maintain a third pair of request shapes.
  let out = '';
  for await (const chunk of streamChat(opts, req)) out += chunk;
  return out.trim();
}

/**
 * Ollama streams newline-delimited JSON rather than SSE, so it needs its own
 * reader — parseSse would find no `data:` prefixes and yield nothing.
 */
async function* streamOllama(
  opts: AiClientOpts,
  req: StreamRequest
): AsyncGenerator<string, void, void> {
  const base = (opts.baseUrl || 'http://127.0.0.1:11434').replace(/\/$/, '');
  const guard = silenceGuard(req.signal, 'Ollama', req.silenceTimeoutMs);
  let res: Response;
  try {
    res = await aiFetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: opts.model,
        stream: true,
        think: false, // see chatOnce; here it is the silence before the first word
        ...(req.contextTokens ? { options: { num_ctx: req.contextTokens } } : {}),
        messages: [{ role: 'system', content: req.system }, ...req.messages]
      }),
      signal: guard.signal
    });
  } catch (err) {
    guard.dispose();
    throw guard.wrap(err);
  }
  if (!res.ok || !res.body) {
    guard.dispose();
    throw new AiHttpError('Ollama', res.status, await safeReadBody(res));
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  try {
    while (true) {
      let value: Uint8Array | undefined;
      let done: boolean;
      try {
        ({ value, done } = await reader.read());
      } catch (err) {
        throw guard.wrap(err);
      }
      if (done) break;
      guard.bump();
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        try {
          const data = JSON.parse(line);
          const text = data?.message?.content;
          if (typeof text === 'string' && text) yield text;
          if (data?.done) return;
        } catch {
          // A partial line can arrive mid-chunk; the next read completes it.
        }
      }
    }
  } finally {
    guard.dispose();
    reader.releaseLock();
  }
}

async function* streamAnthropic(
  opts: AiClientOpts,
  req: StreamRequest
): AsyncGenerator<string, void, void> {
  const base = opts.baseUrl?.replace(/\/$/, '') || 'https://api.anthropic.com';
  const guard = silenceGuard(req.signal, 'Anthropic', req.silenceTimeoutMs);
  const res = await aiFetch(`${base}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': opts.apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    },
    body: JSON.stringify({
      model: opts.model,
      max_tokens: req.maxTokens ?? 4096,
      system: req.system,
      stream: true,
      messages: req.messages
    }),
    signal: guard.signal
  }).catch((err) => {
    guard.dispose();
    throw guard.wrap(err);
  });
  if (!res.ok || !res.body) {
    guard.dispose();
    throw new AiHttpError('Anthropic', res.status, await safeReadBody(res));
  }
  try {
    for await (const event of parseSse(res.body, guard.bump)) {
      if (event.event === 'content_block_delta') {
        try {
          const data = JSON.parse(event.data);
          const text = data?.delta?.text;
          if (typeof text === 'string') yield text;
        } catch {
          // ignore parse errors per event
        }
      } else if (event.event === 'message_stop') {
        return;
      } else if (event.event === 'error') {
        throw new Error(`Anthropic stream error: ${event.data}`);
      }
    }
  } catch (err) {
    throw guard.wrap(err);
  } finally {
    guard.dispose();
  }
}

async function* streamOpenAi(
  opts: AiClientOpts,
  req: StreamRequest
): AsyncGenerator<string, void, void> {
  const base = opts.baseUrl?.replace(/\/$/, '') || 'https://api.openai.com/v1';
  const messages: { role: string; content: string }[] = [
    { role: 'system', content: req.system },
    ...req.messages
  ];
  const guard = silenceGuard(req.signal, 'OpenAI', req.silenceTimeoutMs);
  const res = await aiFetch(`${base}/chat/completions`, {
    method: 'POST',
    // Local OpenAI-compatible servers (LM Studio, llama.cpp, Ollama's /v1)
    // take no key; sending `Bearer ` with nothing after it trips some of them.
    headers: {
      'content-type': 'application/json',
      ...(opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {})
    },
    body: JSON.stringify({
      model: opts.model,
      stream: true,
      messages,
      // api.openai.com rejects `max_tokens` on its reasoning models and wants
      // `max_completion_tokens`, which other OpenAI-compatible servers mostly
      // do not know — so only the official host gets the new name.
      [/\/\/api\.openai\.com\//.test(`${base}/`) ? 'max_completion_tokens' : 'max_tokens']: req.maxTokens ?? 4096
    }),
    signal: guard.signal
  }).catch((err) => {
    guard.dispose();
    throw guard.wrap(err);
  });
  if (!res.ok || !res.body) {
    guard.dispose();
    throw new AiHttpError('OpenAI', res.status, await safeReadBody(res));
  }
  try {
    for await (const event of parseSse(res.body, guard.bump)) {
      if (event.data === '[DONE]') return;
      try {
        const data = JSON.parse(event.data);
        const text = data?.choices?.[0]?.delta?.content;
        if (typeof text === 'string') yield text;
      } catch {
        // ignore
      }
    }
  } catch (err) {
    throw guard.wrap(err);
  } finally {
    guard.dispose();
  }
}

/**
 * Ids a chat request can use. Model names go stale fast — `deepseek-chat` was
 * retired in July 2026, the original kimi-k2 series in May — so the setup UI
 * offers what the provider lists today rather than trusting a typed name.
 */
export async function listModels(opts: AiClientOpts, signal?: AbortSignal): Promise<string[]> {
  let url: string;
  let headers: Record<string, string> = {};
  if (opts.provider === 'anthropic') {
    url = `${opts.baseUrl?.replace(/\/$/, '') || 'https://api.anthropic.com'}/v1/models?limit=100`;
    headers = {
      'x-api-key': opts.apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    };
  } else if (opts.provider === 'ollama') {
    url = `${(opts.baseUrl || 'http://127.0.0.1:11434').replace(/\/$/, '')}/api/tags`;
  } else {
    url = `${opts.baseUrl?.replace(/\/$/, '') || 'https://api.openai.com/v1'}/models`;
    if (opts.apiKey) headers = { authorization: `Bearer ${opts.apiKey}` };
  }
  const label = opts.provider === 'anthropic' ? 'Anthropic' : opts.provider === 'ollama' ? 'Ollama' : 'OpenAI';
  const res = await aiFetch(url, { headers, signal });
  if (!res.ok) throw new AiHttpError(label, res.status, await safeReadBody(res));
  const body = await res.json();
  const entries: Array<{ id?: string; model?: string; name?: string }> = body?.data || body?.models || [];
  // Gemini lists `models/gemini-…`; its chat endpoint wants the bare id.
  const ids = entries.map((m) => (m.id || m.model || m.name || '').replace(/^models\//, '')).filter(Boolean);
  // ponytail: name-based filter; a provider that labels chat models oddly
  // still has the 「自己填写」 escape hatch.
  return [...new Set(ids)]
    .filter((id) => !/embed|rerank|whisper|tts|dall-e|image|audio|moderation|flux|stable-diffusion|kolors|speech|bge-/i.test(id))
    .sort((a, b) => a.localeCompare(b));
}

interface SseEvent {
  event: string;
  data: string;
}

async function* parseSse(
  body: ReadableStream<Uint8Array>,
  /** Called on every chunk that arrives, to reset the silence clock. */
  onChunk?: () => void
): AsyncGenerator<SseEvent, void, void> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let currentEvent = 'message';
  let currentData = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      onChunk?.();
      if (done) {
        if (currentData) yield { event: currentEvent, data: currentData };
        return;
      }
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).replace(/\r$/, '');
        buffer = buffer.slice(idx + 1);
        if (!line) {
          if (currentData) {
            yield { event: currentEvent, data: currentData };
          }
          currentEvent = 'message';
          currentData = '';
          continue;
        }
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          const chunk = line.slice(5).trimStart();
          currentData = currentData ? `${currentData}\n${chunk}` : chunk;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

async function safeReadBody(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 500);
  } catch {
    return '<no body>';
  }
}
