<script lang="ts">
  import BookTitle from '$lib/components/book-title.svelte';
  import { formatChars, formatDuration } from '$lib/components/statistics/statistics-format';
  import type {
    BooksDbBookData,
    BooksDbBookMetadata,
    BooksDbManualBook,
    BooksDbStatistic
  } from '$lib/data/database/books-db/versions/books-db';
  import {
    computeAuthorsList,
    computeBooksList,
    UNKNOWN_AUTHOR_KEY
  } from '$lib/components/statistics/books-summary';
  import { resolvePeriod } from '$lib/components/statistics/statistics-period';
  import { t } from '$lib/i18n';

  export let statistics: BooksDbStatistic[] = [];
  export let manualBooks: BooksDbManualBook[] = [];
  export let bookMetadata: BooksDbBookMetadata[] = [];
  export let dataMetas: Pick<BooksDbBookData, 'title' | 'characters'>[] = [];
  export let startDate: string;
  export let endDate: string;
  export let startDayHours: number;
  export let titleFilter: Map<string, boolean>;
  export let statisticsDateRangeLabel: string;

  $: bounds = resolvePeriod(startDate, endDate, startDayHours);
  $: authors = bounds
    ? computeAuthorsList({
        period: bounds,
        statistics,
        manualBooks,
        bookMetadata,
        dataMetas,
        titleFilter
      })
    : [];
  $: totalSeconds = authors.reduce((a, x) => a + x.seconds, 0);

  // How many books have no author at all — neither typed into manualBook nor
  // found in the imported file's OPF. Books imported before 1.23 have no
  // bookMetadata row either way, so this stays a useful nudge.
  $: booksWithoutAuthor = (() => {
    if (!bounds) return 0;
    const list = computeBooksList({
      period: bounds,
      statistics,
      manualBooks,
      bookMetadata,
      dataMetas,
      titleFilter
    });
    return list.filter((b) => !b.author).length;
  })();

  function percent(n: number): string {
    const value = totalSeconds > 0 ? Math.round((n / totalSeconds) * 100) : 0;
    return n > 0 && value === 0 ? '<1' : `${value}`;
  }
</script>

<div class="my-4 text-muted">
  {$t('stats.authors.header', { range: statisticsDateRangeLabel, n: authors.length })}
</div>

{#if booksWithoutAuthor > 0}
  <div
    class="my-3 text-xs text-muted rounded border-l-2 pl-3 py-2"
    style="border-color: var(--accent-color, #5f7e7b);"
  >
    {$t('stats.authors.unknownWarn', { n: booksWithoutAuthor })}
  </div>
{/if}

{#if authors.length === 0}
  <div class="text-muted text-sm py-6">{$t('stats.empty.period')}</div>
{:else}
  <div class="flex flex-col gap-2">
    {#each authors as row (row.author)}
      <div class="rounded border border-current/25 p-3">
        <div class="flex items-baseline justify-between gap-3">
          <div class="text-base font-medium truncate">
            {row.author === UNKNOWN_AUTHOR_KEY ? $t('stats.authors.unknown') : row.author}
          </div>
          <div class="tabular-nums text-sm text-muted shrink-0">
            {formatDuration(row.seconds)}
            <span class="text-muted text-caption">· {percent(row.seconds)}%</span>
          </div>
        </div>
        <div class="text-caption text-muted mt-1">
          {$t('stats.authors.stats', {
            books: $t('stats.authors.bookCount', { n: row.books.length }),
            chars: formatChars(row.chars),
            days: row.days
          })}{row.completed ? $t('stats.authors.completedTail', { n: row.completed }) : ''}
        </div>
        <div class="flex flex-wrap gap-1 mt-2">
          {#each row.books as title (title)}
            <span
              class="text-caption px-2 py-0.5 rounded-full border border-current/25 truncate max-w-[16rem]"
            >
              <BookTitle {title} />
            </span>
          {/each}
        </div>
      </div>
    {/each}
  </div>
{/if}
