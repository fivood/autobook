<script lang="ts">
  import BookTitle from '$lib/components/book-title.svelte';
  import { formatDuration } from '$lib/components/statistics/statistics-format';
  /**
   * Sessions tab (Phase C, 1.20.0): session-list explorer scoped by the
   * shared period + title filter. Reuses `computePeriodSummary` for the
   * aggregate stats block, then renders the raw sessions list underneath.
   */
  import type {
    BooksDbSession,
    BooksDbStatistic
  } from '$lib/data/database/books-db/versions/books-db';
  import {
    computePeriodSummary,
    SESSION_LENGTH_EDGES
  } from '$lib/components/statistics/session-summary';
  import { resolvePeriod } from '$lib/components/statistics/statistics-period';
  import { t } from '$lib/i18n';

  export let statistics: BooksDbStatistic[] = [];
  export let sessions: BooksDbSession[] = [];
  export let startDate: string;
  export let endDate: string;
  export let startDayHours: number;
  export let titleFilter: Map<string, boolean>;
  export let statisticsDateRangeLabel: string;

  $: bounds = resolvePeriod(startDate, endDate, startDayHours);
  $: summary = bounds
    ? computePeriodSummary({
        period: bounds,
        statistics,
        sessions,
        titleFilter
      })
    : null;

  $: inRangeSessions = (bounds
    ? sessions.filter(
        (s) =>
          s.startTs >= bounds!.startTs &&
          s.startTs < bounds!.endTs &&
          (!titleFilter.size || titleFilter.get(s.title))
      )
    : []
  ).sort((a, b) => b.startTs - a.startTs);

  const PAGE_SIZE = 100;
  let visible = PAGE_SIZE;
  $: if (inRangeSessions) {
    // Reset paging when the period / filter changes and the list shrinks
    // below the current cursor.
    if (visible > inRangeSessions.length) visible = PAGE_SIZE;
  }

  function formatDateTime(ts: number): string {
    const d = new Date(ts);
    const pad = (n: number) => `${n}`.padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  $: DOW = [
    $t('stats.dow.sun'),
    $t('stats.dow.mon'),
    $t('stats.dow.tue'),
    $t('stats.dow.wed'),
    $t('stats.dow.thu'),
    $t('stats.dow.fri'),
    $t('stats.dow.sat')
  ];
  function weekdayLabel(ts: number): string {
    return DOW[new Date(ts).getDay()];
  }
</script>

<div class="my-4 text-muted">
  {$t('stats.sessions.header', { range: statisticsDateRangeLabel })}
</div>

<!--
  Two different totals for the same period, so they are grouped and labelled
  rather than mixed: this block counts `statistic` rows (what the tracker wrote
  plus anything entered by hand), the block below counts `session` rows. Adding
  a manual record used to leave this tab showing nothing but "no session data",
  which reads as the record having been lost — the numbers were already computed,
  just never rendered here.
-->
{#if summary && (summary.totalSeconds || summary.totalChars)}
  <section class="my-4">
    <h3 class="mb-2 text-sm text-muted">{$t('stats.sessions.recordTotals')}</h3>
    <div class="grid grid-cols-3 gap-3">
      <div class="rounded border border-current/30 p-3">
        <div class="text-xs text-muted">{$t('stats.main.totalTime')}</div>
        <div class="text-heading font-semibold tabular-nums">{formatDuration(summary.totalSeconds)}</div>
      </div>
      <div class="rounded border border-current/30 p-3">
        <div class="text-xs text-muted">{$t('stats.main.totalChars')}</div>
        <div class="text-heading font-semibold tabular-nums">
          {summary.totalChars.toLocaleString()}
        </div>
      </div>
      <div class="rounded border border-current/30 p-3">
        <div class="text-xs text-muted">{$t('stats.main.readDays')}</div>
        <div class="text-heading font-semibold tabular-nums">{summary.activeDays}</div>
      </div>
    </div>
  </section>
{/if}

{#if summary?.sessionStats}
  <h3 class="mb-2 mt-6 text-sm text-muted">{$t('stats.sessions.sessionTotals')}</h3>
  <div class="grid grid-cols-2 md:grid-cols-5 gap-3 my-4">
    <div class="rounded border border-current/30 p-3">
      <div class="text-xs text-muted">{$t('stats.sessions.count')}</div>
      <div class="text-heading font-semibold tabular-nums">{summary.sessionStats.count}</div>
    </div>
    <div class="rounded border border-current/30 p-3">
      <div class="text-xs text-muted">{$t('stats.sessions.totalTime')}</div>
      <div class="text-heading font-semibold tabular-nums">
        {formatDuration(summary.sessionStats.totalSeconds)}
      </div>
    </div>
    <div class="rounded border border-current/30 p-3">
      <div class="text-xs text-muted">{$t('stats.sessions.median')}</div>
      <div class="text-heading font-semibold tabular-nums">
        {formatDuration(summary.sessionStats.medianSeconds)}
      </div>
    </div>
    <div class="rounded border border-current/30 p-3">
      <div class="text-xs text-muted">{$t('stats.sessions.p95')}</div>
      <div class="text-heading font-semibold tabular-nums">
        {formatDuration(summary.sessionStats.p95Seconds)}
      </div>
    </div>
    <div class="rounded border border-current/30 p-3">
      <div class="text-xs text-muted">{$t('stats.sessions.longest')}</div>
      <div class="text-heading font-semibold tabular-nums">
        {formatDuration(summary.sessionStats.longestSeconds)}
      </div>
    </div>
  </div>
  <h3 class="mb-2 text-sm text-muted">{$t('stats.year.sessionLengths')}</h3>
  <div class="mb-6 flex flex-wrap gap-2 text-xs">
    {#each summary.sessionStats.lengthCounts as count, i (i)}
      <div class="rounded border border-current/20 px-2 py-1">
        <span class="text-muted"
          >{i === 0
            ? $t('stats.year.bucketUnder', { max: SESSION_LENGTH_EDGES[0] })
            : i === SESSION_LENGTH_EDGES.length
              ? $t('stats.year.bucketOver', { min: SESSION_LENGTH_EDGES[i - 1] })
              : $t('stats.year.bucketRange', {
                  min: SESSION_LENGTH_EDGES[i - 1],
                  max: SESSION_LENGTH_EDGES[i]
                })}</span
        >
        <span class="tabular-nums">{count}</span>
      </div>
    {/each}
  </div>
{:else}
  <h3 class="mb-2 mt-6 text-sm text-muted">{$t('stats.sessions.sessionTotals')}</h3>
  <div class="text-muted text-sm pb-6">
    {$t('stats.sessions.emptyPeriod')}
  </div>
{/if}

{#if inRangeSessions.length}
  <section class="my-6">
    <div class="flex items-baseline justify-between mb-2">
      <h3 class="text-heading font-semibold">{$t('stats.sessions.list')}</h3>
      <span class="text-caption text-muted">
        {$t('stats.sessions.listTotal', {
          total: inRangeSessions.length,
          shown:
            inRangeSessions.length > visible
              ? $t('stats.sessions.listShownTail', { n: visible })
              : ''
        })}
      </span>
    </div>
    <div class="overflow-x-auto">
      <table class="w-full text-sm tabular-nums border-collapse">
        <thead>
          <tr class="text-left text-muted text-xs border-b border-current/25">
            <th class="py-1.5 pr-3">{$t('stats.sessions.colStart')}</th>
            <th class="py-1.5 pr-3">{$t('stats.sessions.colWeek')}</th>
            <th class="py-1.5 pr-3">{$t('stats.sessions.colDur')}</th>
            <th class="py-1.5 pr-3 text-right">{$t('stats.sessions.colChars')}</th>
            <th class="py-1.5 pl-3">{$t('stats.sessions.colTitle')}</th>
          </tr>
        </thead>
        <tbody>
          {#each inRangeSessions.slice(0, visible) as s (s.id)}
            <tr class="border-b border-current/15 hover:bg-current/5">
              <td class="py-1 pr-3 whitespace-nowrap">{formatDateTime(s.startTs)}</td>
              <td class="py-1 pr-3 text-muted">{weekdayLabel(s.startTs)}</td>
              <td class="py-1 pr-3">{formatDuration(s.durationSec)}</td>
              <td class="py-1 pr-3 text-right">{s.charsRead || ''}</td>
              <td class="py-1 pl-3 max-w-[24rem]"><BookTitle title={s.title} /></td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    {#if inRangeSessions.length > visible}
      <div class="flex justify-center mt-3">
        <button
          class="settings-btn"
          on:click={() => (visible = Math.min(inRangeSessions.length, visible + PAGE_SIZE))}
        >
          {$t('stats.sessions.more', {
            n: Math.min(PAGE_SIZE, inRangeSessions.length - visible)
          })}
        </button>
      </div>
    {/if}
  </section>
{/if}
