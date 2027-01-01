<script lang="ts">
  import { shownTitle$ } from '$lib/data/book-identity';
  import { createEventDispatcher, onMount } from 'svelte';
  import Fa from 'svelte-fa';
  import {
    faFileLines,
    faStop,
    faTimes,
    faWandMagicSparkles
  } from '@fortawesome/free-solid-svg-icons';
  import type { BooksDbBookData } from '$lib/data/database/books-db/versions/books-db';
  import {
    abortOcrJob,
    clearOcrJob,
    isOcrJobRunning,
    ocrJob$,
    startOcrJob,
    type OcrLanguage,
    type OcrModelProfile
  } from '$lib/functions/file-loaders/pdf/ocr-job-manager';
  import {
    abortOcrCorrectJob,
    clearOcrCorrectJob,
    hasCorrectableText,
    isOcrCorrectJobRunning,
    ocrCorrectJob$,
    startOcrCorrectJob
  } from '$lib/functions/file-loaders/pdf/ocr-correct-job';
  import { isScannedPdf } from '$lib/functions/file-loaders/pdf/pdf-ocr-runner';
  import { loadOcrCheckpoint } from '$lib/functions/file-loaders/pdf/ocr-checkpoint';
  import { resolveEndpoint, type ResolvedEndpoint } from '$lib/data/ai/endpoint';
  import { probeLocalModels } from '$lib/data/ai/local-model';
  import { database } from '$lib/data/store';
  import {
    aiOcrCorrectEnabled$,
    ocrModelProfile$,
    pdfOcrLang$,
    pdfOcrPromptEnabled$,
    pdfOcrSkippedBookIds$ as ocrSkippedBooks$
  } from '$lib/data/store';
  import {
    OCR_LANGUAGE_OPTIONS,
    isOcrLanguageSupported,
    normalizeOcrModelProfile
  } from '$lib/functions/file-loaders/pdf/ocr-options';
  import { t } from '$lib/i18n';

  export let book: BooksDbBookData;

  const dispatch = createEventDispatcher<{ dismissed: void }>();

  $: skippedIds = new Set(($ocrSkippedBooks$ || '').split(',').filter(Boolean).map(Number));
  $: skippedForThisBook = book?.id != null && skippedIds.has(book.id);
  // Also mounted for OCR'd books (for correction), which must not be offered OCR again.
  $: scanned = isScannedPdf(book);

  let dismissed = false;
  // Job state for THIS book only — ignore jobs belonging to other books.
  $: jobForThisBook = $ocrJob$ && $ocrJob$.bookId === book.id ? $ocrJob$ : null;
  $: otherBookRunning = !!$ocrJob$ && $ocrJob$.bookId !== book.id && $ocrJob$.status === 'running';

  // Per-book language wins over the global default. Changed on the fly in the
  // banner; persisted back onto the book so a Japanese scan stays on `japan`
  // even after the global default is changed for a different book.
  $: activeProfile = normalizeOcrModelProfile($ocrModelProfile$);
  $: availableLangs = OCR_LANGUAGE_OPTIONS.filter((lang) => isOcrLanguageSupported(lang.code, activeProfile));
  $: storedOcrLang = (book.ocrLang || $pdfOcrLang$) as OcrLanguage;
  $: ocrLang = isOcrLanguageSupported(storedOcrLang, activeProfile) ? storedOcrLang : 'ch';

  function setOcrLang(value: OcrLanguage) {
    if (!value) return;
    ocrLang = value;
    pdfOcrLang$.next(value);
    // Write the per-book override back. Best-effort — if the write fails the
    // global default still holds for this session.
    database.db
      .then(async (db) => {
        const fresh = await db.get('data', book.id);
        if (fresh) await db.put('data', { ...fresh, ocrLang: value });
      })
      .catch(() => {
        // A failed per-book write just loses the override; global default wins.
      });
  }

  // Pages an interrupted run already finished in this language: 继续 skips them.
  let resumable = 0;
  $: if (book?.title && !jobForThisBook) {
    loadOcrCheckpoint(book.title, ocrLang, activeProfile as OcrModelProfile)
      .then((done) => (resumable = done.size))
      .catch(() => {
        // Unreadable only hides the hint; 开始 still resumes if it can read them then.
        resumable = 0;
      });
  }

  function onLangChange(event: Event) {
    setOcrLang((event.currentTarget as HTMLSelectElement).value as OcrLanguage);
  }

  function start() {
    if (isOcrJobRunning()) return;
    if (storedOcrLang !== ocrLang) setOcrLang(ocrLang);
    startOcrJob(book, ocrLang as OcrLanguage, activeProfile as OcrModelProfile);
  }

  function dismissResult() {
    clearOcrJob();
  }

  function dismiss() {
    dismissed = true;
    dispatch('dismissed');
  }

  function dontAskForThisBook() {
    if (book?.id == null) return;
    const next = new Set(skippedIds);
    next.add(book.id);
    $ocrSkippedBooks$ = Array.from(next).join(',');
    dismissed = true;
    dispatch('dismissed');
  }

  // ── OCR post-correction ────────────────────────────────────────────
  // Corrects the transparent text layer only; the page image the reader
  // looks at never changes. So this improves selection / search / TTS /
  // AI context, and a poor result costs nothing visible and is re-runnable.

  let endpoint: ResolvedEndpoint | undefined;
  let correctDismissed = false;

  onMount(() => {
    // 3B is the floor where fixing glyph confusions stops introducing new
    // errors of its own.
    probeLocalModels()
      .then(() => (endpoint = resolveEndpoint('prefer-local', 3)))
      .catch(() => {
        // Absent runtime simply leaves `endpoint` undefined; no UI appears.
      });
  });

  $: correctJobForThisBook =
    $ocrCorrectJob$ && $ocrCorrectJob$.bookId === book.id ? $ocrCorrectJob$ : null;
  $: correctOtherBookRunning =
    !!$ocrCorrectJob$ && $ocrCorrectJob$.bookId !== book.id && $ocrCorrectJob$.status === 'running';
  // Offered once the book actually has a text layer, which is also true for
  // books OCR'd in an earlier session — those never show the OCR prompt again.
  $: canCorrect =
    $aiOcrCorrectEnabled$ &&
    !!endpoint &&
    !correctDismissed &&
    !correctJobForThisBook &&
    !!book?.elementHtml &&
    hasCorrectableText(book);

  function startCorrect() {
    if (!endpoint || isOcrCorrectJobRunning()) return;
    startOcrCorrectJob(book, endpoint.opts);
  }

  let applyLater = false;

  function applyCorrectAndReload() {
    // A reload ends every job running in this window: it stopped another
    // book's whole-book OCR at 21/128 without a word.
    if (isOcrJobRunning()) {
      applyLater = true;
      return;
    }
    clearOcrCorrectJob();
    window.location.reload();
  }
