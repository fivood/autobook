<script lang="ts">
  /**
   * Every feature that calls a model, and what it would use right now.
   *
   * No per-feature model picker: each task already states what it needs
   * (endpoint.ts — small and bulk work prefer local, the spoiler-safe
   * assistant prefers cloud) and that has held up. What was missing was being
   * able to see the result without opening each feature to find out.
   */
  import {
    aiApiKey$,
    aiBaseUrl$,
    aiGlossEnabled$,
    aiLocalModel$,
    aiModel$,
    aiOcrCorrectEnabled$,
    aiProvider$
  } from '$lib/data/store';
  import { resolveEndpoint, type AiTier } from '$lib/data/ai/endpoint';
  import { localProbe$ } from '$lib/data/ai/local-model';
  import { t } from '$lib/i18n';

  /**
   * resolveEndpoint reads its stores through getValue(), which Svelte cannot
   * track; the trailing arguments only declare those dependencies (same trick
   * as settings-ai's pickLocal).
   */
  function using(tier: AiTier, minBillions: number, tr: typeof $t, ..._deps: unknown[]): string {
    const ep = resolveEndpoint(tier, minBillions);
    if (!ep) return tr('settings.ai.notAvailable');
    return ep.isLocal ? tr('ai.endpointLocal', { model: ep.label }) : ep.label;
  }

  $: deps = [$aiApiKey$, $aiBaseUrl$, $aiModel$, $aiProvider$, $aiLocalModel$, $localProbe$];
  // Tiers and sizes are the ones each feature passes to resolveEndpoint.
  // labelKey / titleKey so the i18n test sees these keys.
  $: rows = [
    { labelKey: 'settings.ai.feature.assistant', titleKey: 'settings.ai.feature.assistantHint', model: using('prefer-cloud', 7, $t, deps) },
    { labelKey: 'settings.ai.feature.gloss', titleKey: 'settings.ai.feature.glossHint', model: using('prefer-local', 1.5, $t, deps), toggle: 'gloss' },
    { labelKey: 'settings.ai.feature.ocrCorrect', titleKey: 'settings.ai.feature.ocrCorrectHint', model: using('prefer-local', 3, $t, deps), toggle: 'ocr' },
    { labelKey: 'settings.ai.feature.autotag', titleKey: 'settings.ai.feature.autotagHint', model: using('prefer-local', 7, $t, deps) },
    { labelKey: 'settings.ai.feature.translate', titleKey: 'settings.ai.feature.translateHint', model: $t('settings.ai.feature.translateModel') }
  ];
</script>

<div class="settings-fields">
  <ul class="divide-y divide-current/10 border-y border-current/10">
    {#each rows as row (row.labelKey)}
      <li class="flex items-start gap-3 py-2">
        <!-- Fixed cell, so names line up whether or not a row has a switch. -->
        <span class="mt-1 flex w-6 shrink-0 justify-center">
          {#if row.toggle === 'gloss'}
            <input type="checkbox" bind:checked={$aiGlossEnabled$} aria-label={$t(row.labelKey)} />
          {:else if row.toggle === 'ocr'}
            <input type="checkbox" bind:checked={$aiOcrCorrectEnabled$} aria-label={$t(row.labelKey)} />
          {/if}
        </span>
        <span class="min-w-0 flex-1">
          <span class="font-semibold">{$t(row.labelKey)}</span>
          <span class="block text-xs text-muted">{$t(row.titleKey)}</span>
        </span>
        <span class="shrink-0 pt-0.5 text-right text-xs text-muted">{row.model}</span>
      </li>
    {/each}
  </ul>
</div>
