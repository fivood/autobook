<script lang="ts">
  import { createEventDispatcher, onMount } from 'svelte';
  import Fa from 'svelte-fa';
  import { faTimes } from '@fortawesome/free-solid-svg-icons';
  import { formatDuration } from './format';
  import { locale$, t } from './i18n';
  import {
    RANGES,
    dateKey,
    heatWeeks,
    mergeDays,
    parseDateKey,
    streaks,
    summarize,
    type Bar,
    type HeatDay,
    type Range
  } from './reading-summary';
  import { getDeviceId, getLocalStats, isSyncReady, remote$, syncNow } from './stats';

  const dispatch = createEventDispatcher<{ close: void; sync: void }>();

  const BOOKS_SHOWN = 10;
  const DAYS_SHOWN = 14;
  const today = dateKey(new Date());

  let range: Range = 'week';
  let pickedBar: Bar | undefined;
  let pickedDay: HeatDay | undefined;
  let allBooks = false;
  let allDays = false;
  let syncError = '';
  let calendar: HTMLDivElement | undefined;

  $: rows = mergeDays(getLocalStats(), $remote$, getDeviceId());
  $: summary = summarize(rows, range, today);
  $: streak = streaks(rows, today);
  $: weeks = heatWeeks(rows, today);
  $: peak = summary.bars.reduce((max, bar) => (bar.seconds > max.seconds ? bar : max));
  // Whether sync is set up lives in storage, which Svelte can't watch; $remote$
  // is filled and emptied along with it.
  $: syncReady = !!$remote$ || isSyncReady();

  $: compact = new Intl.NumberFormat($locale$, { notation: 'compact', maximumFractionDigits: 1 });
  $: dayFormat = new Intl.DateTimeFormat($locale$, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    weekday: 'short'
  });
  $: monthFormat = new Intl.DateTimeFormat($locale$, { year: 'numeric', month: 'short' });
  $: monthShort = new Intl.DateTimeFormat($locale$, { month: 'short' });
  $: weekdayFormat = new Intl.DateTimeFormat($locale$, { weekday: 'narrow' });
  // Reassigned so a language switch redraws what it wrote.
  $: duration = $locale$ && formatDuration;

  $: barName = (bar: Bar) =>
    bar.unit === 'year'
      ? bar.date.slice(0, 4)
      : (bar.unit === 'month' ? monthFormat : dayFormat).format(parseDateKey(bar.date));

  $: barTick = (bar: Bar) => {
    const date = parseDateKey(bar.date);
    if (bar.unit === 'year') return bar.date.slice(0, 4);
    if (bar.unit === 'month') {
      const month = date.getMonth() + 1;
      if (summary.bars.length <= 12) return String(month);
      return month === 1 ? bar.date.slice(0, 4) : month % 3 === 1 ? String(month) : '';
    }
    if (range === 'week') return weekdayFormat.format(date);
    return date.getDate() === 1 || date.getDate() % 5 === 0 ? String(date.getDate()) : '';
  };

  $: modes = [
    { id: 'tts', seconds: summary.ttsSeconds },
    { id: 'typewriter', seconds: summary.twSeconds },
    { id: 'manual', seconds: summary.manualSeconds }
  ].filter((mode) => mode.seconds > 0);

  function pickRange(next: Range) {
    range = next;
    pickedBar = undefined;
    allBooks = false;
    allDays = false;
  }

  function monthLabel(week: HeatDay[], previous: HeatDay[] | undefined): string {
    const month = week[0].date.slice(0, 7);
    if (!previous || previous[0].date.slice(0, 7) === month) return '';
    return monthShort.format(parseDateKey(week[0].date));
  }

  function onCalendarClick(ev: MouseEvent) {
    const date = (ev.target as HTMLElement).dataset.date;
    if (date) pickedDay = weeks.flat().find((day) => day.date === date);
  }

  onMount(async () => {
    if (calendar) calendar.scrollLeft = calendar.scrollWidth;
    try {
      await syncNow();
    } catch (err: any) {
      syncError = err?.message || String(err);
    }
  });
</script>