</script>

{#if scanned && !dismissed && !skippedForThisBook && $pdfOcrPromptEnabled$}
  <div class="banner">
    {#if jobForThisBook?.status === 'running'}
      <Fa icon={faFileLines} class="ico" />
      <div class="text">
        <div class="title">{$t('ocrBanner.running', { page: jobForThisBook.progress.page, total: jobForThisBook.progress.total })}</div>
        {#if jobForThisBook.progress.text}
          <div class="meta live">{jobForThisBook.progress.text.slice(0, 80)}…</div>
        {:else}
          <div class="meta">{$t('ocrBanner.runningHint')}</div>
        {/if}
      </div>
      <button class="btn danger" on:click={abortOcrJob}><Fa icon={faStop} size="xs" /> {$t('ocrBanner.abort')}</button>
    {:else if jobForThisBook?.status === 'finished'}
      <!-- Only a run where every page failed ends here: one that produced text
           hands over to OcrDoneBanner, which reloads this reader onto it.
           Saying 「OCR 完成」 here is how a textless book used to look
           identical to a good one. -->
      <Fa icon={faFileLines} class="ico" />
      <div class="text">
        <div class="title">
          {$t('ocrBanner.allFailed', { n: jobForThisBook.totalPages ?? jobForThisBook.progress.total })}
        </div>
        <div class="meta">
          {jobForThisBook.firstFailure || $t('ocrBanner.retryHint')} ·
          {$t('ocrBanner.unchanged')}
        </div>
      </div>
      <button class="btn primary" on:click={start}>{$t('ocrBanner.retry')}</button>
      <button class="btn ghost" on:click={dismissResult} title={$t('ocrBanner.later')}><Fa icon={faTimes} /></button>
    {:else if jobForThisBook?.status === 'errored'}
      <Fa icon={faFileLines} class="ico" />
      <div class="text">
        <div class="title">{$t('ocrBanner.failed')}</div>
        <div class="meta">{jobForThisBook.error}</div>
      </div>
      <button class="btn primary" on:click={start}>{$t('ocrBanner.retry')}</button>
      <button class="btn ghost" on:click={dismissResult}><Fa icon={faTimes} /></button>
    {:else}
      <Fa icon={faFileLines} class="ico" />
      <div class="text">
        <div class="title">{$t('ocrBanner.detected')}</div>
        <div class="meta">
          {otherBookRunning
            ? $t('ocrBanner.busyOther', { title: $shownTitle$($ocrJob$?.bookTitle ?? '') })
            : resumable
              ? $t('ocrBanner.resumeHint', { n: resumable })
              : $t('ocrBanner.intro')}
        </div>
      </div>
      <label class="lang">
        <select value={ocrLang} on:change={onLangChange} disabled={otherBookRunning}>
          {#each availableLangs as l (l.code)}
            <option value={l.code}>{$t(l.labelKey)}</option>
          {/each}
        </select>
      </label>
      <button class="btn primary" on:click={start} disabled={otherBookRunning}>
        {resumable ? $t('ocrBanner.resume') : $t('ocrBanner.start')}
      </button>
      <button class="btn" on:click={dontAskForThisBook} title={$t('ocrBanner.imagesOnlyTitle')}>{$t('ocrBanner.imagesOnly')}</button>
      <button class="btn ghost" on:click={dismiss} title={$t('ocrBanner.dismissSession')}><Fa icon={faTimes} /></button>
    {/if}
  </div>
{/if}

<!--
  Correction lives in its own block rather than a branch of the one above:
  that banner is suppressed once a book lands in the OCR skip list, which is
  exactly the state a previously-OCR'd book is in — the one that most needs
  correcting.
-->
{#if correctJobForThisBook}
  <div class="banner">
    {#if correctJobForThisBook.status === 'running'}
      <Fa icon={faWandMagicSparkles} class="ico" />
      <div class="text">
        <div class="title">
          {$t('ocrBanner.correctRunning', { batch: correctJobForThisBook.progress.batch, total: correctJobForThisBook.progress.totalBatches })}
        </div>
        <div class="meta">
          {$t('ocrBanner.correctProgress', { lines: correctJobForThisBook.progress.linesCorrected, model: correctJobForThisBook.modelId })}
        </div>
      </div>
      <button class="btn danger" on:click={abortOcrCorrectJob}>
        <Fa icon={faStop} size="xs" /> {$t('ocrBanner.abort')}
      </button>
    {:else if correctJobForThisBook.status === 'finished'}
      <Fa icon={faWandMagicSparkles} class="ico" />
      <div class="text">
        <div class="title">
          {$t('ocrBanner.correctDone', { fixed: correctJobForThisBook.progress.linesCorrected, total: correctJobForThisBook.progress.totalLines })}
        </div>
        <div class="meta">
          {applyLater
            ? $t('ocrBanner.correctApplyLater')
            : correctJobForThisBook.failedBatches
              ? $t('ocrBanner.correctPartial', { n: correctJobForThisBook.failedBatches })
              : $t('ocrBanner.correctApplyHint')}
        </div>
      </div>
      {#if !applyLater}
        <button class="btn primary" on:click={applyCorrectAndReload}>{$t('ocrBanner.applyReload')}</button>
      {/if}
      <button class="btn ghost" on:click={clearOcrCorrectJob}><Fa icon={faTimes} /></button>
    {:else}
      <Fa icon={faWandMagicSparkles} class="ico" />
      <div class="text">
        <div class="title">{$t('ocrBanner.correctFailed')}</div>
        <div class="meta">{correctJobForThisBook.error}</div>
      </div>
      <button class="btn primary" on:click={startCorrect}>{$t('ocrBanner.retry')}</button>
      <button class="btn ghost" on:click={clearOcrCorrectJob}><Fa icon={faTimes} /></button>
    {/if}
  </div>
{:else if canCorrect}
  <div class="banner">
    <Fa icon={faWandMagicSparkles} class="ico" />
    <div class="text">
      <div class="title">{$t('ocrBanner.correctOffer')}</div>
      <div class="meta">
        {correctOtherBookRunning
          ? $t('ocrBanner.correctBusyOther', { title: $shownTitle$($ocrCorrectJob$?.bookTitle ?? '') })
          : $t('ocrBanner.correctIntro', { endpoint: endpoint?.label ?? '' })}
      </div>
    </div>
    <button class="btn primary" on:click={startCorrect} disabled={correctOtherBookRunning}>
      {$t('ocrBanner.correctStart')}
    </button>
    <button class="btn ghost" on:click={() => (correctDismissed = true)} title={$t('ocrBanner.dismissSession')}>
      <Fa icon={faTimes} />
    </button>
  </div>
{/if}

<style>
  /* Placed by the reader's `.reader-banners` stack, which also makes the
     page give up the space under it. */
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
  :global(.ico) { font-size: 1rem; opacity: 0.9; }
  .text { flex: 1; min-width: 0; }
  .title { font-weight: 600; }
  .meta { font-size: var(--fs-caption); color: var(--menu-muted); margin-top: 0.15rem; }
  /* One line: the reader reserves the banner's height, and recognised text
     wrapping differently page by page would re-lay out the book each time. */
  .meta.live { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .lang select {
    background-color: color-mix(in srgb, currentColor 8%, transparent);
    color: inherit;
    height: var(--ctl-h-sm);
    border: 1px solid color-mix(in srgb, currentColor 28%, transparent);
    border-radius: var(--radius-ctl);
    padding: 0 2rem 0 0.5rem;
    font-size: var(--fs-secondary);
  }
  .btn {
    /* The stop icon is an <svg>, which Tailwind's preflight makes a block:
       without this it sat on its own line above 「中止」. */
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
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
  .btn.danger { color: var(--menu-danger); border-color: currentColor; }
  .btn.ghost { background: transparent; border-color: transparent; opacity: 0.7; padding: 0 0.5rem; }
</style>
