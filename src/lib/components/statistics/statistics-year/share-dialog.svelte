<script lang="ts">
  import { createEventDispatcher } from 'svelte';
  import DialogTemplate from '$lib/components/dialog-template.svelte';
  import Ripple from '$lib/components/ripple.svelte';
  import { computePeriodSummary } from '$lib/components/statistics/session-summary';
  import { resolvePeriod } from '$lib/components/statistics/statistics-period';
  import {
    bucketMode,
    bucketRange,
    dateRows,
    deepest,
    hourRows
  } from '$lib/components/statistics/statistics-year/share-range';
  import type { BookMeta } from '$lib/components/statistics/books-summary';
  import { buttonClasses, primaryButtonClasses } from '$lib/css-classes';
  import { bookLabelNow, shownTitleNow } from '$lib/data/book-identity';
  import type {
    BooksDbManualBook,
    BooksDbSession,
    BooksDbStatistic
  } from '$lib/data/database/books-db/versions/books-db';
  import { lastStartDayOfWeek$, startDayHoursForTracker$ } from '$lib/data/store';
  import { drawShareCard, shortNumber, type ShareCard } from '$lib/functions/share-card';
  import { getDateKey } from '$lib/functions/statistic-util';
  import { locale$, t } from '$lib/i18n';

  export let year: number;
  export let statistics: BooksDbStatistic[];
  export let sessions: BooksDbSession[];
  export let dataMetas: BookMeta[];
  export let manualBooks: BooksDbManualBook[];

  const dispatch = createEventDispatcher<{ close: void }>();

  const HOUR = 3600;
  /** Axes are in English in every language: Jan and Mon are the shortest. */
  const AXIS = 'en';

  // Lower bounds of the second to the sixth shade. The hour grid has a finer
  // set too: averaged over every week, light reading never leaves the palest.
  const HOUR_STEPS = { steps: [2, 5, 10, 15, 20], legend: '<2|<5|<10|<15|<20|20+ min' };
  const FINE_HOUR_STEPS = { steps: [1, 2, 4, 6, 8], legend: '<1|<2|<4|<6|<8|8+ min' };
  const DAY_STEPS = { steps: [15, 30, 60, 90, 120], legend: '<15m|<30m|<1h|<1.5h|<2h|2h+' };
  const MONTH_STEPS = {
    steps: [120, 300, 600, 1200, 2400],
    legend: '<2h|<5h|<10h|<20h|<40h|40h+'
  };
  const shades = ({ steps, legend }: typeof HOUR_STEPS) => ({
    steps: steps.map((minutes) => minutes * 60),
    legend: legend.split('|')
  });
  const todayKey = getDateKey($startDayHoursForTracker$);
  const firstKey = statistics.reduce(
    (first, { dateKey }) => (dateKey < first ? dateKey : first),
    todayKey
  );
  const earliest = `${firstKey.slice(0, 4)}-01-01`;
  const untilToday = (key: string) => (key < todayKey ? key : todayKey);
  /** Hours of the day are known only since sessions are recorded. */
  const hoursSince = sessions.length
    ? getDateKey(
        $startDayHoursForTracker$,
        new Date(sessions.reduce((first, s) => Math.min(first, s.startTs), Infinity))
      )
    : '';

  function yearAgo() {
    const date = new Date(`${todayKey}T00:00:00Z`);
    date.setUTCFullYear(date.getUTCFullYear() - 1);
    date.setUTCDate(date.getUTCDate() + 1);
    const key = date.toISOString().slice(0, 10);
    return key < earliest ? earliest : key;
  }

  // Months before the first record would only be empty columns.
  const yearStart = `${year}-01-01` < firstKey ? firstKey : `${year}-01-01`;
  const yearEnd = untilToday(`${year}-12-31`);

  $: presets = [
    { label: String(year), from: yearStart, to: yearEnd },
    { label: $t('stats.year.share.thisMonth'), from: `${todayKey.slice(0, 7)}-01`, to: todayKey },
    { label: $t('stats.year.share.lastYear'), from: yearAgo(), to: todayKey },
    { label: $t('stats.year.share.all'), from: firstKey, to: todayKey }
  ];

  let from = yearStart;
  let to = yearEnd;
  let grid: 'hour' | 'date' = 'hour';
  let withBooks = true;
  let withProgress = true;
  let message = '';
  let canvas: HTMLCanvasElement | undefined;
  let drawing = 0;

  $: valid = !!from && !!to && from <= to && from >= earliest && to <= todayKey;
  $: period = valid ? resolvePeriod(from, to, $startDayHoursForTracker$) : null;
  $: summary = period ? computePeriodSummary({ period, statistics, sessions }) : null;
  $: noHours = !!summary && !summary.sessionStats;
  // Time added by hand or imported has a date but no hour.
  $: withoutHours = summary?.sessionStats
    ? statistics.reduce(
        (sum, { dateKey, readingTime }) =>
          dateKey >= from && dateKey >= hoursSince && dateKey <= to
            ? sum + (readingTime || 0)
            : sum,
        0
      ) - summary.sessionStats.totalSeconds
    : 0;
  $: shownGrid = noHours ? ('date' as const) : grid;
  $: card = summary?.totalSeconds
    ? buildCard(summary, shownGrid, withBooks, withProgress, $locale$)
    : null;
  $: problem = !valid
    ? $t('stats.year.share.badRange', {
        from: formatKey(earliest, 'full', $locale$),
        to: formatKey(todayKey, 'full', $locale$)
      })
    : card
      ? ''
      : $t('stats.year.share.nothing');
  $: if (canvas && card) draw(canvas, card);

  function draw(target: HTMLCanvasElement, content: ShareCard) {
    drawing += 1;
    const mine = drawing;
    message = '';
    const scheme = getComputedStyle(document.documentElement).getPropertyValue('--control-scheme');
    drawShareCard(target, content, scheme.trim() === 'dark', () => mine === drawing);
  }

  const FORMATS = {
    full: { year: 'numeric', month: 'short', day: 'numeric' },
    yearMonth: { year: '2-digit', month: 'short' },
    monthDay: { month: 'numeric', day: 'numeric' },
    dayName: { month: 'short', day: 'numeric' },
    month: { month: 'short' },
    day: { day: 'numeric' },
    year: { year: 'numeric' }
  } satisfies Record<string, Intl.DateTimeFormatOptions>;

  function formatter(format: keyof typeof FORMATS, locale: string) {
    return new Intl.DateTimeFormat(locale, { ...FORMATS[format], timeZone: 'UTC' });
  }

  const asDate = (key: string) => new Date(`${key}T00:00:00Z`);

  function formatKey(key: string, format: keyof typeof FORMATS, locale: string) {
    return formatter(format, locale).format(asDate(key));
  }

  function duration(seconds: number) {
    return seconds < HOUR
      ? `${Math.round(seconds / 60)} ${$t('stats.year.share.minutes')}`
      : `${shortNumber(seconds / HOUR)} ${$t('stats.year.share.hours')}`;
  }

  function buildHeat(
    data: NonNullable<typeof summary>,
    kind: 'hour' | 'date',
    locale: string
  ): { heat: ShareCard['heat']; note: string } {
    if (kind === 'hour' && data.sessionStats) {
      const start = hoursSince > from ? hoursSince : from;
      const rows = hourRows(
        data.sessionStats.dowHourMatrix,
        start,
        to,
        Number($lastStartDayOfWeek$)
      );
      const weekday = (day: number, width: 'short' | 'long', language = locale) =>
        // 2023-01-01 was a Sunday.
        new Intl.DateTimeFormat(language, { weekday: width, timeZone: 'UTC' }).format(
          new Date(Date.UTC(2023, 0, 1 + day))
        );
      const peak = deepest(rows);
      const missing = !!data.firstDay && data.firstDay.dateKey < start;
      return {
        heat: {
          title:
            $t('stats.year.share.hourTitle') +
            (missing
              ? ` · ${$t('stats.year.share.since', { date: formatKey(start, 'dayName', locale) })}`
              : ''),
          ...shades((peak?.value ?? 0) < 12 * 60 ? FINE_HOUR_STEPS : HOUR_STEPS),
          ticks: [0, 3, 6, 9, 12, 15, 18, 21].map((hour) => ({
            column: hour,
            label: String(hour)
          })),
          totalLabel: $t('stats.year.share.perDay'),
          rows: rows.map((row) => ({
            label: weekday(Number(row.key), 'short', AXIS),
            cells: row.cells,
            total: row.total,
            totalText: String(Math.round(row.total / 60))
          })),
          peak: peak ?? undefined
        },
        note: peak
          ? $t('stats.year.share.hourPeak', {
              day: weekday(Number(rows[peak.row].key), locale === 'zh' ? 'short' : 'long'),
              hour: new Intl.DateTimeFormat(locale, {
                hour: 'numeric',
                hour12: true,
                // Without it Chinese says 下午 for ten at night.
                ...(locale === 'zh' ? { dayPeriod: 'short' as const } : {})
              })
                .format(new Date(2026, 0, 1, peak.column))
                .replace('时', '点'),
              n: Math.max(1, Math.round(peak.value / 60))
            })
          : ''
      };
    }

    const { byDay, rows } = dateRows(statistics, from, to);
    const peak = deepest(rows);
    const manyYears = from.slice(0, 4) !== to.slice(0, 4);
    const rowKey = (row: number) => String(rows[row].key);
    const peakKey =
      peak &&
      (byDay
        ? `${rowKey(peak.row).slice(0, 7)}-${String(peak.column + 1).padStart(2, '0')}`
        : `${rowKey(peak.row).slice(0, 4)}-${String(peak.column + 1).padStart(2, '0')}-01`);
    return {
      heat: {
        title: $t(byDay ? 'stats.year.share.dateTitle' : 'stats.year.share.monthTitle'),
        ...shades(byDay ? DAY_STEPS : MONTH_STEPS),
        ticks: byDay
          ? [1, 5, 10, 15, 20, 25, 30].map((day) => ({
              column: day - 1,
              label: formatKey(`2026-01-${String(day).padStart(2, '0')}`, 'day', AXIS)
            }))
          : Array.from({ length: 12 }, (_, month) => ({
              column: month,
              label: formatKey(`2026-${String(month + 1).padStart(2, '0')}-01`, 'month', AXIS)
            })),
        totalLabel: $t('stats.year.share.total'),
        rows: rows.map((row, index) => {
          const key = String(row.key);
          const month = Number(key.slice(5, 7));
          // Past 14 rows there is room for one label in three: the quarters.
          const quarters = byDay && rows.length > 14;
          const first = quarters ? index < 3 : index === 0;
          const showYear = manyYears && (first || month === 1);
          return {
            label:
              quarters && month % 3 !== 1
                ? ''
                : formatKey(key, byDay ? (showYear ? 'yearMonth' : 'month') : 'year', AXIS),
            cells: row.cells,
            total: row.total,
            totalText: shortNumber(row.total / HOUR)
          };
        }),
        peak: peak ?? undefined
      },
      note:
        peak && peakKey
          ? $t('stats.year.share.datePeak', {
              date: byDay
                ? formatKey(peakKey, manyYears ? 'full' : 'dayName', locale)
                : formatKey(peakKey, 'yearMonth', locale),
              time: duration(peak.value)
            })
          : ''
    };
  }

  function buildCard(
    data: NonNullable<typeof summary>,
    kind: 'hour' | 'date',
    books: boolean,
    progress: boolean,
    locale: string
  ): ShareCard {
    const mode = bucketMode(from, to);
    const buckets = bucketRange(statistics, from, to);
    const manyYears = from.slice(0, 4) !== to.slice(0, 4);
    const sum = (pick: (bucket: (typeof buckets)[number]) => number) =>
      buckets.reduce((total, bucket) => total + pick(bucket), 0);
    const chars = sum((bucket) => bucket.chars);
    // Characters are counted in ten-thousands in Chinese and Japanese.
    const charUnit = locale === 'en' ? 1000 : 10_000;

    const finished = new Set(
      statistics
        .filter((row) => row.completedBook && row.dateKey >= from && row.dateKey <= to)
        .map((row) => row.title)
    );
    const metaByTitle = new Map(dataMetas.map((meta) => [meta.title, meta]));
    const top = data.topBooks.slice(0, 3);
    const names = top.map((book) => shownTitleNow(book.title));

    const position = (title: string) => {
      if (finished.has(title)) return 1;
      const meta = metaByTitle.get(title);
      // The bookmark says where the reader is now. That is also where they were
      // when the range ended, unless it has moved since.
      if (meta?.progress !== undefined) {
        return period && (meta.bookmarkedAt ?? 0) < period.endTs ? meta.progress : undefined;
      }
      // Paper books have no bookmark, only what was entered by hand.
      const total = manualBooks.find((book) => book.title === title)?.totalCharacters;
      if (!total) return undefined;
      const read = statistics.reduce(
        (sum, row) =>
          row.title === title && row.dateKey <= to ? sum + (row.charactersRead || 0) : sum,
        0
      );
      return read ? Math.min(1, read / total) : undefined;
    };

    return {
      title: $t('stats.year.share.title'),
      range:
        from === to
          ? formatKey(from, 'full', locale)
          : formatter('full', locale).formatRange(asDate(from), asDate(to)),
      extremesLabel: $t('stats.year.share.extremes'),
      columnsLabel: $t(`stats.year.share.by.${mode}`),
      columns: buckets.map(({ startKey, whole }, index) => ({
        whole,
        label: formatKey(
          startKey,
          mode === 'day'
            ? 'day'
            : mode === 'week'
              ? 'monthDay'
              : mode === 'year'
                ? 'year'
                : manyYears && (index === 0 || startKey.slice(5, 7) === '01')
                  ? 'yearMonth'
                  : 'month',
          AXIS
        )
      })),
      panels: [
        {
          name: $t('stats.year.share.panelTime', { n: shortNumber(data.totalSeconds / HOUR) }),
          values: buckets.map((bucket) => bucket.seconds / HOUR)
        },
        {
          name: $t('stats.year.share.panelDays', { n: data.activeDays }),
          values: buckets.map((bucket) => bucket.days),
          wholeNumbers: true
        },
        chars
          ? {
              name: $t('stats.year.share.panelChars', { n: shortNumber(chars / charUnit) }),
              values: buckets.map((bucket) => bucket.chars / charUnit)
            }
          : {
              name: $t('stats.year.share.panelPages', {
                n: shortNumber(sum((bucket) => bucket.pages))
              }),
              values: buckets.map((bucket) => bucket.pages),
              wholeNumbers: true
            }
      ],
      ...buildHeat(data, kind, locale),
      booksTitle: $t('stats.year.share.books'),
      booksNote: finished.size ? $t('stats.year.share.finished', { n: finished.size }) : '',
      books: books
        ? top.map((book, index) => {
            const at = progress ? position(book.title) : undefined;
            return {
              // Two formats of one book look like a mistake without this.
              name:
                names.filter((name) => name === names[index]).length > 1
                  ? bookLabelNow(book.title)
                  : names[index],
              duration: duration(book.seconds),
              progress: at,
              progressLabel: finished.has(book.title)
                ? $t('stats.year.share.done')
                : `${Math.round((at ?? 0) * 100)}%`
            };
          })
        : []
    };
  }

  const toBlob = () =>
    new Promise<Blob>((resolve, reject) => {
      canvas?.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('canvas'))), 'image/png');
    });

  async function save() {
    const url = URL.createObjectURL(await toBlob());
    const link = document.createElement('a');
    link.href = url;
    link.download = `autobook-${from}-${to}.png`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Revoked late: the download reads the URL after this returns.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    message = $t('stats.year.share.saved');
  }

  async function copy() {
    try {
      // The promise goes in as is: WebKit wants the write inside the click.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': toBlob() })]);
      message = $t('stats.year.share.copied');
    } catch {
      message = $t('stats.year.share.copyFailed');
    }
  }
