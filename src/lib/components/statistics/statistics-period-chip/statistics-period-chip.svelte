<script lang="ts">
  import {
    StatisticsRangeTemplate,
    statisticsRangeTemplateLabelKey as LABEL_KEY,
    statisticsRangeTemplates
  } from '$lib/components/statistics/statistics-types';
  import {
    lastStatisticsEndDate$,
    lastStatisticsRangeTemplate$,
    lastStatisticsStartDate$
  } from '$lib/data/store';
  import { t } from '$lib/i18n';

  /** Past years there are records for, newest first. */
  export let years: number[] = [];

  const HINT_KEY: Record<StatisticsRangeTemplate, string> = {
    [StatisticsRangeTemplate.TODAY]: 'stats.period.hint.today',
    [StatisticsRangeTemplate.WEEK]: 'stats.period.hint.week',
    [StatisticsRangeTemplate.MONTH]: 'stats.period.hint.month',
    [StatisticsRangeTemplate.YEAR]: 'stats.period.hint.year',
    [StatisticsRangeTemplate.ALL]: 'stats.period.hint.all',
    [StatisticsRangeTemplate.CUSTOM]: 'stats.period.hint.custom'
  };

  function pick(t: StatisticsRangeTemplate) {
    $lastStatisticsRangeTemplate$ = t;
  }

  function setRange(start: string, end: string) {
    // A cleared date field; keep what was there.
    if (!start || !end) return;
    $lastStatisticsRangeTemplate$ = StatisticsRangeTemplate.CUSTOM;
    [$lastStatisticsStartDate$, $lastStatisticsEndDate$] = [start, end].sort();
  }

  $: custom = $lastStatisticsRangeTemplate$ === StatisticsRangeTemplate.CUSTOM;
  $: activeYear = custom
    ? years.find(
        (year) =>
          $lastStatisticsStartDate$ === `${year}-01-01` &&
          $lastStatisticsEndDate$ === `${year}-12-31`
      )
    : undefined;
</script>

<div class="flex flex-wrap gap-1.5 py-2 items-center">
  <span class="text-xs text-muted mr-1">{$t('stats.period.label')}</span>
  {#each statisticsRangeTemplates as tpl (tpl)}
    {@const active = $lastStatisticsRangeTemplate$ === tpl && !activeYear}
    <button
      type="button"
      class="chip"
      class:active
      title={$t(HINT_KEY[tpl])}
      on:click={() => pick(tpl)}
    >
      {$t(LABEL_KEY[tpl])}
    </button>
    {#if tpl === StatisticsRangeTemplate.YEAR}
      {#each years as year (year)}
        <button
          type="button"
          class="chip"
          class:active={activeYear === year}
          on:click={() => setRange(`${year}-01-01`, `${year}-12-31`)}>{year}</button
        >
      {/each}
    {/if}
  {/each}
  {#if custom}
    <input
      type="date"
      class="settings-input"
      aria-label={$t('stats.settings.from')}
      value={$lastStatisticsStartDate$}
      on:change={(event) => setRange(event.currentTarget.value, $lastStatisticsEndDate$)}
    />
    –
    <input
      type="date"
      class="settings-input"
      aria-label={$t('stats.settings.to')}
      value={$lastStatisticsEndDate$}
      on:change={(event) => setRange($lastStatisticsStartDate$, event.currentTarget.value)}
    />
  {/if}
</div>

<style>
  .chip {
    min-height: var(--ctl-h);
    padding: 0 0.875rem;
    border-radius: 999px;
    border: 1px solid color-mix(in srgb, currentColor 25%, transparent);
    font-size: var(--fs-body);
    background: transparent;
    color: inherit;
    cursor: pointer;
    transition: background 0.15s, border-color 0.15s;
  }
  .chip:hover {
    background: color-mix(in srgb, var(--accent-color, #5f7e7b) 12%, transparent);
  }
  .chip.active {
    /* 20% put the body text at 4.4:1 on its own wash. */
    background: color-mix(in srgb, var(--accent-color, #5f7e7b) 12%, transparent);
    border-color: var(--accent-color, #5f7e7b);
    /* Not the accent: no theme sets --accent-color, and it on its own 20%
       wash read 3.7:1. Weight and border carry the selection. */
    font-weight: 600;
  }
</style>
