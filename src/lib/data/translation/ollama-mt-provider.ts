/**
 * Translation-only models on Ollama (Hy-MT2 and relatives).
 *
 * The workbench's OllamaProvider sends a system prompt and a JSON array of
 * segments and expects JSON back. That is a chat model's job. Hy-MT2 has no
 * system prompt and documents no multi-segment format; given one, it cut
 * paragraphs short and then hung until the 180 s timeout. Its model card asks
 * for one user message holding the instruction and the text, so this sends one
 * segment per request.
 *
 * Neighbouring segments are deliberately not sent as background, although the
 * card has a template for it: on sentence fragments (any paragraph with an
 * italic word in it) the background leaked into the translation.
 */

import { OllamaProvider, type TranslationRequest, type TranslationResult } from 'translator-workbench';

/**
 * Hunyuan's 7B translation models have their own markers. The popular Ollama
 * uploads ship the 1.8B's chat template with them (`<｜hy_User｜>` …), which is
 * plain text to this vocabulary: most paragraphs came back empty after one
 * token. The markers belong to the model, not to the upload, so they are sent
 * from here (`raw`) and any build works.
 */
const HUNYUAN_MT_7B = /(?:hy|hunyuan)-?mt.*7b/i;

const TIMEOUT_MS = 180_000;

function targetName(code: string): string {
  if (/^zh\b/i.test(code)) return /tw|hk|mo|hant/i.test(code) ? '繁体中文' : '简体中文';
  try {
    return new Intl.DisplayNames(['zh-CN'], { type: 'language' }).of(code) || code;
  } catch {
    // The target language is a free text field, so it may already be a name.
    return code;
  }
}

export function buildMtPrompt(
  source: string,
  request: Pick<TranslationRequest, 'targetLanguage' | 'glossary'>
): string {
  const haystack = source.toLocaleLowerCase();
  const terms = request.glossary
    .filter((g) => g.approved && g.target && haystack.includes(g.source.toLocaleLowerCase()))
    .map((g) => `${g.source} 翻译成 ${g.target}`);
  return [
    ...(terms.length ? ['参考下面的翻译：', ...terms, ''] : []),
    `将以下文本翻译为${targetName(request.targetLanguage)}，注意只需要输出翻译后的结果，不要额外解释：`,
    '',
    source
  ].join('\n');
}

export class OllamaMtProvider extends OllamaProvider {
  private readonly url: string;
  private readonly send: typeof fetch;

  constructor(options: { baseUrl: string; fetchImpl: typeof fetch }) {
    super(options);
    this.url = `${options.baseUrl.replace(/\/$/, '')}/api/generate`;
    this.send = options.fetchImpl;
  }

  override async translate(request: TranslationRequest): Promise<TranslationResult[]> {
    const results: TranslationResult[] = [];
    for (const { id, source } of request.segments) {
      const prompt = buildMtPrompt(source, request);
      const timeout = AbortSignal.timeout(TIMEOUT_MS);
      const response = await this.send(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: request.model,
          stream: false,
          think: false,
          ...(HUNYUAN_MT_7B.test(request.model)
            ? { raw: true, prompt: `<|startoftext|>${prompt}<|extra_0|>` }
            : { prompt }),
          options: {
            // The card's recommended sampling.
            temperature: 0.7,
            top_p: 0.6,
            top_k: 20,
            repeat_penalty: 1.05,
            // Ollama's own default (16K here) pushed the 7B partly off an 8 GB
            // card: 31 tokens/s against 64 at 8K. A paragraph and its
            // translation fit in 8K; only an unbroken wall of text needs more.
            num_ctx: source.length > 5000 ? 32768 : 8192
          }
        }),
        signal: request.signal ? AbortSignal.any([request.signal, timeout]) : timeout
      });
      if (!response.ok) throw new Error(`Ollama translation failed: HTTP ${response.status}`);
      const body = (await response.json()) as { response?: string; done_reason?: string };
      const target = (body.response || '').trim();
      // Both would otherwise be saved as a finished translation.
      if (!target) throw new Error(`${request.model} returned an empty translation.`);
      if (body.done_reason === 'length') throw new Error(`${request.model} ran out of context.`);
      results.push({ segmentId: id, target });
    }
    return results;
  }
}
