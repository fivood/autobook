/**
 * Which installed local model does which job.
 *
 * "The largest one installed" is wrong as soon as a translation-only model is
 * among them. Hy-MT2 7B outranks Qwen3.5 4B on size, but it only translates:
 * asked for a gloss, a correction or tags it answers with a translation. The
 * other way round, it translates a book better than a general model twice its
 * size. So the two kinds are told apart first and size only breaks ties:
 *
 *   - books and documents → a translation model
 *   - comic bubbles, review pass, and every non-translation feature → a
 *     general model
 *
 * The split is per document, never per sentence: on an 8 GB card the two
 * models don't fit together, and every switch costs a reload of 5–10 s.
 *
 * A model the reader picked by hand always wins. Free of app imports so the
 * node tests can load it.
 */

import type { ModelInfo } from 'translator-workbench';

/**
 * Translation-only models, by the way they are named: an `mt` token
 * (hy-mt2, HY-MT1.5, hunyuan-mt, qwen-mt, opus-mt), "translat…"
 * (translategemma), or one of the older families that say neither.
 */
const TRANSLATION_ONLY = /(?<![a-z])mt(?![a-z])|translat|nllb|m2m|madlad|seamless/i;

/** Fragments for multilingual general-purpose chat models. */
const MULTILINGUAL_GENERAL = /qwen|gemma|aya|llama|mistral/i;

export function isTranslationModel(id: string): boolean {
  return TRANSLATION_ONLY.test(id);
}

/**
 * Parameter counts arrive as strings like "14.8B" or "3B". Parsed to a number
 * so tasks can require a minimum size — a 1.5B model is fine for glossing a
 * word but should not be handed a chapter to translate.
 */
export function parseParameterBillions(parameterSize: string | undefined): number {
  const match = /([\d.]+)\s*([BM])/i.exec(parameterSize || '');
  const value = Number(match?.[1]);
  if (!match || !Number.isFinite(value)) return 0;
  return match[2]?.toUpperCase() === 'M' ? value / 1000 : value;
}

/** Fit for translating long text. Higher is better. */
export function scoreDraftModel(model: ModelInfo): number {
  const billions = parseParameterBillions(model.parameterSize);
  if (isTranslationModel(model.id)) return 1000 + billions;
  return MULTILINGUAL_GENERAL.test(model.id) ? 500 + billions : billions;
}

/** Best local model for a book or document, or undefined if none are installed. */
export function pickDraftModel(models: readonly ModelInfo[]): ModelInfo | undefined {
  return [...models].sort((a, b) => scoreDraftModel(b) - scoreDraftModel(a))[0];
}

/**
 * Largest installed model that can follow instructions, or undefined.
 * `minBillions` lets a task decline a model too small for it. A machine with
 * nothing but a translation model gets undefined, so those features fall back
 * to the cloud or stay hidden instead of answering with a translation.
 */
export function pickGeneralModel(
  models: readonly ModelInfo[],
  minBillions = 0
): ModelInfo | undefined {
  return models
    .filter(
      (m) => !isTranslationModel(m.id) && parseParameterBillions(m.parameterSize) >= minBillions
    )
    .sort(
      (a, b) =>
        parseParameterBillions(b.parameterSize) - parseParameterBillions(a.parameterSize) ||
        (b.size || 0) - (a.size || 0)
    )[0];
}

/** `long`: books and documents. `short`: comic bubbles. `review`: polishing a draft. */
export type TranslationKind = 'long' | 'short' | 'review';

/** Model id for a translation job; '' when nothing is installed. */
export function pickTranslationModel(
  models: readonly ModelInfo[],
  kind: TranslationKind,
  chosen = ''
): string {
  if (chosen && models.some((m) => m.id === chosen)) return chosen;
  const general = kind === 'long' ? undefined : pickGeneralModel(models);
  return (general || pickDraftModel(models))?.id || '';
}
