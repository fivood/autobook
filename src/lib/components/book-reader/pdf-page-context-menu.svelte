<script lang="ts">
  import { browser } from '$app/environment';
  import { onMount, onDestroy } from 'svelte';
  import Fa from 'svelte-fa';
  import { faLanguage, faRotateRight } from '@fortawesome/free-solid-svg-icons';
  import { database, ocrModelProfile$, pdfOcrLang$ } from '$lib/data/store';
  import { runOcrOnPage } from '$lib/functions/file-loaders/pdf/pdf-ocr-runner';
  import { isOcrJobRunning } from '$lib/functions/file-loaders/pdf/ocr-job-manager';
  import { isOcrCorrectJobRunning } from '$lib/functions/file-loaders/pdf/ocr-correct-job';
  import type { BooksDbBookData } from '$lib/data/database/books-db/versions/books-db';
  import type { OcrLanguage } from '$lib/functions/file-loaders/pdf/pdf-ocr';
  import {
    OCR_LANGUAGE_OPTIONS,
    isOcrLanguageSupported,
    normalizeOcrModelProfile
  } from '$lib/functions/file-loaders/pdf/ocr-options';
  import { t, tImmediate } from '$lib/i18n';

  export let book: BooksDbBookData;

  let visible = false;
  let menuX = 0;
  let menuY = 0;
  let targetPage = 0;
  let busy = false;
  let message = '';
  let showLangPicker = false;

  // Per-book language wins over the global default, matching the OCR banner.
  $: activeProfile = normalizeOcrModelProfile($ocrModelProfile$);
  $: availableLangs = OCR_LANGUAGE_OPTIONS.filter((lang) => isOcrLanguageSupported(lang.code, activeProfile));
  $: storedLang = (book.ocrLang || $pdfOcrLang$) as OcrLanguage;
  $: savedLang = isOcrLanguageSupported(storedLang, activeProfile) ? storedLang : 'ch';

  function onContextMenu(e: MouseEvent) {
    const target = e.target as HTMLElement;
    if (!target) return;
    // Between the lines of an OCR'd page the press lands on its text layer, over the image.
    const img = (target.classList.contains('pdf-text-layer')
      ? target.closest('.pdf-page-shell')?.querySelector('img.pdf-page-img')
      : target.closest('img.pdf-page-img, img.book-page-image')) as HTMLImageElement | null;
    if (!img) return;
    const pageAttr = img.getAttribute('data-pdf-page');
    if (!pageAttr) return;
    e.preventDefault();
    targetPage = Number(pageAttr);
    menuX = e.clientX;
    menuY = e.clientY;
    visible = true;
    showLangPicker = false;
    message = '';
  }

  function close() {
    visible = false;
    showLangPicker = false;
  }

  function runReocrWithSavedLang() {
    return reocr(savedLang);
  }

  async function reocr(lang: OcrLanguage) {
    if (busy) return;
    visible = false;
    busy = true;
    message = tImmediate('pdfCtx.reOcrProgress', { n: targetPage });
    try {
      const db = await database.db;
      // The row, not the `book` this reader opened with: when the reload below
      // is skipped, that copy is missing every page re-OCR'd since.
      const current = (await db.get('data', book.id)) ?? book;
      const { updated, recognized } = await runOcrOnPage(current, targetPage, lang, activeProfile);
      // Persist the language this page was re-OCR'd with onto the book so the
      // banner and next re-OCR agree, even if the global default differs.
      if (book.ocrLang !== lang) {
        updated.ocrLang = lang;
      }
      await db.put('data', updated);
      if (isOcrJobRunning() || isOcrCorrectJobRunning()) {
        // A reload ends every job running in this window: it killed a
        // whole-book OCR of another book 18 pages in, without a word. The
        // reader's cache is keyed on lastBookModified, so reopening the book
        // shows the new page.
        message = tImmediate('pdfCtx.reOcrDoneLater', { n: targetPage });
        busy = false;
        setTimeout(() => (message = ''), 6000);
        return;
      }
      message = recognized
        ? tImmediate('pdfCtx.reOcrDone', { n: targetPage, chars: recognized.length })
        : tImmediate('pdfCtx.reOcrEmpty', { n: targetPage });
      setTimeout(() => window.location.reload(), 900);
    } catch (err: any) {
      message = tImmediate('pdfCtx.reOcrFailed', { n: targetPage, err: err?.message || err });
      busy = false;
      setTimeout(() => (message = ''), 4000);
    }
  }

  onMount(() => {
    if (!browser) return;
    document.addEventListener('contextmenu', onContextMenu);
    document.addEventListener('click', close);
    document.addEventListener('scroll', close, true);
  });

  onDestroy(() => {
    if (!browser) return;
    document.removeEventListener('contextmenu', onContextMenu);
    document.removeEventListener('click', close);
    document.removeEventListener('scroll', close, true);
  });
</script>

{#if visible}
  <div
    class="ctx-menu menu-surface menu-panel"
    style="left:{menuX}px;top:{menuY}px;"
    on:click|stopPropagation
    on:keyup|stopPropagation
    role="menu"
    tabindex="-1"
  >
    <div class="hint menu-label">{$t('pdfCtx.pageLabel', { n: targetPage })}</div>
    {#if !showLangPicker}
      <button class="item menu-item" on:click={runReocrWithSavedLang}>
        <Fa icon={faRotateRight} size="xs" />
        <span>{$t('pdfCtx.reOcrThisPage')}</span>
        <span class="meta">{$t(OCR_LANGUAGE_OPTIONS.find((l) => l.code === savedLang)?.labelKey || '') || savedLang}</span>
      </button>
      <button class="item menu-item" on:click={() => (showLangPicker = true)}>
        <Fa icon={faLanguage} size="xs" />
        <span>{$t('pdfCtx.otherLanguage')}</span>
      </button>
    {:else}
      {#each availableLangs as l (l.code)}
        <button class="item menu-item" on:click={() => reocr(l.code)}>
          {$t(l.labelKey)}
        </button>
      {/each}
    {/if}
  </div>
{/if}

{#if busy || message}
  <div class="toast">{message}</div>
{/if}

<style>
  .ctx-menu {
    position: fixed;
    z-index: 30;
    min-width: 14rem;
  }
  .hint {
    border-bottom: 1px solid color-mix(in srgb, currentColor 18%, transparent);
    margin-bottom: 0.35rem;
  }
  .item {
    justify-content: flex-start;
  }
  .item .meta {
    margin-left: auto;
    font-size: var(--fs-secondary);
    opacity: 0.7;
  }
  .toast {
    position: fixed;
    bottom: 1rem;
    left: 50%;
    transform: translateX(-50%);
    z-index: 30;
    padding: 0.5rem 0.9rem;
    background: var(--menu-background, rgba(0, 0, 0, 0.85));
    color: var(--menu-foreground, #fff);
    border-radius: 0.4rem;
    box-shadow: 0 6px 16px rgba(0, 0, 0, 0.3);
    font-size: var(--fs-secondary);
  }
</style>
