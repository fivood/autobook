<script lang="ts">
  import { onDestroy } from 'svelte';
  import { get } from 'svelte/store';
  import Fa from 'svelte-fa';
  import { faFileArrowUp, faFileLines, faXmark } from '@fortawesome/free-solid-svg-icons';
  import type { BooksDbBookData } from '$lib/data/database/books-db/versions/books-db';
  import {
    ocrDoneNotice$,
    type OcrDoneNotice
  } from '$lib/functions/file-loaders/pdf/ocr-job-manager';
  import { exportOcrText, isScannedPdf } from '$lib/functions/file-loaders/pdf/pdf-ocr-runner';
  import { movePos } from '$lib/functions/move-pos';
  import { t } from '$lib/i18n';

  export let book: BooksDbBookData;
  /** The reader's position, on the basis of what is on screen. */
  export let exploredCharCount: number;

  $: notice = $ocrDoneNotice$?.bookId === book.id ? $ocrDoneNotice$ : null;
  /** Still the page images this reader loaded before the run finished. */
  $: stale = isScannedPdf(book);
  $: if (notice && stale && !notice.switched) switchToText(notice);
  $: shown = !!notice && !stale;
  let wasShown = false;
  $: if (shown) wasShown = true;
  let exportFailed = false;

  /**
   * The run finished with this book open. A full reload is how every other
   * content swap here works (apply re-OCR, the book editor); `pos` keeps the
   * page, moved onto the new basis — the old position would point pages early.
   */
  function switchToText(n: OcrDoneNotice) {
    ocrDoneNotice$.set({ ...n, switched: true });
    const url = new URL(window.location.href);
    if (n.from && n.to) url.searchParams.set('pos', String(movePos(exploredCharCount, n.from, n.to)));
    window.location.replace(url);
  }

  function exportTxt() {
    exportFailed = !exportOcrText(book);
  }

  // Leaving the book counts as having seen it, or the library chip would
  // bring the notice back. A reload never gets here, so it survives that.
  onDestroy(() => {
    if (wasShown && get(ocrDoneNotice$)?.bookId === book.id) ocrDoneNotice$.set(null);
  });
</script>

{#if shown && notice}
  <div class="banner">
    <Fa icon={faFileLines} />
    <div class="text">
      <div class="title">
        {notice.failedPages
          ? $t('ocrDone.partial', { failed: notice.failedPages })
          : $t('ocrDone.title')}
      </div>
      <div class="meta">
        {exportFailed ? $t('ocrDone.nothingToExport') : $t('ocrDone.meta', { total: notice.totalPages })}
      </div>
    </div>
    <button class="btn" on:click={exportTxt}><Fa icon={faFileArrowUp} size="xs" /> {$t('ocrDone.exportTxt')}</button>
    <button class="btn ghost" on:click={() => ocrDoneNotice$.set(null)} title={$t('ocrDone.dismiss')}>
      <Fa icon={faXmark} />
    </button>
  </div>
{/if}

<style>
  /* Same look as the OCR prompt it replaces in `.reader-banners`. */
  .banner {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    max-width: 90vw;
    padding: 0.6rem 1rem;
    border-radius: 0.6rem;
    background: var(--menu-background);
    color: var(--menu-foreground);
    box-shadow: 0 6px 16px rgba(0, 0, 0, 0.25);
    font-size: var(--fs-body);
  }
  .text { flex: 1; min-width: 0; }
  .title { font-weight: 600; }
  .meta { font-size: var(--fs-caption); color: var(--menu-muted); margin-top: 0.15rem; }
  .btn {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    min-height: var(--ctl-h-sm);
    border: 1px solid color-mix(in srgb, currentColor 28%, transparent);
    border-radius: var(--radius-ctl);
    padding: 0 0.7rem;
    font-size: var(--fs-secondary);
    white-space: nowrap;
    background: color-mix(in srgb, currentColor 18%, transparent);
    color: inherit;
  }
  .btn.ghost { background: transparent; border-color: transparent; opacity: 0.7; padding: 0 0.5rem; }
</style>
