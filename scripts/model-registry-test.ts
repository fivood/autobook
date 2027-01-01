/**
 * Unit tests for translation-model-registry capability scoring.
 * Run: node --experimental-strip-types scripts/model-registry-test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isTranslationModel,
  pickDraftModel,
  pickGeneralModel,
  pickTranslationModel,
  scoreDraftModel
} from '../src/lib/data/translation/translation-model-registry.ts';
import type { ModelInfo } from 'translator-workbench';

const m = (id: string, parameterSize?: string): ModelInfo => ({ id, parameterSize });

test('draft prefers translation-specialized over larger general', () => {
  const models = [
    m('qwen2.5:14b', '14.8B'),
    m('hy-mt2:7b', '7B'),
    m('gemma3:12b', '12.2B')
  ];
  assert.equal(scoreDraftModel(models[0]), 514.8);
  assert.equal(scoreDraftModel(models[1]), 1007);
  assert.equal(scoreDraftModel(models[2]), 512.2);
  assert.equal(pickDraftModel(models)?.id, 'hy-mt2:7b');
});

test('draft falls back to largest when no translation model', () => {
  const models = [m('gemma3:12b', '12.2B'), m('qwen2.5:7b', '7.6B')];
  assert.equal(pickDraftModel(models)?.id, 'gemma3:12b');
});

test('draft returns undefined for empty list', () => {
  assert.equal(pickDraftModel([]), undefined);
});

test('review excludes translation-specialized', () => {
  const models = [m('hy-mt2:7b', '7B'), m('qwen2.5:14b', '14.8B')];
  assert.equal(pickTranslationModel(models, 'review'), 'qwen2.5:14b');
});

test('review falls back to any model if only translation models exist', () => {
  const models = [m('hy-mt2:1.8b', '1.8B'), m('hy-mt2:7b', '7B')];
  assert.equal(pickTranslationModel(models, 'review'), 'hy-mt2:7b');
});

test('translation-only models are recognised by how they are named', () => {
  for (const id of [
    'maternion/hy-mt2:7b',
    'hf.co/tencent/Hy-MT2-7B-GGUF:Q4_K_M',
    'HY-MT1.5-1.8B',
    'hunyuan-mt:7b',
    'translategemma:4b',
    'nllb-200',
    'madlad400'
  ]) {
    assert.ok(isTranslationModel(id), id);
  }
  for (const id of ['qwen3.5:4b-q4_K_M', 'gemma4:e4b', 'smtp-helper', 'llama3.2:3b', 'hunyuan:7b']) {
    assert.ok(!isTranslationModel(id), id);
  }
});

/** The pair a reader actually installed: the translation model is the bigger one. */
test('each job gets the right model of a translation + general pair', () => {
  const pair: ModelInfo[] = [
    { ...m('maternion/hy-mt2:7b', '7.5B'), size: 4_624_649_893 },
    { ...m('qwen3.5:4b-q4_K_M', '4.2B'), size: 3_324_173_934 }
  ];
  // Gloss 1.5B, OCR correction 3B, tags and assistant 4B.
  for (const min of [0, 1.5, 3, 4]) {
    assert.equal(pickGeneralModel(pair, min)?.id, 'qwen3.5:4b-q4_K_M', `floor ${min}`);
  }
  assert.equal(pickTranslationModel(pair, 'long'), 'maternion/hy-mt2:7b');
  assert.equal(pickTranslationModel(pair, 'short'), 'qwen3.5:4b-q4_K_M');
  assert.equal(pickTranslationModel(pair, 'review'), 'qwen3.5:4b-q4_K_M');

  // Picked by hand wins for every kind; a pick that was uninstalled doesn't.
  for (const kind of ['long', 'short', 'review'] as const) {
    assert.equal(pickTranslationModel(pair, kind, 'maternion/hy-mt2:7b'), 'maternion/hy-mt2:7b');
  }
  assert.equal(pickTranslationModel(pair, 'long', 'qwen2.5:14b'), 'maternion/hy-mt2:7b');
});

test('general features get nothing from a translation model alone', () => {
  assert.equal(pickGeneralModel([m('hy-mt2:7b', '7.5B')]), undefined);
});