</script>

<DialogTemplate>
  <svelte:fragment slot="header">{$t('stats.year.share.action')}</svelte:fragment>
  <div slot="content" class="flex flex-col items-center gap-5 sm:flex-row sm:items-start">
    <div
      class="shrink-0"
      class:opacity-30={!card}
      role="img"
      aria-label={card
        ? [card.range, ...card.panels.map((panel) => panel.name), card.note].join(' · ')
        : problem}
    >
      <canvas bind:this={canvas} class="share-card rounded"></canvas>
    </div>
    <div class="flex w-60 flex-col gap-3 text-sm">
      <div class="flex flex-wrap gap-2">
        {#each presets as preset (preset.label)}
          <button
            type="button"
            class="settings-btn"
            class:bg-soft-active={preset.from === from && preset.to === to}
            aria-pressed={preset.from === from && preset.to === to}
            on:click={() => {
              from = preset.from;
              to = preset.to;
            }}>{preset.label}</button
          >
        {/each}
      </div>
      <label class="flex items-center justify-between gap-2">
        {$t('stats.settings.from')}
        <input
          type="date"
          class="settings-input"
          min={earliest}
          max={todayKey}
          aria-describedby="share-problem"
          bind:value={from}
        />
      </label>
      <label class="flex items-center justify-between gap-2">
        {$t('stats.settings.to')}
        <input
          type="date"
          class="settings-input"
          min={earliest}
          max={todayKey}
          aria-describedby="share-problem"
          bind:value={to}
        />
      </label>
      <p id="share-problem" class="text-xs" class:hidden={!problem} role="alert">{problem}</p>

      <div class="flex flex-wrap items-center gap-2">
        {$t('stats.year.share.grid')}
        <button
          type="button"
          class="settings-btn"
          class:bg-soft-active={shownGrid === 'hour'}
          aria-pressed={shownGrid === 'hour'}
          disabled={noHours}
          on:click={() => (grid = 'hour')}>{$t('stats.year.share.gridHour')}</button
        >
        <button
          type="button"
          class="settings-btn"
          class:bg-soft-active={shownGrid === 'date'}
          aria-pressed={shownGrid === 'date'}
          on:click={() => (grid = 'date')}>{$t('stats.year.share.gridDate')}</button
        >
      </div>
      {#if noHours && card}
        <p class="text-xs text-muted">{$t('stats.year.share.noHours')}</p>
      {:else if card && shownGrid === 'hour' && withoutHours > HOUR}
        <p class="text-xs text-muted">
          {$t('stats.year.share.partHours', { time: duration(withoutHours) })}
        </p>
      {/if}
      <label class="flex items-center gap-2">
        <input type="checkbox" bind:checked={withBooks} />
        {$t('stats.year.share.showBooks')}
      </label>
      <label class="flex items-center gap-2" class:opacity-50={!withBooks}>
        <input type="checkbox" bind:checked={withProgress} disabled={!withBooks} />
        {$t('stats.year.share.showProgress')}
      </label>
      <p class="text-xs text-muted">{$t('stats.year.share.hint')}</p>
      <p class="text-xs" role="status">{message}</p>
    </div>
  </div>
  <div slot="footer" class="flex grow items-center justify-between">
    <button class={buttonClasses} on:click={() => dispatch('close')}>
      {$t('dialog.close')}
      <Ripple />
    </button>
    <div class="flex gap-2">
      <button class={buttonClasses} disabled={!card} on:click={copy}>
        {$t('stats.year.share.copy')}
        <Ripple />
      </button>
      <button class={primaryButtonClasses} disabled={!card} on:click={save}>
        {$t('stats.year.share.save')}
        <Ripple />
      </button>
    </div>
  </div>
</DialogTemplate>

<style>
  .share-card {
    /* Below the dialog's own 72vh cap, header and buttons included. */
    height: min(54vh, 40rem);
    aspect-ratio: 3 / 4;
    /* A light card on a light dialog has no edge otherwise. */
    border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
  }
</style>
