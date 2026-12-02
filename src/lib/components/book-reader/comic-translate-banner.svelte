<script lang="ts">
  import { createEventDispatcher } from 'svelte';
  import Fa from 'svelte-fa';
  import { faScroll, faTimes } from '@fortawesome/free-solid-svg-icons';
  import { writableSubject } from '$lib/functions/svelte/store';
  import { pdfOcrPromptEnabled$ } from '$lib/data/store';
  import { t } from '$lib/i18n';

  export let bookId: number;
  export let bookTitle: string;

  const dispatch = createEventDispatcher<{ translate: void }>();

  function readDismissed(): string {
    try {
      return localStorage.getItem('comicTranslateBannerDismissed') || '';
    } catch {
      return '';
    }
  }

  // Per-book dismiss, persisted so an OCR'd / translated book doesn't nag on
  // every open. Comics have no text layer, so this banner's job is done once
  // the user has moved on to /translate.
  const dismissedIds$ = writableSubject(readDismissed());

  $: dismissed = ($dismissedIds$ || '')
    .split(',')
    .filter(Boolean)
    .includes(String(bookId));

  function dismiss() {
    const current = dismissedIds$.getValue().split(',').filter(Boolean);
    if (!current.includes(String(bookId))) current.push(String(bookId));
    const next = current.join(',');
    dismissedIds$.next(next);
    try {
      localStorage.setItem('comicTranslateBannerDismissed', next);
    } catch {
      // Persist failure only loses the "don't ask again" memory for this book.
    }
  }

  function go() {
    dispatch('translate');
  }
</script>

<!-- Same switch as the scanned-PDF banner (settings > OCR): one control for
     "should a comic/scan offer this on open", not one per format. -->
{#if $pdfOcrPromptEnabled$ && !dismissed}
  <div class="banner">
    <Fa icon={faScroll} class="ico" />
    <div class="text">
      <div class="title">{$t('comicTranslateBanner.title')}</div>
      <div class="meta">{$t('comicTranslateBanner.meta', { title: bookTitle })}</div>
    </div>
    <button class="btn primary" on:click={go}>{$t('comicTranslateBanner.action')}</button>
    <button class="btn ghost" on:click={dismiss} title={$t('comicTranslateBanner.dismiss')}>
      <Fa icon={faTimes} />
    </button>
  </div>
{/if}

<style>
  .banner {
    position: fixed;
    top: env(safe-area-inset-top, 0px);
    left: 50%;
    transform: translateX(-50%);
    z-index: 25;
    display: flex;
    align-items: center;
    gap: 0.6rem;
    max-width: 90vw;
    /* Below the 2.5rem reader header, not over its book title. */
    margin-top: 3.1rem;
    padding: 0.6rem 1rem;
    border-radius: 0.6rem;
    background: var(--menu-background);
    color: var(--menu-foreground);
    box-shadow: 0 6px 16px rgba(0, 0, 0, 0.25);
    font-size: var(--fs-body);
  }
  :global(.ico) { font-size: 1rem; opacity: 0.9; }
  .text { flex: 1; min-width: 0; }
  .title { font-weight: 600; }
  .meta { font-size: var(--fs-caption); color: var(--menu-muted); margin-top: 0.15rem; }
  .btn {
    min-height: var(--ctl-h-sm);
    border: 1px solid color-mix(in srgb, currentColor 28%, transparent);
    border-radius: var(--radius-ctl);
    padding: 0 0.7rem;
    font-size: var(--fs-secondary);
    white-space: nowrap;
    background: color-mix(in srgb, currentColor 5%, transparent);
    color: inherit;
  }
  .btn.primary { background: color-mix(in srgb, currentColor 18%, transparent); }
  .btn.ghost { background: transparent; border-color: transparent; opacity: 0.7; padding: 0 0.5rem; }
</style>
