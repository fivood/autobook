<script lang="ts">
  import SettingsSectionHeader from '$lib/components/settings/settings-section-header.svelte';
  import AiProviderSetup from '$lib/components/ai/ai-provider-setup.svelte';
  import SettingsAiFeatures from '$lib/components/settings/settings-ai-features.svelte';
  /**
   * One place for every model endpoint the app talks to.
   *
   * Before this, cloud AI config lived inside the reader's AI drawer (you had
   * to open a book to reach it), the local-runtime settings had no UI at all,
   * and the gloss toggle was read but never settable. Those are the same kind
   * of setting and belong together — a user deciding "what model does what"
   * should not have to know which feature happened to ship the control.
   *
   * TTS keeps its own section: its config is about voices and playback, not
   * about which LLM answers a request.
   *
   * Order is by how many people need it: the cloud service (pick, paste,
   * test) first; local runtimes and the translation workbench's knobs stay
   * folded away, since most readers never touch them.
   */
  import { onMount } from 'svelte';
  import Fa from 'svelte-fa';
  import { faRotateRight, faCheck, faCircleQuestion } from '@fortawesome/free-solid-svg-icons';
  import { inputClasses } from '$lib/css-classes';
  import {
    aiLocalBaseUrl$,
    aiLocalModel$,
    qwenMtApiKey$,
    qwenMtBaseUrl$,
    qwenMtModel$,
    translateBatchSegments$,
    translateChunkChars$,
    translateDraftSource$,
    translateLocalModel$,
    translateMaxSourceChars$,
    translateReviewSource$,
    translateTargetLang$
  } from '$lib/data/store';
  import {
    localProbe$,
    probeLocalModels,
    resolveLocalModel
  } from '$lib/data/ai/local-model';
  import { classifyAiError } from '$lib/data/ai/ai-client';
  import { parseParameterBillions, pickTranslationModel } from '$lib/data/translation/translation-model-registry';
  import { isTauri } from '$lib/data/env';
  import { t } from '$lib/i18n';

  let probing = false;

  onMount(() => {
    probeLocalModels().catch(() => {
      // Failure is already folded into localProbe$; nothing to surface here.
    });
  });

  async function reprobe() {
    probing = true;
    try {
      await probeLocalModels(true);
    } finally {
      probing = false;
    }
  }

  function formatSize(bytes: number): string {
    if (!bytes) return '';
    return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  }

  /**
   * resolveLocalModel reads localProbe$ / aiLocalModel$ through getValue(),
   * which Svelte's reactive tracker cannot see. The unused parameters exist
   * only to declare those dependencies at the call site — without them the
   * results freeze at their pre-probe values (the auto-pick label rendered
   * empty, and the per-feature lines never followed the dropdown).
   */
  function pickLocal(minBillions: number, _probe: unknown, _chosen: unknown): string {
    return resolveLocalModel(minBillions);
  }

  $: models = $localProbe$.models;
  $: autoPick = pickLocal(0, $localProbe$, $aiLocalModel$);
</script>

<SettingsSectionHeader title={$t('settings.ai.serviceHeading')} hint={$t('settings.ai.serviceDescription')} />
<div class="settings-fields">
  <AiProviderSetup />
</div>

<SettingsSectionHeader title={$t('settings.ai.featuresHeading')} hint={$t('settings.ai.featuresDescription')} />
<SettingsAiFeatures />

