<script lang="ts">
  import { shownTitle$ } from '$lib/data/book-identity';
  import { browser } from '$app/environment';
  import { page } from '$app/stores';
  import { goto } from '$app/navigation';
  import Fa from 'svelte-fa';
  import { faFileLines } from '@fortawesome/free-solid-svg-icons';
  import { pagePath } from '$lib/data/env';
  import {
    ocrDoneNotice$,
    ocrJob$,
    clearOcrJob
  } from '$lib/functions/file-loaders/pdf/ocr-job-manager';
  import { t } from '$lib/i18n';

  // Reading searchParams during prerender is not allowed, and ocrJob$ is
  // always null on the server (module state hasn't been touched yet). Gate
  // everything on `browser`.
  $: routeId = browser ? $page.route.id : '';
  $: currentBookId = browser ? Number($page.url.searchParams.get('id') || '') : 0;
  // Hidden inside the book it is about — the reader shows its own banner
  // there. Shown everywhere else (library, statistics, notebook, settings).
  $: outside = (bookId: number) => browser && !(routeId === '/b' && currentBookId === bookId);
  $: job = $ocrJob$ && outside($ocrJob$.bookId) ? $ocrJob$ : null;
  // A run in progress outranks a finished one waiting to be looked at.
  $: done = !job && $ocrDoneNotice$ && outside($ocrDoneNotice$.bookId) ? $ocrDoneNotice$ : null;
  $: bookId = job?.bookId ?? done?.bookId;

  function openBook() {
    if (bookId != null) goto(`${pagePath}/b?id=${bookId}`);
  }

  function dismiss() {
    if (done) ocrDoneNotice$.set(null);
    else if (job?.status !== 'running') clearOcrJob();
  }
</script>

{#if job || done}
  <button type="button" class="mini" on:click={openBook} title={$t('ocrMini.jumpToBook')}>
    <Fa icon={faFileLines} />
    {#if job?.status === 'running'}
      <span class="label">OCR · {$shownTitle$(job.bookTitle)}</span>
      <span class="pct">{job.progress.page} / {job.progress.total || '?'}</span>
    {:else}
      <!-- A job only stays behind when it errored or every page failed; a run
           that produced text turns into `done`. -->
      <span class="label">
        {done ? $t('ocrMini.finished', { title: $shownTitle$(done.bookTitle) }) : $t('ocrMini.failed', { title: $shownTitle$(job?.bookTitle ?? '') })}
      </span>
      {#if done}<span class="pct done">{$t('ocrMini.open')}</span>{/if}
      <button type="button" class="x" on:click|stopPropagation={dismiss} title={$t('ocrMini.clear')}>×</button>
    {/if}
  </button>
{/if}

<style>
  .mini {
    position: fixed;
    right: 1rem;
    bottom: calc(env(safe-area-inset-bottom, 0px) + 1rem);
    z-index: 60;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.45rem 0.8rem;
    border-radius: 999px;
    background: var(--menu-background);
    color: var(--menu-foreground);
    border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
    box-shadow: 0 6px 16px rgba(0, 0, 0, 0.3);
    font-size: var(--fs-secondary);
    cursor: pointer;
  }
  .label {
    max-width: 14rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pct {
    font-variant-numeric: tabular-nums;
    opacity: 0.85;
  }
  .pct.done {
    background: color-mix(in srgb, currentColor 18%, transparent);
    border-radius: 0.3rem;
    padding: 0 0.45rem;
  }
  .x {
    margin-left: 0.2rem;
    padding: 0 0.4rem;
    border: 1px solid color-mix(in srgb, currentColor 28%, transparent);
    border-radius: 0.3rem;
    background: transparent;
    color: inherit;
    font-size: var(--fs-secondary);
  }
</style>
