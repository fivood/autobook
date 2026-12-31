<script lang="ts">
  import { onMount } from 'svelte';
  import { faImage } from '@fortawesome/free-regular-svg-icons';
  import Fa from 'svelte-fa';
  import type { BookMeta } from '$lib/components/statistics/books-summary';
  import StatisticsShareDialog from '$lib/components/statistics/statistics-summary/share-dialog.svelte';
  import {
    buildSummary,
    SUMMARY_BLOCKS
  } from '$lib/components/statistics/statistics-summary/summary-card';
  import type {
    BooksDbBookMetadata,
    BooksDbHighlight,
    BooksDbManualBook,
    BooksDbSession,
    BooksDbStatistic
  } from '$lib/data/database/books-db/versions/books-db';
  import { dialogManager } from '$lib/data/dialog-manager';
  import { logger } from '$lib/data/logger';
  import { database, lastStartDayOfWeek$, summaryBlocksHidden$ } from '$lib/data/store';
  import { aggregateHighlightStats } from '$lib/functions/highlight-stats';
  import { shortNumber, type HeatSection } from '$lib/functions/share-card';
  import { locale$, t } from '$lib/i18n';

  export let statistics: BooksDbStatistic[];
  export let sessions: BooksDbSession[];
  export let manualBooks: BooksDbManualBook[];
  export let bookMetadata: BooksDbBookMetadata[];
  export let dataMetas: BookMeta[];
  export let startDate: string;
  export let endDate: string;
  export let startDayHours: number;
  export let titleFilter: Map<string, boolean>;
  export let statisticsDateRangeLabel: string;

  const LIMITS = [3, 10, Infinity];
  const SHADES = [12, 25, 40, 55, 75, 95];
  const SPLIT_SHADES = [70, 40, 15];

  let grid: 'hour' | 'date' = 'hour';
  const limits: Record<string, number> = { books: 3, authors: 3 };
  let withProgress = true;
  let highlights: BooksDbHighlight[] = [];

  onMount(async () => {
    try {
      highlights = await database.getAllHighlights();
    } catch (error: any) {
      // Costs one block, not the page.
      logger.error(`failed to load highlights: ${error.message}`);
    }
  });

  $: included = ({ title }: { title: string }) =>
    !titleFilter.size || titleFilter.get(title) === true;
  $: summary = buildSummary({
    startDate,
    endDate,
    startDayHours,
    firstDayOfWeek: Number($lastStartDayOfWeek$),
    statistics: statistics.filter(included),
    sessions: sessions.filter(included),
    highlights: aggregateHighlightStats(highlights, {
      startDate,
      endDate,
      startDayHoursForTracker: startDayHours,
      titleFilter
    }),
    dataMetas,
    bookMetadata,
    manualBooks,
    hidden: $summaryBlocksHidden$,
    grid,
    bookLimit: limits.books,
    authorLimit: limits.authors,
    withProgress,
    locale: $locale$
  });

  function toggle(id: string) {
    const next = new Set($summaryBlocksHidden$);
    if (!next.delete(id)) next.add(id);
    summaryBlocksHidden$.next(next);
  }

  function share() {
    if (!summary) return;
    dialogManager.dialogs$.next([
      {
        component: StatisticsShareDialog,
        props: { card: summary.card, fileName: `autobook-${summary.from}-${summary.to}` }
      }
    ]);
  }

  /** From the text's colour: a dark theme's accent can be near black. */
  const shade = (percent: number) => `color-mix(in srgb, currentColor ${percent}%, transparent)`;
  const cellShade = (value: number | null, steps: number[]) =>
    value === null
      ? 'transparent'
      : shade(value ? SHADES[steps.filter((step) => value >= step).length] : 5);
  const isPeak = (section: HeatSection, row: number, column: number) =>
    section.peak?.row === row && section.peak.column === column;
</script>

<div class="my-4 flex flex-wrap items-center justify-between gap-2">
  <span class="text-muted">
    {$t('stats.summary.header', { range: statisticsDateRangeLabel })}
  </span>
  <button
    type="button"
    class="settings-btn"
    disabled={!summary?.card.sections.length}
    on:click={share}
  >
    <Fa icon={faImage} />
    {$t('stats.year.share.action')}
  </button>