<SettingsSectionHeader title={$t('settings.ai.localHeading')} hint={$t('settings.ai.localDescription')} />
<details class="settings-fields rounded-md border border-current/20 px-3 py-2" open={$localProbe$.status === 'ready'}>
  <summary class="cursor-pointer">
    <b>Ollama</b>
    <span class="text-sm text-muted">
      · {$localProbe$.status === 'ready'
        ? $t('settings.ai.foundModels', { n: models.length })
        : $localProbe$.status === 'probing'
          ? $t('settings.ai.probing')
          : $t('settings.ai.localSummaryNone')}
    </span>
  </summary>
  <div class="mt-3">

  <label class="mb-3 block">
    <span class="settings-field-label">{$t('settings.ai.localBaseUrl')}</span>
    <input type="text" class={inputClasses} bind:value={$aiLocalBaseUrl$} spellcheck="false" />
  </label>

  <div class="mb-3 flex items-center gap-2">
    <button
      type="button"
      class="settings-btn whitespace-nowrap"
      disabled={probing}
      on:click={reprobe}
    >
      <Fa icon={faRotateRight} size="xs" spin={probing} />
      {probing ? $t('settings.ai.probing') : $t('settings.ai.reprobe')}
    </button>

    {#if $localProbe$.status === 'ready'}
      <span class="inline-flex items-center gap-1.5 text-xs" style="color:var(--link-color)">
        <Fa icon={faCheck} size="xs" />
        {$t('settings.ai.foundModels', { n: models.length })}
      </span>
    {:else if $localProbe$.status === 'unavailable'}
      <span class="inline-flex items-center gap-1.5 text-xs text-muted" title={$localProbe$.error}>
        <Fa icon={faCircleQuestion} size="xs" />
        {$t('settings.ai.notDetected')}
      </span>
    {/if}
  </div>

  {#if $localProbe$.status === 'unavailable' && $localProbe$.error}
    <!-- A rejected CORS preflight and a runtime that is not running are the
         same opaque TypeError in the browser, so the raw reason is shown
         rather than guessed at. -->
    <p class="mb-3 rounded border border-current/20 p-2 text-xs text-muted leading-relaxed">
      {classifyAiError($localProbe$.error) === 'insecure' ? $t('ai.error.insecure') : $localProbe$.error}
      {#if !isTauri()}
        <br />
        {$t('settings.ai.corsHint')}
      {/if}
    </p>
  {/if}

  {#if models.length}
    <label class="mb-3 block">
      <span class="settings-field-label">{$t('settings.ai.localModel')}</span>
      <select class={inputClasses} bind:value={$aiLocalModel$}>
        <option value="">{$t('settings.ai.autoPick', { model: autoPick })}</option>
        {#each models as m (m.id)}
          <option value={m.id}>
            {m.id}
            {m.parameterSize ? ` · ${m.parameterSize}` : ''}
            {m.size ? ` · ${formatSize(m.size)}` : ''}
          </option>
        {/each}
      </select>
    </label>
  {/if}

  {#if models.length && !models.some((m) => parseParameterBillions(m.parameterSize) >= 3)}
    <p class="mb-3 text-xs text-muted">{$t('settings.ai.allModelsSmall')}</p>
  {/if}
  <p class="mb-1 text-xs text-muted leading-relaxed">{$t('ai.localHint')}</p>
  </div>
</details>

<SettingsSectionHeader title={$t('settings.translate.heading')} hint={$t('settings.translate.description')} />
<details class="settings-fields rounded-md border border-current/20 px-3 py-2">
  <summary class="cursor-pointer text-sm">{$t('settings.translate.summary')}</summary>
  <div class="mt-3">

  <label class="mb-3 block">
    <span class="settings-field-label">{$t('settings.translate.targetLang')}</span>
    <input type="text" class={inputClasses} bind:value={$translateTargetLang$} spellcheck="false" />
  </label>

  <div class="mb-3 grid gap-3 sm:grid-cols-2">
    <label class="block">
      <span class="settings-field-label">{$t('settings.translate.draftSource')}</span>
      <select class={inputClasses} bind:value={$translateDraftSource$}>
        <option value="local">{$t('translate.source.local')}</option>
        <option value="cloud">{$t('translate.source.cloud')}</option>
      </select>
    </label>
    <label class="block">
      <span class="settings-field-label">{$t('settings.translate.reviewSource')}</span>
      <select class={inputClasses} bind:value={$translateReviewSource$}>
        <option value="local">{$t('translate.source.local')}</option>
        <option value="cloud">{$t('translate.source.cloud')}</option>
      </select>
    </label>
  </div>

  {#if models.length}
    <label class="mb-3 block">
      <span class="settings-field-label">{$t('settings.translate.localModel')}</span>
      <select class={inputClasses} bind:value={$translateLocalModel$}>
        <option value="">
          {$t('settings.translate.autoByText', {
            long: pickTranslationModel(models, 'long'),
            short: pickTranslationModel(models, 'short')
          })}
        </option>
        {#each models as m (m.id)}
          <option value={m.id}>{m.id}</option>
        {/each}
      </select>
    </label>
  {/if}

  <label class="mb-3 block">
    <span class="settings-field-label">{$t('settings.translate.chunkChars')}</span>
    <input type="number" class={inputClasses} min="4000" max="100000" step="1000" bind:value={$translateChunkChars$} />
  </label>

  <div class="mb-3 grid gap-3 sm:grid-cols-2">
    <label class="block">
      <span class="settings-field-label">{$t('settings.translate.batchSegments')}</span>
      <input type="number" class={inputClasses} min="1" max="50" step="1" bind:value={$translateBatchSegments$} />
    </label>
    <label class="block">
      <span class="settings-field-label">{$t('settings.translate.maxSourceChars')}</span>
      <input type="number" class={inputClasses} min="500" max="60000" step="500" bind:value={$translateMaxSourceChars$} />
    </label>
  </div>

  <p class="settings-field-label mt-5">{$t('settings.ai.qwenMtHeading')}</p>
  <p class="mb-3 text-xs leading-relaxed text-muted">{$t('settings.ai.qwenMtDescription')}</p>

  <label class="mb-3 block">
    <span class="settings-field-label">{$t('settings.ai.qwenMtBaseUrl')}</span>
    <input type="text" class={inputClasses} bind:value={$qwenMtBaseUrl$} spellcheck="false" placeholder="https://…/compatible-mode/v1" />
  </label>
  <label class="mb-3 block">
    <span class="settings-field-label">{$t('settings.ai.qwenMtApiKey')}</span>
    <input type="password" class={inputClasses} bind:value={$qwenMtApiKey$} spellcheck="false" autocomplete="off" />
  </label>
  <label class="mb-3 block">
    <span class="settings-field-label">{$t('settings.ai.qwenMtModel')}</span>
    <input type="text" class={inputClasses} bind:value={$qwenMtModel$} spellcheck="false" />
  </label>
  </div>
</details>
