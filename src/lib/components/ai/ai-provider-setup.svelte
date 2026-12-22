<script lang="ts">
  /**
   * Pick a provider, paste a key, test — the whole cloud setup.
   *
   * Used twice: in full on 设置 → AI, and `compact` inside the reader's AI
   * drawer so a first-run reader can start without leaving the book. Both
   * write the same stores, so there is still only one configuration.
   */
  import { createEventDispatcher, onDestroy } from 'svelte';
  import Fa from 'svelte-fa';
  import {
    faArrowUpRightFromSquare,
    faCheck,
    faCircleExclamation,
    faSpinner
  } from '@fortawesome/free-solid-svg-icons';
  import { inputClasses, primaryButtonClasses } from '$lib/css-classes';
  import {
    aiApiKey$,
    aiBaseUrl$,
    aiMaxTokens$,
    aiModel$,
    aiPreset$,
    aiProvider$,
    aiTimeoutSec$
  } from '$lib/data/store';
  import {
    AI_PRESETS,
    findPreset,
    type AiPreset,
    type AiPresetBadge,
    type AiPresetGroup
  } from '$lib/data/ai/ai-presets';
  import { switchPreset, testConnection, type ConnectionResult } from '$lib/data/ai/ai-setup';
  import { hasCloudCredentials } from '$lib/data/ai/endpoint';
  import { plaintextSecrets$ } from '$lib/data/internal/writable-secret-subject';
  import { isTauri, pagePath } from '$lib/data/env';
  import { t } from '$lib/i18n';

  export let compact = false;

  const dispatch = createEventDispatcher<{ connected: void }>();
  const CUSTOM_MODEL = '__custom__';

  let pickerOpen = false;
  let testing = false;
  let result: ConnectionResult | undefined;
  let models: string[] = [];
  let typingModel = false;
  let abortCtrl: AbortController | undefined;

  onDestroy(() => abortCtrl?.abort());

  $: preset = findPreset($aiPreset$);
  $: configured = !!$aiModel$.trim() && hasCloudCredentials($aiProvider$, $aiApiKey$, $aiBaseUrl$);
  $: showPicker = !compact && (pickerOpen || !preset);
  $: isCustom = preset?.group === 'custom';
  $: recommended = AI_PRESETS.filter((p) => p.group === 'recommended');
  $: modelOptions = orderModels(models, preset?.model ?? '', $aiModel$);
  $: showModelSelect = modelOptions.length > 0 && !typingModel;

  const GROUPS: AiPresetGroup[] = ['recommended', 'payg', 'subscription', 'custom'];

  function presetName(p: AiPreset | undefined, tr: typeof $t): string {
    if (!p) return '';
    return p.labelKey ? tr(p.labelKey) : p.name || p.id;
  }

  function badgeText(badge: AiPresetBadge | undefined, tr: typeof $t): string {
    if (badge === 'value') return tr('ai.badge.value');
    if (badge === 'free') return tr('ai.badge.free');
    if (badge === 'freeTier') return tr('ai.badge.freeTier');
    return '';
  }

  function groupLabel(group: AiPresetGroup, tr: typeof $t): string {
    if (group === 'recommended') return tr('ai.setup.groupRecommended');
    if (group === 'payg') return tr('ai.setup.groupPayg');
    if (group === 'subscription') return tr('ai.setup.groupSubscription');
    return tr('ai.setup.groupCustom');
  }

  /** The preset's own pick first, then the rest; the current model stays listed. */
  function orderModels(list: string[], recommendedId: string, current: string): string[] {
    if (!list.length) return [];
    const rest = list.filter((m) => m !== recommendedId);
    const head = list.includes(recommendedId) ? [recommendedId] : [];
    const all = [...head, ...rest];
    return current && !all.includes(current) ? [current, ...all] : all;
  }

  async function choose(id: string) {
    abortCtrl?.abort();
    result = undefined;
    models = [];
    typingModel = false;
    pickerOpen = false;
    await switchPreset(id);
  }

  function onKeyInput(ev: Event) {
    aiApiKey$.next((ev.currentTarget as HTMLInputElement).value.trim());
    result = undefined;
  }

  function onModelChange(ev: Event) {
    const value = (ev.currentTarget as HTMLSelectElement).value;
    if (value === CUSTOM_MODEL) {
      typingModel = true;
      return;
    }
    aiModel$.next(value);
    result = undefined;
  }

  async function runTest() {
    abortCtrl?.abort();
    const ctrl = new AbortController();
    abortCtrl = ctrl;
    testing = true;
    result = undefined;
    try {
      result = await testConnection(ctrl.signal);
      if (result.models.length) models = result.models;
      if (result.ok && $aiModel$.trim()) dispatch('connected');
    } finally {
      if (abortCtrl === ctrl) abortCtrl = undefined;
      testing = false;
    }
  }

  async function openExternal(url: string) {
    try {
      if (isTauri()) {
        const { open } = await import('@tauri-apps/plugin-shell');
        await open(url);
        return;
      }
    } catch {
      // Shell plugin refused: the in-page fallback below still opens it.
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  }
</script>

{#if !compact}
  <div class="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-current/20 px-3 py-2">
    <span
      class="inline-block h-2 w-2 shrink-0 rounded-full"
      class:bg-current={!configured}
      class:opacity-40={!configured}
      style={configured ? 'background:var(--link-color)' : ''}
    />
    <span class="min-w-0 flex-1">
      {#if configured}
        <b>{presetName(preset, $t) || $aiProvider$}</b> · {$aiModel$}
      {:else}
        {$t('ai.setup.notConnected')}
      {/if}
    </span>
    {#if preset && !showPicker}
      <button type="button" class="settings-btn" on:click={() => (pickerOpen = true)}>
        {$t('ai.setup.change')}
      </button>
    {/if}
  </div>
{/if}

{#if showPicker}
  <p class="settings-field-label">{$t('ai.setup.stepPick')}</p>
  <div class="mb-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
    {#each recommended as p (p.id)}
      <button
        type="button"
        class="settings-btn flex-col !items-start gap-0.5 !py-2 text-left"
        class:bg-soft-active={p.id === $aiPreset$}
        on:click={() => choose(p.id)}
      >
        <span class="font-semibold">{presetName(p, $t)}</span>
        {#if p.badge}<span class="text-xs text-muted">{badgeText(p.badge, $t)}</span>{/if}
      </button>
    {/each}
  </div>
  <details class="mb-3 rounded-md border border-current/20 px-3 py-2" open={!!preset && preset.group !== 'recommended'}>
    <summary class="cursor-pointer text-sm" style="color:var(--link-color)">{$t('ai.setup.more')}</summary>
    {#each GROUPS.filter((g) => g !== 'recommended') as group (group)}
      <p class="mt-3 mb-1 text-xs font-semibold text-muted">{groupLabel(group, $t)}</p>
      <div class="flex flex-wrap gap-1.5">
        {#each AI_PRESETS.filter((p) => p.group === group) as p (p.id)}
          <button
            type="button"
            class="settings-btn !min-h-0 !py-0.5 text-sm"
            class:bg-soft-active={p.id === $aiPreset$}
            on:click={() => choose(p.id)}
          >
            {presetName(p, $t)}{#if p.badge}<span class="ml-1 text-xs text-muted">{badgeText(p.badge, $t)}</span>{/if}
          </button>
        {/each}
      </div>
      {#if group === 'subscription'}
        <p class="mt-2 border-l-2 border-current/30 pl-2 text-xs leading-relaxed text-muted">
          {$t('ai.setup.codingPlanNote')}
        </p>
      {/if}
    {/each}
  </details>
{/if}

{#if compact}
  <label class="mb-2 block">
    <span class="settings-field-label">{$t('ai.setup.provider')}</span>
    <select class={inputClasses} value={$aiPreset$} on:change={(ev) => choose(ev.currentTarget.value)}>
      {#if !preset}<option value="" disabled>{$t('ai.setup.choose')}</option>{/if}
      {#each GROUPS as group (group)}
        <optgroup label={groupLabel(group, $t)}>
          {#each AI_PRESETS.filter((p) => p.group === group) as p (p.id)}
            <option value={p.id}>{presetName(p, $t)}{p.badge ? `（${badgeText(p.badge, $t)}）` : ''}</option>
          {/each}
        </optgroup>
      {/each}
    </select>
  </label>
{/if}

{#if preset}
  {#if isCustom}
    <label class="mb-3 block">
      <span class="settings-field-label">{$t('ai.setup.baseUrlCustom')}</span>
      <input
        type="text"
        class={inputClasses}
        bind:value={$aiBaseUrl$}
        spellcheck="false"
        placeholder={preset.protocol === 'anthropic' ? 'https://api.anthropic.com' : 'https://…/v1'}
        title={$t('ai.baseUrlTooltip')}
      />
    </label>
  {/if}

  <div class="mb-1 flex flex-wrap items-baseline gap-x-3">
    <span class="settings-field-label">{compact ? 'API Key' : $t('ai.setup.stepKey')}</span>
    {#if preset.keyUrl}
      <button
        type="button"
        class="inline-flex items-center gap-1 text-sm underline"
        style="color:var(--link-color)"
        on:click={() => openExternal(preset?.keyUrl ?? '')}
      >
        {$t('ai.setup.getKey', { name: presetName(preset, $t) })}
        <Fa icon={faArrowUpRightFromSquare} size="xs" />
      </button>
    {/if}
  </div>
  <div class="flex items-center gap-2">
    <input
      type="password"
      class="{inputClasses} !mt-0 min-w-0 flex-1"
      value={$aiApiKey$}
      on:input={onKeyInput}
      spellcheck="false"
      autocomplete="off"
      placeholder={isCustom ? $t('ai.keyPlaceholder') : $t('ai.setup.keyPlaceholder')}
    />
    <button
      type="button"
      class="{primaryButtonClasses} gap-1.5 whitespace-nowrap"
      disabled={testing || (!$aiApiKey$ && !isCustom)}
      on:click={runTest}
    >
      {#if testing}<Fa icon={faSpinner} spin size="xs" />{/if}
      {testing ? $t('ai.setup.testing') : $t('ai.setup.test')}
    </button>
  </div>
  {#if preset.noteKey}
    <p class="mt-1 text-xs leading-relaxed text-muted">{$t(preset.noteKey)}</p>
  {/if}

  {#if result}
    <div
      class="mt-2 rounded-md border border-current/20 px-3 py-2 text-sm"
      style="color:{result.ok ? 'var(--link-color)' : 'var(--danger-color)'}"
      role={result.ok ? 'status' : 'alert'}
    >
      <div class="flex items-start gap-1.5">
        <Fa icon={result.ok ? faCheck : faCircleExclamation} size="xs" class="mt-1 shrink-0" />
        <span>{result.message}</span>
      </div>
      {#if result.detail}
        <details class="mt-1 text-xs text-muted" style="color:var(--font-color)">
          <summary class="cursor-pointer">{$t('ai.setup.details')}</summary>
          <p class="mt-1 break-all opacity-80">{result.detail}</p>
        </details>
      {/if}
    </div>
  {/if}

  <label class="mt-3 block">
    <span class="settings-field-label">{$t('ai.setup.model')}</span>
    {#if showModelSelect}
      <select class={inputClasses} value={$aiModel$} on:change={onModelChange}>
        {#if !$aiModel$}<option value="" disabled>{$t('ai.setup.chooseModel')}</option>{/if}
        {#each modelOptions as m (m)}
          <option value={m}>{m}{m === preset.model ? $t('ai.setup.recommended') : ''}</option>
        {/each}
        <option value={CUSTOM_MODEL}>{$t('ai.setup.customModel')}</option>
      </select>
    {:else}
      <div class="flex items-center gap-2">
        <input
          type="text"
          class="{inputClasses} min-w-0 flex-1"
          bind:value={$aiModel$}
          spellcheck="false"
          placeholder={$t('ai.setup.modelPlaceholder')}
        />
        {#if modelOptions.length}
          <button type="button" class="settings-btn mt-1" on:click={() => (typingModel = false)}>
            {$t('ai.setup.pickFromList')}
          </button>
        {/if}
      </div>
    {/if}
  </label>

  {#if !compact}
    <details class="mt-3 rounded-md border border-current/20 px-3 py-2">
      <summary class="cursor-pointer text-sm">{$t('ai.setup.advanced')}</summary>
      {#if !isCustom}
        <label class="mt-2 block">
          <span class="settings-field-label">{$t('ai.setup.baseUrlPreset')}</span>
          <input type="text" class={inputClasses} bind:value={$aiBaseUrl$} spellcheck="false" title={$t('ai.baseUrlTooltip')} />
        </label>
      {/if}
      <div class="mt-2 grid gap-3 sm:grid-cols-2">
        <label class="block">
          <span class="settings-field-label">{$t('settings.ai.maxTokens')}</span>
          <input type="number" class={inputClasses} min="256" max="32000" step="256" bind:value={$aiMaxTokens$} />
        </label>
        <label class="block">
          <span class="settings-field-label">{$t('settings.ai.timeoutSec')}</span>
          <input type="number" class={inputClasses} min="30" max="900" step="10" bind:value={$aiTimeoutSec$} />
        </label>
      </div>
    </details>
  {/if}

  {#if $plaintextSecrets$.includes('aiApiKey')}
    <p class="mt-3 text-xs leading-relaxed" style="color:var(--danger-color);" role="alert">{$t('ai.keyPlaintext')}</p>
  {:else if !compact}
    <p class="mt-3 text-xs leading-relaxed text-muted">{$t('ai.privacyNote')}</p>
  {/if}
{/if}

{#if compact}
  <p class="mt-3 text-xs text-muted">
    <a href="{pagePath}/settings?tab=AI" class="underline">{$t('ai.setup.fullSettings')}</a>
  </p>
{/if}