</div>

{#if summary}
  <div class="my-4 flex flex-wrap items-center gap-2">
    {#each SUMMARY_BLOCKS as id (id)}
      <button
        type="button"
        class="settings-btn"
        class:bg-soft-active={!$summaryBlocksHidden$.has(id)}
        class:opacity-60={$summaryBlocksHidden$.has(id)}
        title={$t('stats.block.toggle')}
        aria-pressed={!$summaryBlocksHidden$.has(id)}
        on:click={() => toggle(id)}>{$t(`stats.block.${id}`)}</button
      >
    {/each}
    {#if $summaryBlocksHidden$.size}
      <button
        type="button"
        class="btn-text"
        on:click={() => summaryBlocksHidden$.next(new Set())}>{$t('stats.year.showAll')}</button
      >
    {/if}
  </div>

  {#each summary.card.sections as section (section.id)}
    <section class="my-3 rounded border border-current/30 p-3">
      {#if section.title}
        <div class="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          <h3 class="grow text-sm font-semibold">{section.title}</h3>
          {#if section.kind === 'list'}
            <span class="text-xs text-muted">{section.note}</span>
            {#if section.id === 'books'}
              <label class="flex items-center gap-1 text-xs">
                <input type="checkbox" bind:checked={withProgress} />
                {$t('stats.year.share.showProgress')}
              </label>
            {/if}
            <div class="flex gap-1">
              {#each LIMITS as limit (limit)}
                <button
                  type="button"
                  class="settings-btn"
                  class:bg-soft-active={limits[section.id] === limit}
                  aria-pressed={limits[section.id] === limit}
                  on:click={() => (limits[section.id] = limit)}
                  >{limit === Infinity ? $t('stats.year.share.all') : limit}</button
                >
              {/each}
            </div>
          {:else if section.kind === 'heat'}
            <div class="flex gap-1">
              <button
                type="button"
                class="settings-btn"
                class:bg-soft-active={grid === 'hour' && !summary.noHours}
                aria-pressed={grid === 'hour' && !summary.noHours}
                disabled={summary.noHours}
                title={summary.noHours ? $t('stats.year.share.noHours') : undefined}
                on:click={() => (grid = 'hour')}>{$t('stats.year.share.gridHour')}</button
              >
              <button
                type="button"
                class="settings-btn"
                class:bg-soft-active={grid === 'date' || summary.noHours}
                aria-pressed={grid === 'date' || summary.noHours}
                on:click={() => (grid = 'date')}>{$t('stats.year.share.gridDate')}</button
              >
            </div>
          {/if}
        </div>
      {/if}

      {#if section.kind === 'stats'}
        <div class="stats grid gap-3">
          {#each section.stats as { label, value } (label)}
            <div>
              <div class="text-xs text-muted">{label}</div>
              <div class="text-heading font-semibold tabular-nums">{value}</div>
            </div>
          {/each}
        </div>
      {:else if section.kind === 'trend'}
        {@const { columns } = section}
        <div class="grid gap-6 md:grid-cols-3">
          {#each section.panels as { name, values } (name)}
            {@const max = Math.max(...values) || 1}
            <div
              role="img"
              aria-label="{name}: {values
                .map((value, i) => `${columns[i].label} ${shortNumber(value)}`)
                .join(', ')}"
            >
              <div class="flex justify-between text-xs">
                <span>{name}</span>
                <span class="tabular-nums text-muted">max {shortNumber(max)}</span>
              </div>
              <div class="mt-2 flex h-20 items-end gap-px border-b border-current/30">
                {#each values as value, i (i)}
                  <div
                    class="flex-1"
                    style="height:{(value / max) * 100}%;background:{shade(60)}"
                    title="{columns[i].label} · {shortNumber(value)}"
                  ></div>
                {/each}
              </div>
              <div class="mt-1 flex justify-between text-caption text-muted">
                <span>{columns[0].label}</span>
                {#if columns.length > 1}<span>{columns[columns.length - 1].label}</span>{/if}
              </div>
            </div>
          {/each}
        </div>
      {:else if section.kind === 'heat'}
        {@const width = section.rows[0].cells.length}
        <div class="overflow-x-auto overflow-y-hidden">
          <div
            class="heat grid text-caption"
            style="grid-template-columns: 3rem repeat({width}, minmax(0.4rem, 1fr)) 3.5rem"
          >
            <div></div>
            {#each { length: width } as _, column (column)}
              <div class="tick text-muted">
                {section.ticks.find((tick) => tick.column === column)?.label ?? ''}
              </div>
            {/each}
            <div class="text-right text-muted">{section.totalLabel}</div>
            {#each section.rows as row, i (i)}
              <div class="pr-1 text-right text-muted">{row.label}</div>
              {#each row.cells as value, column (column)}
                <div
                  class:peak={isPeak(section, i, column)}
                  style="background:{cellShade(value, section.steps)}"
                  title={value ? `${Math.round(value / 60)} min` : undefined}
                ></div>
              {/each}
              <div class="text-right tabular-nums">{row.totalText}</div>
            {/each}
          </div>
        </div>
        <div class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          {#each section.legend as label, level (label)}
            <span class="flex items-center gap-1">
              <span class="inline-block h-2.5 w-2.5" style="background:{shade(SHADES[level])}"
              ></span><span class="text-muted">{label}</span>
            </span>
          {/each}
        </div>
        <div class="mt-2 flex items-center gap-2 text-xs">
          <span class="peak inline-block h-2.5 w-2.5"></span>{section.note}
        </div>
        <div class="mt-1 text-xs text-muted">
          {$t('stats.year.weekday')}
          {summary.week.weekday} / {$t('stats.year.weekend')}
          {summary.week.weekend}
        </div>
        {#if summary.withoutHours}
          <div class="mt-1 text-xs text-muted">
            {$t('stats.year.share.partHours', { time: summary.withoutHours })}
          </div>
        {/if}
      {:else if section.kind === 'split'}
        <div class="flex h-3 w-full gap-px">
          {#each section.parts as { share: part }, i (i)}
            <div style="width:{part * 100}%;background:{shade(SPLIT_SHADES[i])}"></div>
          {/each}
        </div>
        <div class="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-xs">
          {#each section.parts as { label, text }, i (i)}
            <span class="flex items-center gap-1.5">
              <span class="inline-block h-2.5 w-2.5" style="background:{shade(SPLIT_SHADES[i])}"
              ></span>{label} <span class="tabular-nums text-muted">{text}</span>
            </span>
          {/each}
        </div>
        {#if section.detail}
          <div class="mt-2 text-xs text-muted">{section.detail}</div>
        {/if}
      {:else}
        {#each section.rows as row, i (i)}
          <div
            class="border-current/15 py-1.5 text-sm last:border-0"
            class:border-b={row.progress === undefined}
          >
            <div class="flex gap-3">
              <span class="min-w-0 grow truncate" title={row.name}>{row.name}</span>
              <span class="shrink-0 tabular-nums text-muted">{row.duration}</span>
              <span class="w-14 shrink-0 text-right tabular-nums">{row.aside ?? ''}</span>
            </div>
            {#if row.progress !== undefined}
              <div class="mt-1 h-0.5 bg-current/10">
                <div
                  class="h-full"
                  style="width:{row.progress * 100}%;background:{shade(80)}"
                ></div>
              </div>
            {/if}
          </div>
        {/each}
      {/if}
    </section>
  {/each}

  {#if summary.empty.length}
    <p class="my-3 text-xs text-muted">
      {$t('stats.block.empty', {
        names: summary.empty.map((id) => $t(`stats.block.${id}`)).join(' · ')
      })}
    </p>
  {/if}
{/if}

<style>
  .stats {
    grid-template-columns: repeat(auto-fit, minmax(7rem, 1fr));
  }
  .heat {
    gap: 1px;
    min-width: 24rem;
    line-height: 1rem;
  }
  /* A two-digit label is wider than its cell. */
  .tick {
    width: 0;
    white-space: nowrap;
  }
  .peak {
    outline: 2px solid #df5a3f;
    outline-offset: -1px;
  }
</style>