<div class="page" role="dialog" aria-modal="true" aria-label={$t('stats.title')}>
  <div class="content">
    <header>
      <h2>{$t('stats.title')}</h2>
      <button class="close" on:click={() => dispatch('close')} aria-label={$t('stats.close')}>
        <Fa icon={faTimes} />
      </button>
    </header>

    {#if syncError}
      <p class="note">{$t('stats.syncFail', { err: syncError })}</p>
    {:else if !syncReady}
      <p class="note">
        {$t('stats.localOnly')}
        <button class="inline" on:click={() => dispatch('sync')}>{$t('stats.setupSync')}</button>
      </p>
    {/if}

    {#if !rows.length}
      <p class="empty">{$t('stats.empty')}</p>
    {:else}
      <div class="ranges">
        {#each RANGES as id (id)}
          <button class:active={range === id} aria-pressed={range === id} on:click={() => pickRange(id)}>
            {$t(`stats.range.${id}`)}
          </button>
        {/each}
      </div>

      <div class="hero">
        <span class="label">{$t('stats.time')}</span>
        <span class="figure">{duration(summary.seconds)}</span>
      </div>
      <div class="tiles">
        <div>
          <span class="label">{$t('stats.chars')}</span>
          <span class="value">{compact.format(summary.chars)}</span>
        </div>
        <div>
          <span class="label">{$t('stats.days')}</span>
          <span class="value">{summary.days.length}</span>
        </div>
        <div>
          <span class="label">{$t('stats.streak')}</span>
          <span class="value">{streak.current}</span>
          <span class="label">{$t('stats.streakLongest', { n: streak.longest })}</span>
        </div>
      </div>

      {#if summary.seconds}
        <section>
          <h3>{$t(`stats.trend.${summary.bars[0].unit}`)}</h3>
          <p class="caption" aria-live="polite">
            {#if pickedBar}
              {barName(pickedBar)} · {duration(pickedBar.seconds)}
            {:else}
              {$t('stats.peak', { label: barName(peak), duration: duration(peak.seconds) })}
            {/if}
          </p>
          <div class="bars">
            {#each summary.bars as bar (bar.date)}
              <button
                class="bar"
                class:picked={pickedBar === bar}
                aria-label={`${barName(bar)} · ${duration(bar.seconds)}`}
                title={`${barName(bar)} · ${duration(bar.seconds)}`}
                on:click={() => (pickedBar = pickedBar === bar ? undefined : bar)}
              >
                <span class="plot">
                  {#if bar.seconds}
                    <span class="fill" style={`height:${(bar.seconds / peak.seconds) * 100}%`} />
                  {/if}
                </span>
                <span class="tick">{barTick(bar)}</span>
              </button>
            {/each}
          </div>
        </section>
      {/if}

      <section>
        <h3>{$t('stats.calendar')}</h3>
        <p class="caption" aria-live="polite">
          {#if pickedDay}
            {dayFormat.format(parseDateKey(pickedDay.date))} · {duration(pickedDay.seconds)}
          {:else}
            {$t('stats.calendarHint')}
          {/if}
        </p>
        <!-- The same numbers are in the daily list below, which is what a
             keyboard or screen reader uses; 371 tab stops would help nobody. -->
        <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
        <div class="calendar" bind:this={calendar} on:click={onCalendarClick}>
          {#each weeks as week, i (week[0].date)}
            <div class="week">
              <span class="month">{monthLabel(week, weeks[i - 1])}</span>
              {#each week as day (day.date)}
                <span
                  class="cell level-{day.level}"
                  class:picked={pickedDay?.date === day.date}
                  data-date={day.date}
                  title={`${dayFormat.format(parseDateKey(day.date))} · ${duration(day.seconds)}`}
                />
              {/each}
            </div>
          {/each}
        </div>
        <p class="scale" aria-hidden="true">
          {$t('stats.less')}
          {#each [0, 1, 2, 3, 4, 5] as level (level)}<span class="cell level-{level}" />{/each}
          {$t('stats.more')}
        </p>
      </section>

      {#if summary.ttsSeconds || summary.twSeconds}
        <section>
          <h3>{$t('stats.modes')}</h3>
          <div class="split" aria-hidden="true">
            {#each modes as mode (mode.id)}
              <span class="mode-{mode.id}" style={`flex-grow:${mode.seconds}`} />
            {/each}
          </div>
          <ul class="legend">
            {#each modes as mode (mode.id)}
              <li>
                <span class="swatch mode-{mode.id}" />
                {$t(`stats.mode.${mode.id}`)}
                <span class="dim">
                  {duration(mode.seconds)} · {Math.round((mode.seconds / summary.seconds) * 100)}%
                </span>
              </li>
            {/each}
          </ul>
          <p class="caption">{$t('stats.modesNote')}</p>
        </section>
      {/if}

      {#if summary.books.length}
        <section>
          <h3>{$t('stats.books')}</h3>
          <ol class="books">
            {#each allBooks ? summary.books : summary.books.slice(0, BOOKS_SHOWN) as book (book.book)}
              <li>
                <div class="line">
                  <span class="name">{book.book}</span>
                  <span>{duration(book.seconds)}</span>
                </div>
                <div class="track" aria-hidden="true">
                  <span style={`width:${(book.seconds / (summary.books[0].seconds || 1)) * 100}%`} />
                </div>
                {#if book.chars}
                  <span class="dim">{$t('stats.charCount', { n: compact.format(book.chars) })}</span>
                {/if}
              </li>
            {/each}
          </ol>
          {#if !allBooks && summary.books.length > BOOKS_SHOWN}
            <button class="more" on:click={() => (allBooks = true)}>
              {$t('stats.showAll', { n: summary.books.length })}
            </button>
          {/if}
        </section>

        <section>
          <h3>{$t('stats.daily')}</h3>
          {#each allDays ? summary.days : summary.days.slice(0, DAYS_SHOWN) as day (day.date)}
            <details>
              <summary>
                <span>{dayFormat.format(parseDateKey(day.date))}</span>
                <span>{duration(day.seconds)}</span>
              </summary>
              <ul>
                {#each day.books as book (book.book)}
                  <li class="line">
                    <span class="name">{book.book}</span>
                    <span class="dim">
                      {duration(book.seconds)}
                      {#if book.chars}· {$t('stats.charCount', { n: compact.format(book.chars) })}{/if}
                    </span>
                  </li>
                {/each}
              </ul>
            </details>
          {/each}
          {#if !allDays && summary.days.length > DAYS_SHOWN}
            <button class="more" on:click={() => (allDays = true)}>
              {$t('stats.showAll', { n: summary.days.length })}
            </button>
          {/if}
        </section>
      {:else}
        <p class="empty">{$t('stats.emptyRange')}</p>
      {/if}
    {/if}
  </div>
</div>

<style>
  .page {
    /* Playback colours checked for colour-blind separation and 3:1 contrast on
       --bg in both schemes; don't nudge one without re-checking the trio. */
    --mode-tts: #008a7c;
    --mode-typewriter: #c2702a;
    --mode-manual: #6f62b8;
    --heat: #2f4a48;
    --hairline: color-mix(in srgb, var(--fg) 14%, transparent);
    position: fixed;
    inset: 0;
    z-index: 70;
    overflow-y: auto;
    overscroll-behavior: contain;
    background: var(--bg);
    color: var(--fg);
  }
  @media (prefers-color-scheme: dark) {
    .page {
      --mode-tts: #00a392;
      --mode-typewriter: #c8803a;
      --mode-manual: #8d7ed6;
      --heat: #b5d3cf;
    }
  }
  .content {
    max-width: 42rem;
    margin: 0 auto;
    padding: 0 max(1rem, env(safe-area-inset-right)) calc(env(safe-area-inset-bottom) + 2rem)
      max(1rem, env(safe-area-inset-left));
  }
  header {
    position: sticky;
    top: 0;
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    /* Here, not on .content: stuck to the top, it would slide under the clock. */
    padding: calc(env(safe-area-inset-top) + 0.5rem) 0 0.5rem;
    background: var(--bg);
  }
  h2 {
    margin: 0;
    font-size: 1.15rem;
  }
  h3 {
    margin: 0;
    font-size: 0.95rem;
  }
  section {
    margin-top: 1.8rem;
  }
  ul,
  ol {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .close {
    min-width: 44px;
    min-height: 44px;
    margin-right: -0.8rem;
    opacity: 0.7;
  }
  .note,
  .caption {
    margin: 0.2rem 0 0.6rem;
    font-size: 0.82rem;
    line-height: 1.5;
    opacity: 0.75;
  }
  .inline {
    min-height: 44px;
    padding: 0 0.3rem;
    text-decoration: underline;
  }
  .empty {
    margin: 3rem 0;
    text-align: center;
    opacity: 0.75;
  }
  .ranges {
    display: flex;
    gap: 0.4rem;
  }
  .ranges button {
    flex: 1;
    min-height: 44px;
    border: 1px solid var(--hairline);
    border-radius: 0.5rem;
    font-size: 0.9rem;
  }
  .ranges button.active {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-text);
  }
  .label,
  .dim {
    font-size: 0.8rem;
    opacity: 0.75;
  }
  .hero {
    display: flex;
    flex-direction: column;
    margin-top: 1.2rem;
  }
  .figure {
    font-size: 2.4rem;
    font-weight: 600;
    line-height: 1.25;
  }
  .tiles {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 0.6rem;
    margin-top: 0.8rem;
  }
  .tiles > div {
    display: flex;
    flex-direction: column;
  }
  .value {
    font-size: 1.35rem;
    font-weight: 600;
  }

  .bars {
    display: flex;
    /* One baseline for all: borders on the bars' fractional widths leave gaps. */
    background: linear-gradient(var(--hairline), var(--hairline)) 0 8rem / 100% 1px no-repeat;
  }
  .bar {
    flex: 1 1 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 0;
  }
  .plot {
    width: 100%;
    height: 8rem;
    display: flex;
    align-items: flex-end;
    justify-content: center;
    padding: 0 1px;
  }
  .fill {
    width: 100%;
    max-width: 24px;
    min-height: 2px;
    border-radius: 4px 4px 0 0;
    background: var(--accent);
  }
  .bar.picked .fill {
    background: var(--fg);
  }
  .tick {
    height: 1.2rem;
    margin-top: 0.2rem;
    font-size: 0.68rem;
    white-space: nowrap;
    opacity: 0.75;
  }

  .calendar {
    display: flex;
    gap: 2px;
    overflow-x: auto;
    padding-bottom: 0.4rem;
  }
  .week {
    flex: none;
    width: 11px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .month {
    height: 1rem;
    font-size: 0.65rem;
    white-space: nowrap;
    opacity: 0.75;
  }
  .cell {
    flex: none;
    width: 11px;
    height: 11px;
    border-radius: 2px;
    background: color-mix(in srgb, var(--heat) var(--mix), var(--bg));
  }
  .level-0 {
    --mix: 9%;
  }
  .level-1 {
    --mix: 32%;
  }
  .level-2 {
    --mix: 48%;
  }
  .level-3 {
    --mix: 64%;
  }
  .level-4 {
    --mix: 82%;
  }
  .level-5 {
    --mix: 100%;
  }
  .cell.picked {
    outline: 2px solid var(--fg);
    outline-offset: 0;
  }
  .scale {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 2px;
    margin: 0;
    font-size: 0.72rem;
  }

  .split {
    display: flex;
    gap: 2px;
    height: 10px;
    margin: 0.6rem 0;
    border-radius: 5px;
    overflow: hidden;
  }
  .split span {
    flex-basis: 0;
    min-width: 2px;
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 0.3rem 1.2rem;
    font-size: 0.88rem;
  }
  .swatch {
    display: inline-block;
    width: 10px;
    height: 10px;
    margin-right: 0.3rem;
    border-radius: 2px;
  }
  .mode-tts {
    background: var(--mode-tts);
  }
  .mode-typewriter {
    background: var(--mode-typewriter);
  }
  .mode-manual {
    background: var(--mode-manual);
  }

  .books li {
    padding: 0.55rem 0;
  }
  .line {
    display: flex;
    justify-content: space-between;
    gap: 1rem;
    font-size: 0.9rem;
  }
  .line > :last-child {
    flex: none;
  }
  .name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .track {
    height: 6px;
    margin: 0.3rem 0 0.15rem;
  }
  .track span {
    display: block;
    height: 100%;
    min-width: 2px;
    border-radius: 0 3px 3px 0;
    background: var(--accent);
  }
  details {
    border-bottom: 1px solid var(--hairline);
  }
  summary {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 44px;
    font-size: 0.9rem;
    cursor: pointer;
  }
  details ul {
    padding: 0 0 0.6rem 0.8rem;
  }
  details li {
    padding: 0.2rem 0;
  }
  .more {
    width: 100%;
    min-height: 44px;
    font-size: 0.88rem;
    text-decoration: underline;
  }
</style>
