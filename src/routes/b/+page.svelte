<script context="module" lang="ts">
  import type { ReaderSection } from '$lib/functions/rebase-sections';
  // Survives /b unmount so navigating to /settings and back doesn't re-format the book.
  // Keyed on (bookId, viewMode, blurMode, lastBookmarkModified). Only the latest entry is kept
  // to avoid leaking object URLs from prior books.
  //
  // We also own the lifecycle of the entry's blob object URLs: when an entry
  // is evicted (via clear() or replaced), revoke its URLs here. Doing the
  // revocation in `format-book-data-html.ts`'s observable teardown (the
  // previous design) tore URLs down the moment the BookReader unmounted —
  // which is also when /b → /settings → /b lands a cache hit pointing at
  // dead URLs, so every <img> rendered as a broken-image icon
  // (`naturalWidth: 0`).
  interface FormattedBookEntry {
    htmlContent: string;
    styleSheet: string;
    language?: string;
    objectUrls: string[];
    sections: ReaderSection[];
  }
  const formattedBookCache = new Map<string, FormattedBookEntry>();
  function evictFormattedBookCache() {
    for (const entry of formattedBookCache.values()) {
      for (const url of entry.objectUrls) {
        URL.revokeObjectURL(url);
      }
    }
    formattedBookCache.clear();
  }
</script>

<script lang="ts">
  import { readerPosOfTextOffset } from '$lib/functions/rebase-sections';
  import { manualBookmarkView, withManualBookmark } from '$lib/functions/manual-bookmark';
  import {
    auditTime,
    BehaviorSubject,
    debounceTime,
    EMPTY,
    filter,
    firstValueFrom,
    fromEvent,
    map,
    merge,
    NEVER,
    of,
    share,
    shareReplay,
    skip,
    startWith,
    switchMap,
    take,
    takeWhile,
    tap,
    timer
  } from 'rxjs';
  import {
    applyStartPosition,
    indexOfPosition,
    positionOfIndex,
    resolvePlaybackStart
  } from '$lib/components/book-reader/auto-reader-shared';
  import { TtsHighlighter } from '$lib/components/book-reader/tts-highlight';
  import { quintInOut } from 'svelte/easing';
  import { fade, fly } from 'svelte/transition';
  import { browser } from '$app/environment';
  import { page } from '$app/stores';
  import { goto } from '$app/navigation';
  import {
    faChevronLeft,
    faChevronRight,
    faCloudBolt,
    faSpinner,
    faStopwatch
  } from '@fortawesome/free-solid-svg-icons';
  import BookReader from '$lib/components/book-reader/book-reader.svelte';
  import PlaybackDock from '$lib/components/book-reader/playback-dock.svelte';
  import type {
    AutoReader,
    AutoScroller,
    BookmarkManager,
    PageManager
  } from '$lib/components/book-reader/types';
  import LogReportDialog from '$lib/components/log-report-dialog.svelte';
  import MessageDialog from '$lib/components/message-dialog.svelte';
  import StyleSheetRenderer from '$lib/components/style-sheet-renderer.svelte';
  import {
    autoBookmark$,
    autoBookmarkTime$,
    autoPositionOnResize$,
    avoidPageBreak$,
    bookReaderKeybindMap$,
    database,
    enableTapEdgeToFlip$,
    enableTextJustification$,
    enableTextWrapPretty$,
    firstDimensionMargin$,
    fontFamilyGroupOne$,
    fontFamilyGroupTwo$,
    fontSize$,
    fontWeight$,
    furiganaStyle$,
    hideFurigana$,
    hideSpoilerImage$,
    multiplier$,
    autoScrollStopAtChapter$,
    pageColumns$,
    prioritizeReaderStyles$,
    secondDimensionMaxValue$,
    showFooterChapterCharacterCounter$,
    showFooterChapterPercentage$,
    textIndentation$,
    textMarginMode$,
    textMarginValue$,
    theme$,
    trackerAutostartTime$,
    verticalMode$,
    writingMode$,
    viewMode$,
    selectionToBookmarkEnabled$,
    lineHeight$,
    autoReplication$,
    skipKeyDownListener$,
    replicationSaveBehavior$,
    cacheStorageData$,
    confirmClose$,
    verticalCustomReadingPosition$,
    horizontalCustomReadingPosition$,
    customReadingPointEnabled$,
    statisticsEnabled$,
    openTrackerOnCompletion$,
    addCharactersOnCompletion$,
    statisticsMergeMode$,
    manualBookmark$,
    customThemes$,
    overwriteBookCompletion$,
    startDayHoursForTracker$,
    readingGoalsMergeMode$,
    pauseTrackerOnCustomPointChange$,
    hideSpoilerImageMode$,
    showCharacterCounter$,
    showPercentage$,
    enableVerticalFontKerning$,
    enableFontVPAL$,
    verticalTextOrientation$,
    ttsPositions$,
    ttsStartStrategy$,
    ttsToggleRequest$,
    highlightSidebarOpen$
  } from '$lib/data/store';
  import BookCompletionConfetti from '$lib/components/book-reader/book-completion-confetti/book-completion-confetti.svelte';
  import BookReaderHeader from '$lib/components/book-reader/book-reader-header.svelte';
  import { goBack } from '$lib/functions/back-nav';
  import BookTextEditorDialog from '$lib/components/book-reader/book-text-editor-dialog.svelte';
  import PdfOcrBanner from '$lib/components/book-reader/pdf-ocr-banner.svelte';
  import OcrDoneBanner from '$lib/components/book-reader/ocr-done-banner.svelte';
  import PdfPageContextMenu from '$lib/components/book-reader/pdf-page-context-menu.svelte';
  import KeyboardShortcutsHelp from '$lib/components/book-reader/keyboard-shortcuts-help.svelte';
  import BookImageZoom from '$lib/components/book-reader/book-image-zoom.svelte';
  import WrFootnotePopup from '$lib/components/book-reader/wr-footnote-popup.svelte';
  import ComicTranslateBanner from '$lib/components/book-reader/comic-translate-banner.svelte';
  import ComicOverlay from '$lib/components/book-reader/comic-overlay.svelte';
  import { isScannedPdf } from '$lib/functions/file-loaders/pdf/pdf-ocr-runner';
  import { hasCorrectableText } from '$lib/functions/file-loaders/pdf/ocr-correct-job';
  import { hasIndexableText, isComicBook } from '$lib/data/ai/has-indexable-text';
  import HighlightContextMenu from '$lib/components/book-reader/book-highlight/highlight-context-menu.svelte';
  import HighlightMemoDialog from '$lib/components/book-reader/book-highlight/highlight-memo-dialog.svelte';
  import HighlightMemoCard from '$lib/components/book-reader/book-highlight/highlight-memo-card.svelte';
  import HighlightSidebar from '$lib/components/book-reader/book-highlight/highlight-sidebar.svelte';
  // Lazy-load the AI drawer module on first open. ~300 lines of Svelte
  // template + downstream markdown/highlight deps; users who never open
  // the AI panel never pay the parse cost on cold start.
  import type AiReaderDrawerComponent from '$lib/components/ai/ai-reader-drawer.svelte';
  let AiReaderDrawer: typeof AiReaderDrawerComponent | null = null;
  async function loadAiDrawer() {
    if (!AiReaderDrawer) {
      AiReaderDrawer = (await import('$lib/components/ai/ai-reader-drawer.svelte')).default;
    }
  }
  // Same lazy-load reasoning as the AI drawer: the TTS panel drags in the
  // preset catalogue and the kokoro/edge voice tables, none of which a reader
  // who never opens settings should parse on cold start.
  import type ReaderSettingsDrawerComponent from '$lib/components/book-reader/reader-settings-drawer.svelte';
  let ReaderSettingsDrawer: typeof ReaderSettingsDrawerComponent | null = null;
  async function loadReaderSettingsDrawer() {
    if (!ReaderSettingsDrawer) {
      ReaderSettingsDrawer = (
        await import('$lib/components/book-reader/reader-settings-drawer.svelte')
      ).default;
    }
  }
  import DictPopup from '$lib/components/dict/dict-popup.svelte';
  import { extractSentence } from '$lib/data/ai/gloss';
  import {
    highlights$ as hlStore$,
    initHighlightManager,
    disposeHighlightManager,
    addHighlight as addHl,
    updateHighlight as updateHl,
    removeHighlight as removeHl
  } from '$lib/components/book-reader/book-highlight/highlight-manager';
  import {
    rangeToOffsets,
    renderHighlights,
    scrollToHighlight,
    getHighlightIdFromElement
  } from '$lib/components/book-reader/book-highlight/highlight-renderer';
  import type { BooksDbHighlight, HighlightSlot } from '$lib/data/database/books-db/versions/books-db';
  import {
    readerImageGalleryPictures$,
    toggleImageGalleryPictureSpoiler$,
    updateImageGalleryPictureSpoilers$
  } from '$lib/components/book-reader/book-reader-image-gallery/book-reader-image-gallery';
  import type BookReaderImageGalleryComponent from '$lib/components/book-reader/book-reader-image-gallery/book-reader-image-gallery.svelte';
  let BookReaderImageGallery: typeof BookReaderImageGalleryComponent | null = null;
  async function loadImageGallery() {
    if (!BookReaderImageGallery) {
      BookReaderImageGallery = (
        await import('$lib/components/book-reader/book-reader-image-gallery/book-reader-image-gallery.svelte')
      ).default;
    }
  }
  import {
    getDefaultStatistic,
    isTrackerMenuOpen$,
    isTrackerPaused$
  } from '$lib/components/book-reader/book-reading-tracker/book-reading-tracker';
  // 874 lines of template + stats logic — the heaviest single component
  // gated behind the statistics-enabled toggle. We still want to load it
  // as soon as a stats-tracked book is opened, but doing it asynchronously
  // means initial parse / hydration of the page doesn't block on it.
  import type BookReadingTrackerComponent from '$lib/components/book-reader/book-reading-tracker/book-reading-tracker.svelte';
  let BookReadingTracker: typeof BookReadingTrackerComponent | null = null;
  async function loadReadingTracker() {
    if (!BookReadingTracker) {
      BookReadingTracker = (
        await import('$lib/components/book-reader/book-reading-tracker/book-reading-tracker.svelte')
      ).default;
    }
  }
  import {
    getChapterData,
    nextChapter$,
    sectionList$,
    sectionProgress$,
    tocIsOpen$,
    type SectionWithProgress
  } from '$lib/components/book-reader/book-toc/book-toc';
  import BookToc from '$lib/components/book-reader/book-toc/book-toc.svelte';
  import ConfirmDialog from '$lib/components/confirm-dialog.svelte';
  import NumberDialog from '$lib/components/number-dialog.svelte';
  import BookSearchDialog from '$lib/components/book-reader/book-search-dialog.svelte';
  import { extractQuoteBlocks } from '$lib/functions/random-quote-loader';
  import type { QuoteBlock } from '$lib/functions/random-quote';
  import { mergeEntries } from '$lib/components/merged-header-icon/merged-entries';
  import { preFilteredTitlesForStatistics$ } from '$lib/components/statistics/statistics-types';
  import {
    currentDbVersion,
    type BooksDbBookData,
    type BooksDbBookmarkData,
    type BooksDbStatistic
  } from '$lib/data/database/books-db/versions/books-db';
  import { dialogManager } from '$lib/data/dialog-manager';
  import { isTauri, pagePath } from '$lib/data/env';
  import { DB_VERSION, PAGE_CHANGE, SKIPKEYLISTENER, SYNCED } from '$lib/data/events';
  import { fullscreenManager } from '$lib/data/fullscreen-manager';
  import { logger } from '$lib/data/logger';
  import { MergeMode } from '$lib/data/merge-mode';
  import { getStorageHandler } from '$lib/data/storage/storage-handler-factory';
  import { BaseStorageHandler } from '$lib/data/storage/handler/base-handler';
  import type { BrowserStorageHandler } from '$lib/data/storage/handler/browser-handler';
  import {
    InternalStorageSources,
    StorageDataType,
    StorageKey
  } from '$lib/data/storage/storage-types';
  import { storageSource$ } from '$lib/data/storage/storage-view';
  import { availableThemes } from '$lib/data/theme-option';
  import { ViewMode } from '$lib/data/view-mode';
  import loadBookData from '$lib/functions/book-data-loader/load-book-data';
  import { elementForCharIndex } from '$lib/components/book-reader/char-index-locator';
  import {
    addPlaybackCharacters,
    setPlaybackMode
  } from '$lib/components/book-reader/playback-progress';
  import { detectLanguage } from '$lib/functions/file-loaders/detect-language';
  import { ttsIndexToCalculatorIndex } from '$lib/components/book-reader/tts-calculator-index';
  import {
    formatTextSource,
    getEditableTextFormat,
    recoverTextSource,
    type EditableTextFormat
  } from '$lib/functions/file-loaders/text-source';
  import {
    STAGE_LABELS,
    type LoadProgress
  } from '$lib/functions/book-data-loader/load-progress';
  import { Subject } from 'rxjs';
  import { formatPageTitle } from '$lib/functions/format-page-title';
  import { attachReaderZoom } from '$lib/functions/reader-zoom';
  import { iffBrowser } from '$lib/functions/rxjs/iff-browser';
  import {
    AutoReplicationType,
    ReplicationSaveBehavior
  } from '$lib/functions/replication/replication-options';
  import { replicateData } from '$lib/functions/replication/replicator';
  import { readableToObservable } from '$lib/functions/rxjs/readable-to-observable';
  import { reduceToEmptyString } from '$lib/functions/rxjs/reduce-to-empty-string';
  import { takeWhenBrowser } from '$lib/functions/rxjs/take-when-browser';
  import { tapDom } from '$lib/functions/rxjs/tap-dom';
  import { multiClickHandler } from '$lib/functions/multi-click-handler';
  import {
    executeReplicate$,
    type ReplicationContext
  } from '$lib/functions/replication/replication-progress';
  import { getDateKey } from '$lib/functions/statistic-util';
  import { clickOutside } from '$lib/functions/use-click-outside';
  import {
    convertRemToPixels,
    activateOnKeyup,
    isMobile$,
    limitToRange,
    getWeightedAverage
  } from '$lib/functions/utils';
  import { onKeydownReader } from './on-keydown-reader';
  import { isTypingTarget } from '$lib/functions/is-typing-target';
  import { onDestroy, onMount, tick } from 'svelte';
  import Fa from 'svelte-fa';
  import {
    clearRange,
    getParagraphToPoint,
    getRangeForUserSelection,
    getReferencePoints,
    pulseElement
  } from '$lib/functions/range-util';
  import { t, tImmediate } from '$lib/i18n';

  let showSpinner = true;
  let loadProgress: LoadProgress = { stage: 'idle', pct: 0 };
  const loadProgress$ = new Subject<LoadProgress>();
  loadProgress$.subscribe((p) => (loadProgress = p));
  let showHeader = false;
  let headerEnterTimer: ReturnType<typeof setTimeout> | undefined;
  let isBookmarkScreen = false;
  let showFooter = true;
  let exploredCharCount = 0;
  let bookCharCount = 0;
  let autoScroller: AutoScroller | undefined;
  let autoReader: AutoReader | undefined;
  let bookmarkManager: BookmarkManager | undefined;
  let pageManager: PageManager | undefined;
  let bookmarkData: Promise<BooksDbBookmarkData | undefined> = Promise.resolve(undefined);
  let customReadingPointTop = -2;
  let customReadingPointLeft = -2;
  let customReadingPoint = $verticalMode$
    ? $verticalCustomReadingPosition$
    : $horizontalCustomReadingPosition$;
  let customReadingPointScrollOffset = 0;
  let customReadingPointRange: Range | undefined;
  let lastSelectedRange: Range | undefined;
  let lastSelectedRangeWasEmpty = true;
  let isSelectingCustomReadingPoint = false;
  let showCustomReadingPoint = false;
  let localStorageHandler: BrowserStorageHandler;
  let dataToReplicate: StorageDataType[] = [];
  let dataToReplicateQueue: StorageDataType[] = [];
  let externalStorageHandler: BaseStorageHandler | undefined;
  let externalStorageErrors = 0;
  let isReplicating = false;
  let storedExploredCharacter = 0;
  let hasBookmarkData = false;
  let blockDataUpdates = false;
  let trackerElm: BookReadingTrackerComponent;
  // Kick off the lazy tracker load as soon as the reader confirms stats
  // tracking is enabled. Page hydration finishes first; the tracker arrives
  // a tick later without blocking initial render.
  $: if (browser && $statisticsEnabled$ && !BookReadingTracker) {
    loadReadingTracker();
  }
  let showTrackerIcon = false;
  let wasTrackerPaused = true;
  /**
   * The reader deliberately switched tracking off during this session.
   *
   * `wasTrackerPaused` cannot answer that: it starts `true` simply because
   * nothing has started the tracker yet, so treating it as a decision would
   * block playback from ever starting the clock.
   */
  let userPausedTracking = false;
  let frozenPosition = -1;
  let skipFirstFreezeChange = false;
  let bookCompleted = false;
  let confettiWidthModifier = 36;
  let confettiMaxRuns = 0;
  let showReaderImageGallery = false;
  let dismissDialogs = true;
  let hlMenuVisible = false;
  let hlMenuX = 0;
  let hlMenuY = 0;
  let hlMenuMode: 'create' | 'edit' = 'create';
  let hlEditTarget: BooksDbHighlight | undefined;
  let hlMemoDialogOpen = false;
  let hlMemoText = '';
  let hlMemoSelectedText = '';
  let hlMemoTags: string[] = [];
  let aiDrawerOpen = false;
  let aiInitialInput = '';
  let settingsDrawerOpen = false;
  /** Set when a comic translation job with renderable output is found — the
   * overlay shows it, so the "open translation workbench" banner would be
   * redundant. */
  let comicHasTranslation = false;
  // The OCR / translate banners float over the page, so while one is up the
  // reader gives up the strip down to its bottom edge — the same path as a
  // window resize. Floating alone they covered the top of page 1 (a comic's
  // title, a scan's first lines). Horizontal continuous keeps its height: it
  // just starts lower and scrolls on; vertical text's height is its line length.
  // borderBoxSize, not offsetHeight: Svelte 4 measures offsetHeight with an
  // injected about:blank iframe; this one uses a ResizeObserver.
  let bannerStackSize: readonly ResizeObserverSize[] | undefined;
  $: bannerStackHeight = bannerStackSize?.[0]?.blockSize ?? 0;
  /** `.reader-banners`' top, below the 2.5rem header slot. */
  const BANNER_TOP_REM = 3.1;
  $: bannerReserve = bannerStackHeight
    ? Math.round(bannerStackHeight + convertRemToPixels(window, BANNER_TOP_REM + 0.5 - 2))
    : 0;
  let bookTextEditorOpen = false;
  let bookTextEditorSaving = false;
  let bookTextEditorSource = '';
  let bookTextEditorOriginal: string | undefined;
  let bookTextEditorRecovered = false;
  let bookTextEditorFormat: EditableTextFormat = 'markdown';
  let dictPopupOpen = false;
  // The lookup card's backdrop eats clicks, but shortcuts still open these
  // panels behind it — the card then hung over the full-screen gallery.
  // Edge-triggered: a lookup made while a panel is already up stays open.
  $: otherPanelOpen =
    showReaderImageGallery || settingsDrawerOpen || aiDrawerOpen || $highlightSidebarOpen$ || $tocIsOpen$;
  $: if (otherPanelOpen) dictPopupOpen = false;
  let dictPopupWord = '';
  let dictPopupSentence = '';
  let dictPopupX = 0;
  let dictPopupY = 0;
  let hlPendingColor: HighlightSlot = '1';
  let hlPendingRange: Range | undefined;
  let syncedResolver: () => void;

  const syncedPromise = new Promise<void>((resolver) => {
    syncedResolver = resolver;
  });
  const queuedReaderImageGalleryPictures = new Map<string, boolean>();
  const fontFeatureSettings = [
    $enableVerticalFontKerning$ && '"vkrn"',
    $enableFontVPAL$ && '"vpal"'
  ]
    .filter((f) => !!f && $verticalMode$)
    .join(', ');
  const verticalTextOrientation = $verticalMode$ ? $verticalTextOrientation$ : '';

  const bookId$ = iffBrowser(() => readableToObservable(page)).pipe(
    map((pageObj) => Number(pageObj.url.searchParams.get('id'))),
    shareReplay({ refCount: true, bufferSize: 1 })
  );

  const rawBookData$ = bookId$.pipe(
    switchMap((id) => {
      loadProgress$.next({ stage: 'db-fetch', pct: 5 });
      const loadPromise = (async () => {
        let bookData: BooksDbBookData | undefined;

        try {
          localStorageHandler = getStorageHandler(
          window,
          StorageKey.BROWSER,
          undefined,
          true,
          $cacheStorageData$,
          $replicationSaveBehavior$,
          $statisticsMergeMode$,
          $readingGoalsMergeMode$
        );

        localStorageHandler.startContext({ id, title: '' });
        bookData = await localStorageHandler.getBook();

        if (!bookData) {
          return bookData;
        }
        // Baseline for the storage-pull stage; the external disk extraction
        // (saveExternalLastRead → storageHandler.getBook) advances this from
        // 10% onward via its onProgress callback.
        loadProgress$.next({ stage: 'storage-pull', pct: 10 });

        const currentContext = {
          id: bookData.id,
          title: bookData.title,
          imagePath: bookData.coverImage
        };

        localStorageHandler.startContext(currentContext);

        if (bookData.storageSource) {
          externalStorageHandler = await getStorageHandlerByName(bookData.storageSource, true);
        } else if ($autoReplication$ !== AutoReplicationType.Off && isTauri()) {
          externalStorageHandler = await getStorageHandlerByName(
            InternalStorageSources.INTERNAL_TAURI_FS
          );
        }

        bookData.lastBookOpen = new Date().getTime();

        await localStorageHandler.updateLastRead(bookData);

        await syncDownData(externalStorageHandler, currentContext);

        if (!$statisticsEnabled$) {
          const wasNew = (
            await database.setFirstBookRead(currentContext.title, $startDayHoursForTracker$)
          )[1];

          if (wasNew) {
            scheduleReplication(StorageDataType.STATISTICS);
          }
        }

        let lastPullUpdate = 0;
        let lastPullPct = 10;
        bookData = await saveExternalLastRead(externalStorageHandler, bookData, (done, total) => {
          // Map the disk extraction progress into the reader's storage-pull
          // stage (10% → 50%): the external pull is the slow step for big
          // books, and without this it sits frozen on 10% for tens of seconds.
          // A fast 100MB zip can fire hundreds of per-entry callbacks in a
          // blink — throttle to ~150ms so the bar visibly advances, and force
          // the final 50% so the stage doesn't stall just under the boundary.
          const pct = 10 + Math.round((done / Math.max(1, total)) * 40);
          const now = Date.now();
          if (pct === 50 || now - lastPullUpdate > 150) {
            lastPullUpdate = now;
            lastPullPct = pct;
            loadProgress$.next({ stage: 'storage-pull', pct });
          } else if (pct > lastPullPct) {
            lastPullPct = pct;
          }
        });
        if (lastPullPct < 50) {
          loadProgress$.next({ stage: 'storage-pull', pct: 50 });
        }

        // The detected fallback is applied reactively below — at this point
        // the content is not rendered yet, so there is nothing to detect from.
        if (bookData.language) {
          document.documentElement.lang = bookData.language;
        }
      } catch (error: any) {
        const message = tImmediate('errors.loadBook', { detail: error.message });

        logger.warn(message);

        dialogManager.dialogs$.next([
          {
            component: MessageDialog,
            props: {
              title: tImmediate('errors.loadTitle'),
              message
            }
          }
        ]);
        return undefined;
      } finally {
        syncedResolver();

        showSpinner = false;
      }

      if (externalStorageHandler) {
        externalStorageHandler.updateSettings(
          window,
          true,
          $replicationSaveBehavior$,
          $statisticsMergeMode$,
          $readingGoalsMergeMode$,
          $cacheStorageData$,
          false,
          bookData.storageSource || InternalStorageSources.INTERNAL_TAURI_FS
        );
      }

        return bookData;
      })();

      const timeoutPromise = new Promise<never>((_, reject) => {
        setTimeout(
          () => reject(new Error(tImmediate('errors.loadTimeout'))),
          60000
        );
      });

      return Promise.race([loadPromise, timeoutPromise]).catch((error: any) => {
        showSpinner = false;
        syncedResolver();

        dialogManager.dialogs$.next([
          {
            component: MessageDialog,
            props: {
              title: tImmediate('errors.loadTimeoutTitle'),
              message: error.message
            }
          }
        ]);

        return undefined;
      });
    }),
    share()
  );

  const leaveIfBookMissing$ = rawBookData$.pipe(
    tap((data) => {
      if (!data) {
        goto(`${pagePath}${mergeEntries.MANAGE.routeId}`);
      }
    }),
    reduceToEmptyString()
  );

  // `/b?pos=N` (the library's random-quote card) opens at character N instead
  // of the saved bookmark. It only stands in for the bookmark during the
  // initial scroll; whatever gets saved afterwards (auto-bookmark, manual) is
  // the real reading position as usual. Dropped from the URL once read so a
  // reload resumes from the saved bookmark.
  let pendingOpenPos = browser
    ? Number(new URL(window.location.href).searchParams.get('pos') ?? NaN)
    : NaN;

  /** The formatted book once it exists, for placing a highlight jump. */
  const formattedHtml$ = new BehaviorSubject<{ id: number; html: string } | undefined>(undefined);

  const initBookmarkData$ = rawBookData$.pipe(
    tap((rawBookData) => {
      if (!rawBookData) return;
      if (Number.isFinite(pendingOpenPos) && pendingOpenPos >= 0) {
        bookmarkData = Promise.resolve({
          dataId: rawBookData.id,
          exploredCharCount: pendingOpenPos,
          progress: 0,
          lastBookmarkModified: 0
        });
        pendingOpenPos = NaN;
        const url = new URL(window.location.href);
        url.searchParams.delete('pos');
        window.history.replaceState({}, '', url.toString());
        return;
      }
      bookmarkData = database.getBookmark(rawBookData.id);
      if (pendingScrollHlId) {
        // Open at the highlight (the notebook's 跳转), falling back to the
        // saved position if it can't be placed.
        const hlId = pendingScrollHlId;
        const saved = bookmarkData;
        bookmarkData = Promise.all([
          firstValueFrom(formattedHtml$.pipe(filter((f) => f?.id === rawBookData.id))),
          database.getHighlights(rawBookData.id)
        ]).then(([formatted, hls]) => {
          const hl = hls.find((h) => h.id === hlId);
          const root = new DOMParser().parseFromString(formatted!.html, 'text/html').body;
          const pos = hl && readerPosOfTextOffset(root, hl.startOffset);
          if (pos === undefined) return saved;
          return { dataId: rawBookData.id, exploredCharCount: pos, progress: 0, lastBookmarkModified: 0 };
        });
        const url = new URL(window.location.href);
        url.searchParams.delete('hl');
        window.history.replaceState({}, '', url.toString());
      }
    }),
    reduceToEmptyString()
  );

  const bookData$ = rawBookData$.pipe(
    switchMap((rawBookData) => {
      if (!rawBookData) return EMPTY;

      initHighlightManager(database, rawBookData.id, rawBookData.title);

      const isPaginated = $viewMode$ === ViewMode.Paginated;
      const cacheKey = `${rawBookData.id}|${isPaginated ? 'p' : 'c'}|${$hideSpoilerImageMode$}|${rawBookData.lastBookModified || 0}`;
      const cached = formattedBookCache.get(cacheKey);
      if (cached) {
        sectionList$.next(cached.sections);
        formattedHtml$.next({ id: rawBookData.id, html: cached.htmlContent });
        return of(cached);
      }

      return loadBookData(
        rawBookData,
        '.book-content',
        document,
        isPaginated,
        $hideSpoilerImageMode$,
        loadProgress$
      ).pipe(
        tap((data) => {
          formattedHtml$.next({ id: rawBookData.id, html: data.htmlContent });
          // Only keep the latest entry. evictFormattedBookCache revokes
          // the prior entry's blob URLs as it clears — safe now because
          // formatBookDataHtml hands URL ownership to this cache instead
          // of revoking them on observable teardown.
          evictFormattedBookCache();
          formattedBookCache.set(cacheKey, data);
          sectionList$.next(data.sections);
        })
      );
    }),
    shareReplay({ refCount: true, bufferSize: 1 })
  );

  const resize$ = iffBrowser(() =>
    visualViewport ? fromEvent(visualViewport, 'resize') : of()
  ).pipe(share());

  const containerViewportWidth$ = resize$.pipe(
    startWith(0),
    map(() => visualViewport?.width || 0),
    takeWhenBrowser()
  );

  const containerViewportHeight$ = resize$.pipe(
    startWith(0),
    map(() => visualViewport?.height || 0),
    takeWhenBrowser()
  );

  const themeOption$ = theme$.pipe(
    map(
      (theme) =>
        $customThemes$[theme] || availableThemes.get(theme) || availableThemes.get('sage-green-theme') || availableThemes.get('light-theme')
    ),
    filter((o): o is NonNullable<typeof o> => !!o),
    takeWhenBrowser()
  );

  const backgroundColor$ = themeOption$.pipe(map((o) => o.backgroundColor));

  const collectReaderImageGallerySpoilerToggles$ = toggleImageGalleryPictureSpoiler$.pipe(
    tap((readerImageGalleryPicture) => {
      queuedReaderImageGalleryPictures.set(
        readerImageGalleryPicture.url,
        readerImageGalleryPicture.unspoilered
      );

      updateImageGalleryPictureSpoilers$.next();
    }),
    reduceToEmptyString()
  );

  const handleUpdateImageGalleryPictureSpoilers$ = updateImageGalleryPictureSpoilers$.pipe(
    debounceTime(250),
    tap(() => {
      $readerImageGalleryPictures$ = $readerImageGalleryPictures$.map((galleryPicture) => {
        const picture = galleryPicture;

        if (queuedReaderImageGalleryPictures.has(picture.url)) {
          picture.unspoilered = queuedReaderImageGalleryPictures.get(picture.url)!;
        }

        return picture;
      });

      queuedReaderImageGalleryPictures.clear();
    }),
    reduceToEmptyString()
  );

  const backgroundStyleName = 'background-color';
  const setBackgroundColor$ = backgroundColor$.pipe(
    tapDom(
      () => document.body,
      (backgroundColor, body) => body.style.setProperty(backgroundStyleName, backgroundColor),
      (body) => body.style.removeProperty(backgroundStyleName)
    ),
    reduceToEmptyString(),
    takeWhenBrowser()
  );

  const writingModeStyleName = 'writing-mode';
  const setWritingMode$ = writingMode$.pipe(
    tapDom(
      () => document.documentElement,
      (writingMode, documentElement) =>
        documentElement.style.setProperty(writingModeStyleName, writingMode),
      (documentElement) => documentElement.style.removeProperty(writingModeStyleName)
    ),
    reduceToEmptyString(),
    takeWhenBrowser()
  );

  const sectionData$ = iffBrowser(() => sectionProgress$).pipe(
    map((sectionProgress) => [...sectionProgress.values()])
  );

  const textSelector$ = iffBrowser(() => fromEvent(document, 'selectionchange')).pipe(
    debounceTime(200),
    tap(() => {
      const currentSelected = window.getSelection()?.toString() || '';

      if (!currentSelected && lastSelectedRangeWasEmpty) {
        lastSelectedRange = undefined;
      } else if (currentSelected) {
        lastSelectedRange = window.getSelection()?.getRangeAt(0);
        lastSelectedRangeWasEmpty = false;
      } else {
        lastSelectedRangeWasEmpty = true;
      }
    }),
    reduceToEmptyString()
  );

  const replicator$ = executeReplicate$.pipe(
    auditTime(60000),
    switchMap(() => executeReplication()),
    reduceToEmptyString()
  );

  const autoStartTracker$ = iffBrowser(() =>
    $statisticsEnabled$ && $trackerAutostartTime$ > 0 ? fromEvent(document, PAGE_CHANGE) : NEVER
  ).pipe(
    debounceTime($trackerAutostartTime$ * 1000),
    take(1),
    tap(() => {
      wasTrackerPaused = false;
      isTrackerPaused$.next(wasTrackerPaused);
    }),
    reduceToEmptyString()
  );

  let hlRafId = 0;
  let pendingScrollHlId = browser
    ? Number(new URL(window.location.href).searchParams.get('hl')) || 0
    : 0;

  function scheduleHighlightRender(highlights: BooksDbHighlight[]) {
    cancelAnimationFrame(hlRafId);
    hlRafId = requestAnimationFrame(function retry() {
      const el = getBookContentEl();
      if (el) {
        renderHighlights(el, highlights);
        // Positioning is the bookmark restore's job (see initBookmarkData$);
        // this only points the eye at it once the marks exist.
        if (pendingScrollHlId) {
          const marks = el.querySelectorAll(`mark[data-hl-id="${pendingScrollHlId}"]`);
          if (marks.length) {
            pendingScrollHlId = 0;
            marks.forEach((m) => m.classList.add('hl-flash'));
            setTimeout(() => marks.forEach((m) => m.classList.remove('hl-flash')), 2400);
          }
        }
      } else {
        hlRafId = requestAnimationFrame(retry);
      }
    });
  }

  // Also re-run on the paginated reader's contentChange (forwarded only from
  // it): each section load replaces the DOM and drops the marks.
  $: scheduleHighlightRender($hlStore$);

  /**
   * Stop playback for something that may move the reader elsewhere.
   *
   * A paused typewriter keeps everything past its frontier hidden, so landing
   * past it showed a blank page. The stop still records the cursor first, so
   * closing the TOC without going anywhere resumes exactly as before — the
   * start rule re-hides from the cursor while it is on screen.
   */
  function stopPlaybackForJump() {
    autoScroller?.off();
    autoReader?.off();
    autoScroller?.markContentChanged?.();
  }

  $: if ($highlightSidebarOpen$) stopPlaybackForJump();

  $: if ($tocIsOpen$) stopPlaybackForJump();

  // Throttle the explored-char PAGE_CHANGE dispatch. exploredCharCount is
  // bumped per-character during typewriter/scroll, and a synchronous
  // CustomEvent per change allocates + fans out to every fromEvent(PAGE_CHANGE)
  // subscriber (~60/s). No consumer reads the event's detail — they all treat
  // it as a "position changed" signal with their own debounce/throttle — so
  // emitting at most once per 150ms is safe.
  const exploredPageChange$ = new Subject<number>();
  exploredPageChange$.pipe(debounceTime(150)).subscribe((explored) => {
    document.dispatchEvent(
      new CustomEvent(PAGE_CHANGE, { detail: { exploredCharCount: explored } })
    );
  });

  $: if (browser && bookCharCount) {
    exploredPageChange$.next(exploredCharCount);
  }

  $: if (browser) {
    document.dispatchEvent(new CustomEvent(PAGE_CHANGE, { detail: { bookCharCount } }));
  }

  $: if (showCustomReadingPoint) {
    pauseTracker();

    pulseElement(customReadingPointRange?.endContainer?.parentElement, 'add', 1);

    fromEvent(document, 'click')
      .pipe(skip(1), take(1))
      .subscribe(() => {
        showCustomReadingPoint = false;
        pulseElement(customReadingPointRange?.endContainer?.parentElement, 'remove', 1);
        restartTrackerAfterCharacterChangeOrTime(1);
      });
  }

  $: if (frozenPosition !== -1 && exploredCharCount >= frozenPosition) {
    if (skipFirstFreezeChange) {
      skipFirstFreezeChange = false;
    } else {
      frozenPosition = -1;
    }
  }

  $: isPaginated = $viewMode$ === ViewMode.Paginated;

  /** Image books (PDF / CBZ page images) zoom by scaling the page image, text
   *  books by font size. One flag drives both the zoom widget and Ctrl+wheel so
   *  the two can't disagree about which a book is. */
  $: imageZoomMode =
    !!$rawBookData$ &&
    !isPaginated &&
    /pdf-page-img|cbz-img/.test($rawBookData$.elementHtml || '');

  // --- TTS position memory ---
  let currentSectionIndex = 0;
  let sectionStartCharCount = 0;
  const ttsHighlighter = new TtsHighlighter();

  /**
   * The language the reader actually works with.
   *
   * `bookData.language` is empty for everything imported before the loaders
   * started keeping it — and, until this release, for every book stored on the
   * filesystem, because the field was simply missing from the list of things
   * written into `bookdata_*.zip`. An empty language means the TTS engine keeps
   * its `zh-CN` default and picks the Chinese voice slot, which is how an
   * English book ends up read aloud with every number in Chinese.
   *
   * Guessing from the rendered text costs one scan of the first 2000
   * characters and needs no re-import, so an existing library is fixed the
   * next time each book is opened.
   */
  $: effectiveLanguage =
    $bookData$?.language ||
    ($rawBookData$?.elementHtml ? detectLanguage(stripTags($rawBookData$.elementHtml)) : undefined);

  /**
   * Books whose unit of reading is a page, not a character: scanned PDFs and
   * comics. The tracker counts pages dwelt on for these, which is the only
   * meaningful measure when the content is images.
   *
   * Comics were excluded by a `pdf-page-` prefix check even though cbz/cbr
   * number their sections `cbz-page-N`, so a comic got neither a sensible
   * character count nor a page count.
   */
  function isPagedBook(data: { sections?: { reference?: string }[] } | undefined): boolean {
    const ref = data?.sections?.[0]?.reference || '';
    return ref.startsWith('pdf-page-') || ref.startsWith('cbz-page-');
  }

  /** Enough to keep tag names out of the Latin-letter count. */
  function stripTags(html: string): string {
    return html.slice(0, 20000).replace(/<[^>]*>/g, ' ');
  }

  $: if (browser && effectiveLanguage) {
    document.documentElement.lang = effectiveLanguage;
  }

  $: ttsSeekCharCount = Math.max(0, exploredCharCount - sectionStartCharCount);

  /**
   * Where playback last stopped — the voice's sentence or the typewriter's
   * frontier — as an extractText() index into the reader's content. Both
   * engines start from it while it is still on screen (resolvePlaybackStart).
   *
   * Persisted per book, so a reopened book carries on from the same sentence.
   * The view mode is part of it: continuous indexes the whole book, paginated
   * one section. A function, not a `$:`, because a stop and the start right
   * after it run in the same tick.
   */
  function playbackCursor(): number | undefined {
    const id = getBookIdSync();
    const saved = id ? $ttsPositions$[String(id)] : undefined;
    if (!saved || typeof saved.index !== 'number') return undefined;
    if (saved.section !== currentSectionIndex || saved.paginated !== isPaginated) return undefined;
    return saved.index;
  }

  function rememberPlaybackCursor(index: number | null | undefined) {
    const id = getBookIdSync();
    if (!id || index == null) return;
    $ttsPositions$ = {
      ...$ttsPositions$,
      [String(id)]: { section: currentSectionIndex, index, paginated: isPaginated }
    };
  }

  function forgetPlaybackCursor() {
    const id = getBookIdSync();
    if (!id) return;
    const next = { ...$ttsPositions$ };
    delete next[String(id)];
    $ttsPositions$ = next;
  }

  let ttsWiredReader: AutoReader | undefined;
  /** When >=0, TTS hit a section end and we're waiting for currentSectionIndex
   * to reach this value before re-preparing + resuming reading. */
  let ttsAwaitingSection = -1;
  /** Chapter the voice finished a section in — paginated 章止 stops at the
   *  section boundary that opens a new one. */
  let ttsChapterAtSectionEnd = -1;
  /** Text-less sections skipped in a row by auto-continue; see onEnd. */
  let ttsEmptySkips = 0;
  const TTS_MAX_EMPTY_SKIPS = 8;
  /** on() called by auto-continue rather than by the user. */
  let ttsAutoResuming = false;
  let ttsSpokeInRun = false;

  // Outside the `$:` block that calls it: assigning ttsAutoResuming in there
  // makes Svelte see a reactive cycle through autoReader.
  function resumeTtsAfterAdvance() {
    ttsAutoResuming = true;
    try {
      autoReader?.on();
    } finally {
      ttsAutoResuming = false;
    }
  }

  /**
   * Playback handover between the typewriter and the voice, through the one
   * playback cursor: each engine records where it stopped, and either one
   * starts from there while it is on screen.
   *
   * Only a genuine stop counts. Starting the voice turns the typewriter off as
   * a side effect (and runs revealAll() first, so its frontier is at the end
   * of the section by then) — recording that would point the cursor at the
   * wrong place. Hence the `!other.isRunning` guard, and the latches: both
   * subjects are BehaviorSubjects that replay their current value to a new
   * subscriber, so without one the initial `false` reads as a stop that never
   * happened — which is how a reload used to overwrite the saved position
   * with the first sentence of the book.
   */
  let ttsWasOn = false;
  let scrollerWasOn = false;
  let scrollerWiredHandoff: AutoScroller | undefined;

  $: if (autoScroller && autoScroller !== scrollerWiredHandoff && browser) {
    scrollerWiredHandoff = autoScroller;
    const scroller = autoScroller;
    scroller.wasAutoScrollerEnabled$.subscribe((on) => {
      const started = !scrollerWasOn && on;
      const paused = scrollerWasOn && !on;
      scrollerWasOn = on;
      if (started) {
        // Exclusive in this direction too. Only starting the voice used to stop
        // the typewriter, so pressing play on the typewriter mid-sentence left
        // the voice reading text the typewriter had just hidden. Its stop
        // records the sentence as the cursor.
        if (autoReader?.wasReaderEnabled$.getValue()) autoReader.off();
        // Every start passes through here, FAB or Space, and before the
        // typewriter resolves its own start — so this is where it gets the
        // same start rule as the voice. Exact index, no sentence snap: the
        // frontier it stopped at is a character, and re-typing half a sentence
        // is not a resume.
        const start = resolvePlaybackStart($ttsStartStrategy$, playbackCursor());
        const position = start && positionOfIndex(start.index);
        if (position) scroller.revealFromPositionLater?.(position.node, position.offset);
        // From the screen: drop whatever an earlier run left hidden, so the
        // typewriter re-walks from what the reader is looking at.
        else scroller.markContentChanged?.();
        return;
      }
      if (!paused || autoReader?.wasReaderEnabled$.getValue()) return;
      const position = scroller.frontierPosition?.();
      if (position) rememberPlaybackCursor(indexOfPosition(position.node, position.offset));
    });
  }

  $: if (autoReader && autoReader !== ttsWiredReader && browser) {
    ttsWiredReader = autoReader;
    autoReader.onBoundary = (charIndex) => {
      // Update the current-sentence visual highlight (CSS Custom Highlight
      // API, no DOM mutation). Works in both view modes.
      const sentence = autoReader?.getCurrentSentence?.();
      if (sentence) {
        ttsHighlighter.setRange(sentence.globalStart, sentence.globalEnd);
        // Engines report boundaries many times per sentence; count each
        // sentence once, when it first becomes the spoken one.
        if (sentence.globalStart !== lastCountedSentenceStart) {
          lastCountedSentenceStart = sentence.globalStart;
          addPlaybackCharacters(sentence.text);
        }
      }

      if (typeof charIndex === 'number') {
        if (isPaginated) {
          // Auto-page-flip: whatever the TTS engine is about to speak should
          // be on-screen. charIndex is a section-local offset into
          // extractText()'s raw string; the paginated calculator counts a
          // different set of nodes entirely. The translation walks the DOM
          // rather than the string because the difference is node-level —
          // furigana and hidden subtrees — not just which characters count.
          // See tts-calculator-index.ts.
          const el = document.querySelector('.book-content') as HTMLElement | null;
          const calcLocal = el ? ttsIndexToCalculatorIndex(el, charIndex) : charIndex;
          pageManager?.ensureCharVisible?.(calcLocal + sectionStartCharCount);
        } else {
          // Continuous mode: the text stays fully visible and only the
          // sentence highlight tracks the voice.
          //
          // TTS used to drive the typewriter's char-by-char reveal from this
          // same callback, and it could never line up: neither engine reports
          // where the voice actually is. Web Speech fires per *word*, and the
          // blob engines fire every 2% of audio duration and derive the index
          // as `sentenceLength * elapsedFraction` — a straight line through
          // speech that is anything but linear (pauses, punctuation, numbers).
          // Sentence boundaries are the one position both engines know
          // exactly, so that is the only thing we paint.
          if (sentence) followSpokenSentence(sentence.globalStart);
        }
      }
    };
    // Four call sites in BlobAutoReader report failures through onError and
    // nobody was listening, so every one of them ended the same way: the
    // engine calls off(), the FAB flips back, and the reader is left pressing
    // play at a button that refuses with no reason given. The common ones are
    // not exotic — a wrong Edge proxy (`tls handshake eof`), Kokoro not
    // downloaded yet, a bad key on a custom HTTP endpoint.
    // Web Speech only. Nothing installed speaks the book's language, so the
    // platform falls back to whatever it has — most visibly a Chinese voice
    // reading English numbers in Chinese, which looks like the app choosing
    // wrong rather than a missing voice pack.
    if ('onVoiceMissing' in autoReader) {
      (autoReader as { onVoiceMissing?: (lang: string) => void }).onVoiceMissing = (lang) => {
        dialogManager.dialogs$.next([
          {
            component: MessageDialog,
            props: {
              title: tImmediate('reader.voiceMissing.title'),
              message: tImmediate('reader.voiceMissing.body', { lang })
            }
          }
        ]);
      };
    }

    autoReader.onError = (message) => {
      dialogManager.dialogs$.next([
        {
          component: MessageDialog,
          props: {
            title: $t('reader.ttsFailed.title'),
            message: `${message}

${$t('reader.ttsFailed.hint')}`
          }
        }
      ]);
    };
    autoReader.onEnd = (nothingToRead = false) => {
      // A section with no text (cover, illustration page, comic) used to make
      // play a silent no-op that also stalled auto-continue. Skip past it —
      // 章止 included, see the resume below — and only say why nothing
      // happened when a long run of them ends it with nothing read since the
      // user pressed play: running into a blank back cover after the last
      // chapter is a normal ending, not an error.
      if (nothingToRead && !ttsAutoResuming) ttsSpokeInRun = false;
      const stopHere = () => {
        forgetPlaybackCursor();
        ttsEmptySkips = 0;
        if (nothingToRead && !ttsSpokeInRun) {
          dialogManager.dialogs$.next([
            {
              component: MessageDialog,
              props: {
                title: $t('reader.ttsNothingToRead.title'),
                message: $t('reader.ttsNothingToRead.body')
              }
            }
          ]);
        }
      };
      // ponytail: fixed cap so an all-image book doesn't flip to its last page;
      // make it smarter only if real books have longer runs of picture pages.
      if (nothingToRead && ++ttsEmptySkips > TTS_MAX_EMPTY_SKIPS) {
        stopHere();
        return;
      }
      const sectionAtEnd = currentSectionIndex;
      // Defer so the audio-end → off → onEnd chain settles before we touch
      // Svelte stores.
      setTimeout(() => {
        if (!pageManager || typeof pageManager.advanceToNextSection !== 'function') {
          stopHere();
          return;
        }
        // Must call as a method so `this` binds — otherwise the inner
        // `this.nextSection(...)` throws.
        const chapterAtEnd = $sectionData$?.length ? getChapterData($sectionData$)[1] : -1;
        const advanced = pageManager.advanceToNextSection();
        if (advanced) {
          ttsAwaitingSection = sectionAtEnd + 1;
          ttsChapterAtSectionEnd = chapterAtEnd;
        } else {
          stopHere();
        }
      }, 0);
    };
    autoReader.wasReaderEnabled$.subscribe((enabled) => {
      setPlaybackMode(enabled ? 'tts' : 'manual');
      if (enabled) {
        ttsEmptySkips = 0;
        ttsSpokeInRun = true;
        lastCountedSentenceStart = -1;
        const el = document.querySelector('.book-content') as HTMLElement | null;
        // Nothing to hide or reveal here any more — book-reader-continuous
        // already reveals everything and stops the typewriter when TTS turns
        // on, and this side used to immediately undo that by re-hiding.
        lastFollowedSentenceStart = -1;
        ttsFollowSuspendedUntil = 0;
        ttsHighlighter.prepare(el || undefined);
      } else {
        ttsHighlighter.clear();
      }
      const ttsStopped = ttsWasOn && !enabled;
      ttsWasOn = enabled;
      // Null past the last sentence, so finishing the book records nothing
      // and onEnd's forget stands.
      if (ttsStopped) rememberPlaybackCursor(autoReader?.getCurrentSentence?.()?.globalStart);
    });
  }

  /** Sentence whose characters were already counted into playback progress. */
  let lastCountedSentenceStart = -1;

  /** Sentence start we last scrolled to, so a 50-boundaries-per-sentence
   * engine doesn't re-scroll on every one of them. */
  let lastFollowedSentenceStart = -1;
  /** Manual scrolling wins: any real scroll gesture parks the auto-follow for
   * a while instead of fighting it back on the next boundary. */
  let ttsFollowSuspendedUntil = 0;

  const TTS_FOLLOW_SUSPEND_MS = 8000;

  function suspendTtsFollow() {
    ttsFollowSuspendedUntil = Date.now() + TTS_FOLLOW_SUSPEND_MS;
  }

  function followSpokenSentence(globalStart: number) {
    if (globalStart === lastFollowedSentenceStart) return;
    lastFollowedSentenceStart = globalStart;
    if (Date.now() < ttsFollowSuspendedUntil) return;
    scrollSentenceIntoView(globalStart);
  }

  function scrollSentenceIntoView(globalIdx: number) {
    if (typeof window === 'undefined') return;
    const root = document.querySelector('.book-content') as HTMLElement | null;
    if (!root) return;
    // Walk text nodes and find the one containing globalIdx, then scroll its
    // parent roughly to center. Deliberately a plain walk: the typewriter now
    // wraps only the one paragraph straddling its reveal frontier, so
    // indexing `.tw-c` spans would address the wrong character entirely (and
    // even when it wrapped the whole book it silently skipped newlines).
    // Shared with the highlighter's index space; see char-index-locator.ts
    // for what went wrong when this walk was inline here and diverged.
    const target = elementForCharIndex(root, globalIdx);
    if (target) {
      const rect = target.getBoundingClientRect();
      // Vertical text runs along x, right to left. Testing top/bottom there
      // was always true — every column spans most of the height — so each
      // sentence re-centred, alternately on its <p> and on a ruby inside it,
      // and the page (and the progress count) stepped a line forward and back.
      const vertical = getComputedStyle(root).writingMode.startsWith('vertical');
      const size = (vertical ? window.innerWidth : window.innerHeight) || 0;
      const [lead, trail] = vertical
        ? [size - rect.right, size - rect.left]
        : [rect.top, rect.bottom];
      if (lead < size * 0.2 || trail > size * 0.7) {
        target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }
  }

  // After the new section finishes rendering (currentSectionIndex catches up),
  // re-extract paragraphs and resume from paragraph 0.
  $: if (
    ttsAwaitingSection >= 0 &&
    currentSectionIndex >= ttsAwaitingSection &&
    autoReader
  ) {
    ttsAwaitingSection = -1;
    // Defer so DOM/innerHTML updates from the new section land before
    // extractText() runs.
    setTimeout(() => {
      // 章止 is about chapters that were read. Pressing play on a cover that
      // is a chapter of its own skips into chapter 1 and must keep going.
      if (
        $autoScrollStopAtChapter$ &&
        ttsSpokeInRun &&
        $sectionData$?.length &&
        getChapterData($sectionData$)[1] !== ttsChapterAtSectionEnd
      ) {
        return;
      }
      autoReader?.prepare();
      autoReader?.setPosition(0, 0);
      resumeTtsAfterAdvance();
    }, 300);
  }

  $: firstDimensionMargin =
    browser && $enableTapEdgeToFlip$ && isPaginated && $verticalMode$
      ? limitToRange(convertRemToPixels(window, 0.5), window.innerWidth, $firstDimensionMargin$)
      : ($firstDimensionMargin$ ?? 0);

  $: tapButtonHeight = `calc(100% - ${showHeader ? 5 : 4}rem)`;

  $: tapButtonTop = `${showHeader ? 3 : 2}rem`;

  /** Width of each edge tap zone. We tie it to the user-configured margin
   * so the zone naturally fills the no-text gap on either side of the
   * page — bigger margin → bigger hit area, no extra setting to tune.
   *
   * Horizontal reading: the side gap is `(viewport - secondDimensionMaxValue) / 2`
   * when a max content-width cap is set; if not, fall back to a discoverable
   * minimum (5rem ≈ a thumb's worth).
   * Vertical reading: `firstDimensionMargin` is literally the left/right
   * padding around the rotated text, so use it directly.
   */
  $: tapEdgeWidthPx = (() => {
    if (!browser) return 80;
    const min = convertRemToPixels(window, 5);
    if ($verticalMode$) {
      return Math.max(min, $firstDimensionMargin$ ?? 0);
    }
    const cap = $secondDimensionMaxValue$ ?? 0;
    const viewportW = $containerViewportWidth$ ?? window.innerWidth;
    if (!cap || cap >= viewportW) return min;
    return Math.max(min, Math.floor((viewportW - cap) / 2));
  })();

  $: tapEdgeWidth = `${tapEdgeWidthPx}px`;

  // Visual page-turn hint: a circular chevron button that fades in when
  // the cursor approaches either edge of the viewport. Pure UX
  // discoverability — the wider invisible tap-edge button under it
  // already handles the click, the floating chevron just tells the user
  // "yes, this side flips a page". Auto-hides 1.2s after the cursor
  // leaves the trigger zone, so the page stays visually clean while
  // reading.
  let leftHintVisible = false;
  let rightHintVisible = false;
  let edgeHintTimer: ReturnType<typeof setTimeout> | undefined;

  function onWindowPointerMove(ev: PointerEvent) {
    if (!isPaginated || !$enableTapEdgeToFlip$ || $skipKeyDownListener$) {
      leftHintVisible = false;
      rightHintVisible = false;
      return;
    }
    const w = window.innerWidth;
    // Trigger zone matches the tap-edge button: the hint shows whenever
    // the cursor is inside the zone that would actually flip the page on
    // click.
    const zone = tapEdgeWidthPx;
    leftHintVisible = ev.clientX < zone;
    rightHintVisible = ev.clientX > w - zone;
    clearTimeout(edgeHintTimer);
    if (leftHintVisible || rightHintVisible) {
      edgeHintTimer = setTimeout(() => {
        leftHintVisible = false;
        rightHintVisible = false;
      }, 1200);
    }
  }

  $: footerChapterProgress = getCurrentChapterProgress($sectionData$);

  let lastChapterIndexForAutoStop = -1;
  $: if ($sectionData$?.length && autoScroller) {
    const [, chapterIndex] = getChapterData($sectionData$);
    // 章止 holds for the voice too — in scroll mode its follow-scroll is what
    // carries the view across the chapter line.
    if (
      lastChapterIndexForAutoStop !== -1 &&
      chapterIndex !== lastChapterIndexForAutoStop &&
      $autoScrollStopAtChapter$
    ) {
      if (autoScroller.wasAutoScrollerEnabled$.getValue()) autoScroller.off();
      if (autoReader?.wasReaderEnabled$.getValue()) autoReader.off();
    }
    lastChapterIndexForAutoStop = chapterIndex;
  }

  $: upSyncEnabled =
    externalStorageHandler &&
    ($autoReplication$ === AutoReplicationType.Up || $autoReplication$ === AutoReplicationType.All);

  $: bookmarkData.then((data) => {
    hasBookmarkData = !!data;
    storedExploredCharacter = data?.exploredCharCount || 0;
  });

  /** Experimental Code - May be removed any time without warning */

  $: if (browser) {
    document.dispatchEvent(new CustomEvent(SKIPKEYLISTENER, { detail: $skipKeyDownListener$ }));
  }

  function handleGlobalContextMenu(ev: MouseEvent) {
    const target = ev.target as HTMLElement;
    if (!target.closest('.book-content')) return;
    // Page images (PDF scan pages, comic pages) own their own context menu —
    // the per-page OCR re-run. Highlights only apply to text, so skip the
    // highlight logic here and let PdfPageContextMenu handle the event. Between
    // the lines of an OCR'd page the press lands on its text layer instead.
    if (target.closest('img.pdf-page-img, img.book-page-image') || target.classList.contains('pdf-text-layer')) return;
    handleBookContentContextMenu(ev);
  }

  function handleGlobalClick(ev: MouseEvent) {
    const target = ev.target as HTMLElement;
    if (!target.closest('.book-content')) return;
    handleBookContentClick(ev);
  }

  // --- Memo hover card -------------------------------------------------
  let memoCardAnchor: { left: number; right: number; top: number; bottom: number } | undefined;
  let memoCardText = '';
  let memoCardTags: string[] = [];

  /** Only marks carrying `data-hl-memo` are worth a store lookup. */
  function handleGlobalMouseOver(ev: MouseEvent) {
    const target = ev.target as HTMLElement | null;
    const mark = target?.closest?.('mark[data-hl-memo]') as HTMLElement | null;
    if (!mark || !mark.closest('.book-content')) {
      if (memoCardAnchor) memoCardAnchor = undefined;
      return;
    }
    const id = getHighlightIdFromElement(mark);
    if (id === undefined) return;
    const hl = $hlStore$.find((h) => h.id === id);
    if (!hl?.memo) return;
    const r = mark.getBoundingClientRect();
    memoCardText = hl.memo;
    memoCardTags = hl.tags || [];
    memoCardAnchor = { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  }

  onMount(() => {
    // Read through a getter, not captured: the same reader instance serves a
    // text book and an image book across navigations.
    const detachZoom = attachReaderZoom(() => imageZoomMode);
    document.addEventListener('ttu-action', handleAction, false);
    document.addEventListener('contextmenu', handleGlobalContextMenu);
    document.addEventListener('click', handleGlobalClick);
    document.addEventListener('mouseover', handleGlobalMouseOver);
    // The card is anchored in viewport coordinates, so any scroll invalidates
    // it. Hiding is cheaper and less jumpy than repositioning mid-scroll.
    const hide = () => (memoCardAnchor = undefined);
    window.addEventListener('scroll', hide, true);
    return () => {
      detachZoom();
      document.removeEventListener('mouseover', handleGlobalMouseOver);
      window.removeEventListener('scroll', hide, true);
    };
  });

  /** Every route to the voice — its button, tray, global shortcut, V. V used
   *  to call toggle() directly, skipping the start position, so on a freshly
   *  opened book it read from the first sentence of the book. */
  function toggleTts() {
    if (!autoReader) return;
    if (!autoReader.wasReaderEnabled$.getValue()) {
      // Straight from a running typewriter: its stop records the frontier, so
      // the voice carries on from that sentence. Starting the voice used to
      // stop the typewriter only afterwards, and the voice began at the top
      // of the screen instead.
      autoScroller?.off();
      autoReader.prepare();
      applyStartPosition(autoReader, $ttsStartStrategy$, playbackCursor(), ttsSeekCharCount);
    }
    autoReader.toggle();
  }

  // Tray menu / global shortcut request TTS toggle. Works in both view modes
  // (continuous + paginated) since AutoReaderContinuous is wired in both.
  let lastTtsToggleAt = 0;
  $: if (browser && $ttsToggleRequest$ > lastTtsToggleAt && autoReader) {
    lastTtsToggleAt = $ttsToggleRequest$;
    toggleTts();
  }

  function handleAction({ detail }: any) {
    if (!detail.type) {
      return;
    }

    if (detail.type === 'dbVersion') {
      document.dispatchEvent(new CustomEvent(DB_VERSION, { detail: currentDbVersion }));
    } else if (detail.type === 'waitForSync') {
      syncedPromise.finally(() => document.dispatchEvent(new CustomEvent(SYNCED)));
    } else if (detail.type === 'skipKeyDownListener') {
      skipKeyDownListener$.next(detail.params.value);
    } else if (
      detail.type === 'sync' &&
      (detail.syncType === StorageDataType.AUDIOBOOK ||
        detail.syncType === StorageDataType.SUBTITLE)
    ) {
      scheduleReplication(detail.syncType);
    }
  }
  /** Experimental Code - May be removed any time without warning */

  onDestroy(() => {
    if (browser) {
      document.removeEventListener('ttu-action', handleAction, false);
      document.removeEventListener('contextmenu', handleGlobalContextMenu);
      document.removeEventListener('click', handleGlobalClick);
      document.documentElement.lang = 'ja';
    }

    readerImageGalleryPictures$.next([]);
    cancelAnimationFrame(hlRafId);
    disposeHighlightManager();

    if (dismissDialogs) {
      dialogManager.dialogs$.next([]);
    }
  });

  function handleUnload(event: BeforeUnloadEvent) {
    if (
      $confirmClose$ &&
      (isReplicating ||
        storedExploredCharacter !== exploredCharCount ||
        (upSyncEnabled && dataToReplicate.length) ||
        (upSyncEnabled && dataToReplicateQueue.length))
    ) {
      event.preventDefault();
      return (event.returnValue = tImmediate('dialog.beforeUnload'));
    }

    return event;
  }

  function trackerSingleClickHandler() {
    if (!statisticsEnabled$) {
      return;
    }

    wasTrackerPaused = $isTrackerPaused$;
    isTrackerPaused$.next(true);
    isTrackerMenuOpen$.next(true);
  }

  function trackerDblClickHandler() {
    if (!statisticsEnabled$) {
      return;
    }

    dialogManager.dialogs$.next([]);
    wasTrackerPaused = !$isTrackerPaused$;
    userPausedTracking = wasTrackerPaused;
    isTrackerPaused$.next(wasTrackerPaused);
  }

  async function handleJump() {
    const dataId = getBookIdSync();

    if (!bookmarkManager || !dataId) {
      return;
    }

    pauseTracker();
    skipKeyDownListener$.next(true);

    const total = bookCharCount || 1;
    const currentPct = total > 1 ? Math.round((exploredCharCount / total) * 100) : 0;

    const percent = await new Promise<number | undefined>((resolver) => {
      dialogManager.dialogs$.next([
        {
          component: NumberDialog,
          props: {
            dialogHeader: tImmediate('dialog.jumpToProgress.header', { pct: currentPct }),
            minValue: 0,
            maxValue: 100,
            resolver
          }
        }
      ]);
    });

    skipKeyDownListener$.next(false);

    if (typeof percent !== 'number') {
      restartTrackerAfterCharacterChangeOrTime(1);
      return;
    }

    await jumpToPosition(dataId, Math.min(total, Math.max(1, Math.round((percent / 100) * total))));
  }

  /**
   * Land on a position chosen in 跳转 or 书内搜索 — the reader saying "I am
   * here now" — and save it as the reading position on the spot. The
   * scroll-driven auto-bookmark skips the first scroll after a book opens,
   * which is exactly when these get used (open the book, jump to where the
   * printed copy is), so leaving it to that lost the jump on the next open.
   */
  async function jumpToPosition(dataId: number, target: number) {
    restartTrackerAfterCharacterChangeOrTime(1000);
    stopPlaybackForJump();
    const now = Date.now();
    bookmarkManager?.scrollToBookmark(
      { dataId, exploredCharCount: target, lastBookmarkModified: now, progress: 0 },
      customReadingPointScrollOffset
    );
    if ($manualBookmark$) return;
    await saveBookmarkRow({
      dataId,
      exploredCharCount: target,
      progress: bookCharCount ? target / bookCharCount : 0,
      lastBookmarkModified: now
    });
    scheduleReplication(StorageDataType.PROGRESS);
  }

  /**
   * Every write of the bookmark row goes through here, so the mark set with
   * B survives the auto-saved resume position moving on (manual-bookmark.ts).
   * The previous row is read from the database, not `bookmarkData`: that can
   * be a synthesized open position (?pos=, ?hl=) without the mark.
   */
  async function saveBookmarkRow(data: BooksDbBookmarkData, manual = false) {
    const prev = manual ? undefined : await database.getBookmark(data.dataId);
    const row = withManualBookmark(data, prev, manual);
    await database.putBookmark(row);
    bookmarkData = Promise.resolve(row);
    return row;
  }

  // Blocks for in-book search, rebuilt only when the book or its text changes.
  let searchCache: { key: string; blocks: QuoteBlock[]; total: number } | undefined;
  let lastSearchQuery = '';

  /**
   * Find a phrase and start reading there — mainly for catching up with a
   * printed copy. Lands through the same `jumpToPosition` as 跳转.
   */
  async function handleSearch() {
    const dataId = getBookIdSync();
    const book = $rawBookData$;
    if (!bookmarkManager || !dataId || !book?.elementHtml) return;

    const key = `${book.id}|${book.lastBookModified || 0}`;
    if (searchCache?.key !== key) {
      searchCache = { key, ...extractQuoteBlocks(book.elementHtml) };
    }
    const { blocks, total } = searchCache;

    pauseTracker();
    skipKeyDownListener$.next(true);
    const result = await new Promise<{ pos: number; query: string } | undefined>((resolver) => {
      dialogManager.dialogs$.next([
        {
          component: BookSearchDialog,
          props: { blocks, totalChars: total, initialQuery: lastSearchQuery, resolver }
        }
      ]);
    });
    skipKeyDownListener$.next(false);

    if (!result) {
      restartTrackerAfterCharacterChangeOrTime(1);
      return;
    }
    lastSearchQuery = result.query;
    await jumpToPosition(dataId, Math.max(1, result.pos));
  }

  async function completeBook() {
    if (!$rawBookData$) {
      return;
    }

    const wasAutoscrollerEnabled = autoScroller?.wasAutoScrollerEnabled$.getValue();
    const wasTrackerPausedBefore = $statisticsEnabled$ ? $isTrackerPaused$ : true;

    showHeader = false;
    autoScroller?.off();
    autoReader?.off();

    if ($statisticsEnabled$) {
      wasTrackerPaused = true;
      isTrackerPaused$.next(true);
    }

    const diffToComplete =
      $statisticsEnabled$ && $addCharactersOnCompletion$
        ? Math.max(0, bookCharCount - exploredCharCount)
        : 0;
    const wasCanceled = await new Promise((resolver) => {
      dialogManager.dialogs$.next([
        {
          component: ConfirmDialog,
          props: {
            dialogHeader: tImmediate('dialog.completeBook.header'),
            dialogMessage: diffToComplete
              ? tImmediate('dialog.completeBook.bodyWithChars', { chars: diffToComplete })
              : tImmediate('dialog.completeBook.body'),
            resolver
          }
        }
      ]);
    });

    if (wasCanceled) {
      if ($statisticsEnabled$ && !wasTrackerPausedBefore) {
        wasTrackerPaused = false;
        $isTrackerPaused$ = false;
      }

      if (wasAutoscrollerEnabled) {
        autoScroller?.toggle();
      }

      return;
    }

    dialogManager.dialogs$.next([
      {
        component: '<div/>',
        disableCloseOnClick: true
      }
    ]);

    try {
      if (diffToComplete) {
        const [hadError] = await trackerElm.processStatistics(diffToComplete);

        if (hadError) {
          throw new Error(tImmediate('errors.charCountUpdate'));
        }
      }

      const finishedStatistic = await database.getStatisticForCompletedBook($rawBookData$.title);
      const todayKey = getDateKey($startDayHoursForTracker$);
      const statisticsUntilToday = await database.getStatisticsUntilDate(
        $rawBookData$.title,
        todayKey
      );
      const todayStatistic =
        statisticsUntilToday.find((statistic) => statistic.dateKey === todayKey) ||
        getDefaultStatistic($rawBookData$.title, todayKey);
      const statisticsToStore: BooksDbStatistic[] = [];
      const lastStatisticModified = Date.now();

      todayStatistic.lastStatisticModified = lastStatisticModified;
      todayStatistic.completedBook = 1;
      todayStatistic.completedData = {
        ...{ dateKey: todayKey },
        ...BaseStorageHandler.getStatisticsMetadata(
          BaseStorageHandler.getStatisticsFileName(
            statisticsUntilToday,
            todayStatistic.lastStatisticModified
          )
        )
      };

      let updateFinishedStatistic = false;

      if (!finishedStatistic) {
        statisticsToStore.push(todayStatistic);
      } else if (
        $overwriteBookCompletion$ &&
        finishedStatistic.dateKey !== todayStatistic.dateKey
      ) {
        delete finishedStatistic.completedBook;
        delete finishedStatistic.completedData;
        finishedStatistic.lastStatisticModified = lastStatisticModified;
        statisticsToStore.push(todayStatistic, finishedStatistic);
        updateFinishedStatistic = true;
      } else if ($overwriteBookCompletion$) {
        statisticsToStore.push(todayStatistic);
      }

      if (statisticsToStore.length) {
        await database.storeStatistics(
          $rawBookData$.title,
          statisticsToStore,
          ReplicationSaveBehavior.Overwrite,
          MergeMode.LOCAL,
          lastStatisticModified
        );

        trackerElm?.updateCompletedBook(
          todayStatistic,
          updateFinishedStatistic ? finishedStatistic : undefined
        );

        scheduleReplication(StorageDataType.STATISTICS);
      }

      if (bookmarkManager) {
        const data = {
          ...bookmarkManager.formatBookmarkData($rawBookData$.id, customReadingPointScrollOffset),
          exploredCharCount: Math.max(0, bookCharCount - 1),
          progress: 1
        };

        await saveBookmarkRow(data);

        scheduleReplication(StorageDataType.PROGRESS);
      }

      if ($statisticsEnabled$ && $openTrackerOnCompletion$) {
        confettiWidthModifier = 36;
        confettiMaxRuns = 0;
        bookCompleted = window.matchMedia('(min-width: 900px)').matches;
        isTrackerMenuOpen$.next(true);
      } else {
        dialogManager.dialogs$.next([]);
        confettiWidthModifier = 0;
        confettiMaxRuns = 3;
        bookCompleted = true;

        merge(fromEvent(document, 'pointerup'), timer(10000))
          .pipe(take(1))
          .subscribe(() => {
            bookCompleted = false;
          });
      }
    } catch ({ message }: any) {
      dialogManager.dialogs$.next([
          {
            component: MessageDialog,
            props: {
              title: tImmediate('common.error'),
              message: tImmediate('errors.completeBook', { detail: message })
            }
          }
      ]);
    }
  }

  function getCurrentChapterProgress(sectionData: SectionWithProgress[]) {
    if (
      (!$showFooterChapterCharacterCounter$ && !$showFooterChapterPercentage$) ||
      !sectionData?.length
    ) {
      return '';
    }

    let chapterProgress = '';
    let chapterCharacters = '';

    const [mainChapters, chapterIndex, referenceId] = getChapterData($sectionData$);

    if ($showFooterChapterPercentage$) {
      const relevantSections = sectionData.filter(
        (section) => section.reference === referenceId || section.parentChapter === referenceId
      );

      chapterProgress = `${getWeightedAverage(
        relevantSections.map((section) => section.progress),
        relevantSections.map((section) => section.charactersWeight)
      ).toFixed(2)}%`;
    }

    if ($showFooterChapterCharacterCounter$) {
      const currentChapter = mainChapters[chapterIndex];

      if (currentChapter) {
        const endCharacter = currentChapter.characters as number;

        chapterCharacters = `${Math.min(
          Math.max(exploredCharCount - (currentChapter.startCharacter as number), 0),
          endCharacter
        )} / ${endCharacter}`;
      }
    }

    return [chapterCharacters, chapterProgress, 'C'].filter(Boolean).join(' ');
  }

  function copyCurrentProgress(currentProgress: string) {
    try {
      navigator.clipboard.writeText(currentProgress);
    } catch (error: any) {
      logger.error(`Error writing Progress to Clipboard: ${error.message}`);
    }
  }

  function freezeTrackerPosition() {
    if (!$statisticsEnabled$) {
      return;
    }

    if (frozenPosition > -1) {
      frozenPosition = -1;
    } else {
      skipFirstFreezeChange = true;
      frozenPosition = exploredCharCount;
    }
  }

  async function getStorageHandlerByName(storageSourceName: string, throwIfNotFound = false) {
    if (!storageSourceName) {
      if (throwIfNotFound) {
        throw new Error(`No storage source found`);
      }
      return undefined;
    }

    // After the storage-sources unification: the only external target is
    // the on-disk library (INTERNAL_TAURI_FS). INTERNAL_DEFAULT still maps
    // here for books saved before the split.
    if (
      isTauri() &&
      (storageSourceName === InternalStorageSources.INTERNAL_TAURI_FS ||
        storageSourceName === InternalStorageSources.INTERNAL_DEFAULT)
    ) {
      return getStorageHandler(
        window,
        StorageKey.TAURI_FS,
        storageSourceName,
        true,
        $cacheStorageData$,
        $replicationSaveBehavior$,
        $statisticsMergeMode$,
        $readingGoalsMergeMode$
      );
    }

    if (throwIfNotFound) {
      throw new Error(`No storage source with name ${storageSourceName} found`);
    }

    logger.warn(`跳过外部存储：不再支持的来源 ${storageSourceName}`);
    return undefined;
  }

  async function saveExternalLastRead(
    storageHandler: BaseStorageHandler | undefined,
    localBookData: BooksDbBookData,
    onProgress?: (done: number, total: number) => void
  ) {
    if (!storageHandler) {
      return localBookData;
    }

    let { id, ...bookData } = localBookData;

    if (localBookData.storageSource) {
      // This is the real disk pull for external-storage books: the IDB record
      // is an empty stub, and extractBookData reads + decompresses the whole
      // bookdata zip here. Feed the reader's storage-pull progress from it —
      // the 409-line callback on localStorageHandler never fires (that's an
      // IDB read, not the disk extraction).
      const externalBookData = await storageHandler.getBook(onProgress);

      if (externalBookData instanceof File) {
        throw new Error(tImmediate('errors.externalBookIsFile', { title: localBookData.title }));
      }

      if (externalBookData) {
        // Prefer the fresher of (IDB local) vs (external disk) by
        // lastBookModified. Without this guard, any local-only mutation —
        // most importantly an OCR run that writes to IDB but hasn't been
        // pushed to FS yet — gets silently clobbered the next time the
        // book is opened, because the stale disk copy unconditionally
        // overrides the fresher local one. Symptom: OCR'd PDFs lose their
        // <p class="pdf-ocr-text"> paragraphs the moment the user reloads.
        const localTs = localBookData.lastBookModified || 0;
        const externalTs = externalBookData.lastBookModified || 0;
        if (externalTs >= localTs) {
          bookData = {
            ...externalBookData,
            ...{
              id: localBookData.id,
              lastBookOpen: localBookData.lastBookOpen,
              storageSource: localBookData.storageSource
            }
          };
        }
        // else: localBookData is newer — keep what IDB gave us. The user
        // can replicate up to external storage later via the normal export
        // flow if they want disk parity.
      } else if (!localBookData.elementHtml) {
        throw new Error(
          tImmediate('errors.externalBookMissing', {
            source: localBookData.storageSource ?? '',
            title: localBookData.title
          })
        );
      } else {
        logger.warn(
          `外部存储 ${localBookData.storageSource} 中未找到《${localBookData.title}》的数据，使用本地缓存`
        );
      }
    } else if (!localBookData.elementHtml) {
      throw new Error(tImmediate('errors.noBookData'));
    }

    const dataToReturn = { id, ...bookData };

    await storageHandler.updateLastRead(dataToReturn).catch((error: any) => {
      const message = tImmediate('errors.updateLastRead', { detail: error.message });

      logger.warn(message);

      dialogManager.dialogs$.next([
        {
          component: MessageDialog,
          props: {
            title: tImmediate('errors.updateTitle'),
            message
          }
        }
      ]);
    });

    return dataToReturn;
  }

  async function syncDownData(
    storageHandler: BaseStorageHandler | undefined,
    context: ReplicationContext
  ) {
    if (localStorageHandler && storageHandler) {
      storageHandler.startContext(context);
    }

    if (
      localStorageHandler &&
      storageHandler &&
      ($autoReplication$ === AutoReplicationType.Down ||
        $autoReplication$ === AutoReplicationType.All)
    ) {
      const error = await replicateData(
        storageHandler,
        localStorageHandler,
        false,
        [context],
        [
          StorageDataType.PROGRESS,
          StorageDataType.STATISTICS,
          StorageDataType.READING_GOALS,
          StorageDataType.AUDIOBOOK,
          StorageDataType.SUBTITLE,
          StorageDataType.HIGHLIGHT
        ]
      );

      if (error) {
        throw new Error(error);
      }
    }
  }

  /**
   * Esc closes the drawer on top — they had no key at all, only × or a click
   * outside — and hands focus back to the header button that opened it.
   */
  function closeTopPanel(): boolean {
    let opener = '';
    if (dictPopupOpen) {
      dictPopupOpen = false;
    } else if (settingsDrawerOpen) {
      settingsDrawerOpen = false;
      opener = tImmediate('reader.readingSettings');
    } else if (aiDrawerOpen) {
      aiDrawerOpen = false;
      aiInitialInput = '';
    } else if ($highlightSidebarOpen$ || $tocIsOpen$) {
      if ($statisticsEnabled$ && !wasTrackerPaused) isTrackerPaused$.next(false);
      highlightSidebarOpen$.next(false);
      tocIsOpen$.next(false);
    } else {
      return false;
    }
    if (opener) {
      showHeader = true;
      tick().then(() =>
        document.querySelector<HTMLElement>(`[aria-label="${CSS.escape(opener)}"]`)?.focus()
      );
    }
    return true;
  }

  function onKeydown(ev: KeyboardEvent) {
    // Ahead of the typing guard: Esc from a field inside a drawer still closes it.
    // The TOC sets skipKeyDownListener$ itself, like a dialog; other dialogs
    // keep their own Esc.
    if (ev.key === 'Escape' && (!$skipKeyDownListener$ || $tocIsOpen$) && closeTopPanel()) {
      ev.preventDefault();
      return;
    }
    // Keys typed into the AI drawer, a memo, the search box… are text, not
    // shortcuts — this handler blurs whatever it acts on. With the settings
    // drawer open, focus can sit on the page behind it and still mean the drawer.
    if (isTypingTarget(ev.target) || settingsDrawerOpen) return;
    // Ctrl+F is the one search shortcut everyone already knows; the keybind
    // map below only does bare keys, so it is handled ahead of it.
    if (
      !$skipKeyDownListener$ &&
      (ev.ctrlKey || ev.metaKey) &&
      !ev.altKey &&
      !ev.shiftKey &&
      ev.key.toLowerCase() === 'f'
    ) {
      ev.preventDefault();
      handleSearch();
      return;
    }
    if (
      $skipKeyDownListener$ ||
      ev.altKey ||
      ev.ctrlKey ||
      ev.shiftKey ||
      ev.metaKey ||
      ev.repeat
    ) {
      return;
    }

    const result = onKeydownReader(
      ev,
      bookReaderKeybindMap$.getValue(),
      () => bookmarkPage(true),
      scrollToBookmark,
      (x) => multiplier$.next(multiplier$.getValue() + x),
      autoScroller,
      toggleTts,
      pageManager,
      $verticalMode$,
      changeChapter,
      handleSetCustomReadingPoint,
      trackerDblClickHandler,
      freezeTrackerPosition,
      isPaginated
    );

    if (!result) return;

    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    ev.preventDefault();
  }

  function getBookIdSync() {
    let bookId: number | undefined;
    bookId$.subscribe((x) => (bookId = x)).unsubscribe();
    return bookId;
  }

  function getBookContentEl(): HTMLElement | null {
    return document.querySelector('.book-content');
  }

  function handleBookContentContextMenu(ev: MouseEvent) {
    const target = ev.target as HTMLElement;
    const existingHlId = getHighlightIdFromElement(target);

    if (existingHlId !== undefined) {
      ev.preventDefault();
      const hl = $hlStore$.find((h) => h.id === existingHlId);
      if (!hl) return;
      hlEditTarget = hl;
      hlMenuMode = 'edit';
      hlMenuX = ev.clientX;
      hlMenuY = ev.clientY;
      hlMenuVisible = true;
      return;
    }

    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) return;

    ev.preventDefault();
    hlPendingRange = sel.getRangeAt(0);
    hlMenuMode = 'create';
    hlMenuX = ev.clientX;
    hlMenuY = ev.clientY;
    hlMenuVisible = true;
  }

  function handleBookContentClick(ev: MouseEvent) {
    const target = ev.target as HTMLElement;
    const existingHlId = getHighlightIdFromElement(target);
    if (existingHlId === undefined) return;

    const hl = $hlStore$.find((h) => h.id === existingHlId);
    if (!hl) return;
    hlEditTarget = hl;
    hlMenuMode = 'edit';
    hlMenuX = ev.clientX;
    hlMenuY = ev.clientY;
    hlMenuVisible = true;
  }

  async function handleHlColor(color: HighlightSlot) {
    const container = getBookContentEl();
    if (!container) return;

    if (hlMenuMode === 'create' && hlPendingRange) {
      const offsets = rangeToOffsets(container, hlPendingRange);
      if (!offsets) return;
      const text = hlPendingRange.toString();
      await addHl(offsets.start, offsets.end, text, color);
      window.getSelection()?.removeAllRanges();
      hlPendingRange = undefined;
    } else if (hlMenuMode === 'edit' && hlEditTarget) {
      await updateHl(hlEditTarget.id, { color });
    }

    hlMenuVisible = false;
    hlEditTarget = undefined;
  }

  function handleHlMemoRequest() {
    if (hlMenuMode === 'create' && hlPendingRange) {
      hlMemoSelectedText = hlPendingRange.toString();
      hlMemoText = '';
      hlMemoTags = [];
      hlPendingColor = '1';
      hlMemoDialogOpen = true;
      skipKeyDownListener$.next(true);
    }
    hlMenuVisible = false;
  }

  /** The text the toolbar is acting on: the pending selection when creating,
   *  the stored highlight's own text when it was opened on an existing one. */
  function hlMenuText() {
    if (hlMenuMode === 'create') return hlPendingRange?.toString() ?? '';
    return hlEditTarget?.text ?? '';
  }

  async function handleHlCopy() {
    const text = hlMenuText();
    hlMenuVisible = false;
    hlEditTarget = undefined;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch (error: any) {
      // The async Clipboard API refuses whenever the document isn't the focused
      // one ("Document is not focused") — measured on this WebView. The old
      // synchronous copy command has no such condition, so it is the fallback,
      // and only a failure of both is worth telling the reader about.
      if (!copyViaCommand(text)) {
        dialogManager.dialogs$.next([
          {
            component: MessageDialog,
            props: { title: tImmediate('highlight.copyFailed'), message: error?.message ?? String(error) }
          }
        ]);
      }
    }
  }

  function copyViaCommand(text: string) {
    const selection = window.getSelection();
    const kept = selection && selection.rangeCount ? selection.getRangeAt(0) : undefined;
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {
      // Unsupported command: reported to the caller as not copied.
    }
    area.remove();
    // Selecting the textarea took the reader's own selection away.
    if (kept && selection) {
      selection.removeAllRanges();
      selection.addRange(kept);
    }
    return copied;
  }

  async function handleHlAskAi() {
    const text = hlMenuText().trim();
    hlMenuVisible = false;
    hlEditTarget = undefined;
    if (!text) return;
    pauseTracker();
    showHeader = false;
    // Quoted and left open-ended: what to ask about it is the reader's call.
    aiInitialInput = `「${text}」\n`;
    await loadAiDrawer();
    aiDrawerOpen = true;
  }

  function handleHlLookup() {
    if (!hlPendingRange) {
      hlMenuVisible = false;
      return;
    }
    const text = hlPendingRange.toString().trim();
    if (!text) {
      hlMenuVisible = false;
      return;
    }
    dictPopupWord = text;
    dictPopupSentence = extractSelectionSentence(hlPendingRange, text);
    dictPopupX = hlMenuX;
    dictPopupY = hlMenuY + 30;
    dictPopupOpen = true;
    hlMenuVisible = false;
  }

  /**
   * Grab the sentence around a selection for the contextual gloss. Walks up to
   * the nearest block-level ancestor rather than using the text node alone,
   * because inline markup (ruby, emphasis, links) routinely splits a sentence
   * across several text nodes. Returns '' when the sentence can't be recovered;
   * the gloss then falls back to word-only, and the dictionary is unaffected.
   */
  function extractSelectionSentence(range: Range, selected: string): string {
    try {
      let node: Node | null = range.commonAncestorContainer;
      if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
      let block = node as HTMLElement | null;
      while (
        block &&
        block.parentElement &&
        (block.textContent || '').length < selected.length + 40
      ) {
        block = block.parentElement;
      }
      const text = (block?.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text) return '';
      const at = text.indexOf(selected);
      return extractSentence(text, at >= 0 ? at : 0);
    } catch {
      // Detached ranges and cross-document nodes both land here; a missing
      // sentence only downgrades the gloss, so it is not worth surfacing.
      return '';
    }
  }

  /**
   * "Start here": pick where playback begins without leaving a highlight
   * behind — the selection menu's own answer to the fact that highlighting a
   * passage and starting from it were the same gesture.
   *
   * The typewriter comes first because it is the half that is visibly
   * running: moving its reveal frontier IS the answer there, and starting the
   * voice instead would switch the typewriter off (they are exclusive).
   */
  function handleHlStartHere() {
    hlMenuVisible = false;

    // Both engines take the selection as their start, so this is a restart
    // of whichever is playing — the voice when neither is. A running voice
    // has to be restarted anyway: it reads its position only when it queues
    // the next utterance, so a bare seek would finish the current one first.
    if (autoScroller?.wasAutoScrollerEnabled$.getValue()) {
      autoScroller.off();
      autoScroller.toggle();
      return;
    }
    autoReader?.off();
    toggleTts();
  }

  function handleHlEditMemoRequest() {
    if (hlEditTarget) {
      hlMemoSelectedText = hlEditTarget.text;
      hlMemoText = hlEditTarget.memo;
      hlMemoTags = hlEditTarget.tags || [];
      skipKeyDownListener$.next(true);
      hlMemoDialogOpen = true;
    }
    hlMenuVisible = false;
  }

  async function handleHlMemoSave(payload: { memo: string; tags: string[] }) {
    const { memo, tags } = payload;
    const container = getBookContentEl();
    if (!container) return;

    if (hlEditTarget) {
      await updateHl(hlEditTarget.id, { memo, tags });
      hlEditTarget = undefined;
    } else if (hlPendingRange) {
      const offsets = rangeToOffsets(container, hlPendingRange);
      if (offsets) {
        const text = hlPendingRange.toString();
        await addHl(offsets.start, offsets.end, text, hlPendingColor, memo, tags);
      }
      window.getSelection()?.removeAllRanges();
      hlPendingRange = undefined;
    }

    hlMemoDialogOpen = false;
    skipKeyDownListener$.next(false);
  }

  async function handleHlDelete() {
    if (!hlEditTarget) return;
    await removeHl(hlEditTarget.id);
    hlEditTarget = undefined;
    hlMenuVisible = false;
  }

  function handleHlNavigate(hl: BooksDbHighlight) {
    const container = getBookContentEl();
    if (!container) return;
    scrollToHighlight(container, hl);
    highlightSidebarOpen$.next(false);
  }

  async function handleHlSidebarDelete(hl: BooksDbHighlight) {
    await removeHl(hl.id);
  }

  function handleHlSidebarEditMemo(hl: BooksDbHighlight) {
    hlEditTarget = hl;
    hlMemoSelectedText = hl.text;
    hlMemoText = hl.memo;
    hlMemoTags = hl.tags || [];
    skipKeyDownListener$.next(true);
    hlMemoDialogOpen = true;
  }

  /** `manual`: B / 添加书签, which also sets the mark; otherwise an auto save. */
  async function bookmarkPage(manual = false) {
    const bookId = getBookIdSync();
    if (!bookId || !bookmarkManager) return;

    let data: BooksDbBookmarkData;

    // Only a bookmark you asked for closes the bar. The auto save fires
    // `autoBookmarkTime` seconds after scrolling stops — right when you reach
    // for the bar — and used to snap it shut under the pointer.
    if (manual) showHeader = false;

    if (isPaginated) {
      const userSelectedRange = $selectionToBookmarkEnabled$
        ? getRangeForUserSelection(window, lastSelectedRange)
        : undefined;
      const bookmarkRange = userSelectedRange || customReadingPointRange;

      pulseElement(bookmarkRange?.endContainer?.parentElement, 'add', 0.5, 500);

      data = bookmarkManager.formatBookmarkDataByRange(bookId, bookmarkRange);

      if (userSelectedRange) {
        clearRange(window);
      }
    } else {
      data = bookmarkManager.formatBookmarkData(bookId, customReadingPointScrollOffset);
    }

    await saveBookmarkRow(data, manual);

    scheduleReplication(StorageDataType.PROGRESS);
  }

  async function scrollToBookmark() {
    const data = manualBookmarkView(await bookmarkData);
    if (!data || !bookmarkManager) return;

    stopPlaybackForJump();

    if (data.exploredCharCount !== exploredCharCount) {
      pauseTracker(true);
    }

    bookmarkManager.scrollToBookmark(data, customReadingPointScrollOffset);
  }

  function onFullscreenClick() {
    showHeader = false;

    if (!fullscreenManager.fullscreenElement) {
      fullscreenManager.requestFullscreen(document.documentElement);
      return;
    }
    fullscreenManager.exitFullscreen();
  }

  function onDomainHintClick() {
    dialogManager.dialogs$.next([
      {
        component: MessageDialog,
        props: {
          title: tImmediate('domainHint.title'),
          message: tImmediate('domainHint.message')
        },
        disableCloseOnClick: true
      }
    ]);
  }

  function changeChapter(offset: number) {
    if (!$sectionData$?.length) {
      return;
    }

    const [mainChapters, currentChapterIndex] = getChapterData($sectionData$);

    if (
      (!currentChapterIndex && offset === -1) ||
      (offset === 1 && currentChapterIndex === mainChapters.length - 1)
    ) {
      return;
    }

    const nextChapter = mainChapters[currentChapterIndex + offset];

    if (!nextChapter) {
      return;
    }

    if (nextChapter.startCharacter !== exploredCharCount) {
      pauseTracker(true);
    }

    stopPlaybackForJump();
    nextChapter$.next(nextChapter.reference);
  }

  async function executeReplication(isSilent = true) {
    if (isReplicating || !dataToReplicate.length || !$rawBookData$ || !externalStorageHandler) {
      return;
    }

    isReplicating = true;

    if (!isSilent) {
      skipKeyDownListener$.next(true);
      logger.clearHistory();
      openActionBackdrop();
    }

    const currentHandlerStorageSource =
      $rawBookData$.storageSource || InternalStorageSources.INTERNAL_TAURI_FS;

    externalStorageHandler.updateSettings(
      window,
      false,
      $replicationSaveBehavior$,
      $statisticsMergeMode$,
      $readingGoalsMergeMode$,
      $cacheStorageData$,
      !isSilent,
      currentHandlerStorageSource
    );

    const error = await replicateData(
      localStorageHandler,
      externalStorageHandler,
      !isSilent && $storageSource$ === externalStorageHandler.storageType,
      [
        {
          id: $rawBookData$.id,
          title: $rawBookData$.title,
          imagePath: $rawBookData$.coverImage
        }
      ],
      dataToReplicate
    ).catch((err: any) => err.message);

    externalStorageHandler.updateSettings(
      window,
      true,
      $replicationSaveBehavior$,
      $statisticsMergeMode$,
      $readingGoalsMergeMode$,
      $cacheStorageData$,
      false,
      currentHandlerStorageSource
    );

    isReplicating = false;

    if (error) {
      if (!isSilent) {
        // Same rule as everywhere else: the report dialog is an extra, not a
        // replacement for the reason. The context sentence is worth keeping
        // though — `error` alone rarely says *which* operation failed.
        // (errorCount is per-operation here too; clearHistory runs at the top
        // of this replication path.)
        const showReport = logger.errorCount > 1;

        logger.warn(error);

        dialogManager.dialogs$.next([
          {
            component: showReport ? LogReportDialog : MessageDialog,
            props: {
              title: tImmediate('errors.externalSaveTitle'),
              message: tImmediate('errors.externalSave', { detail: String(error) })
            }
          }
        ]);
      }

      externalStorageErrors += 1;
    } else {
      externalStorageErrors = 0;

      if (!isSilent) {
        dialogManager.dialogs$.next([]);
      }

      if (dataToReplicateQueue.length) {
        const isAudioBookOnly =
          dataToReplicate.length === 1 && dataToReplicate[0] === StorageDataType.AUDIOBOOK;
        dataToReplicate = JSON.parse(JSON.stringify(dataToReplicateQueue));
        dataToReplicateQueue = [];

        if (isSilent || isAudioBookOnly) {
          executeReplicate$.next();
        } else if (!isAudioBookOnly) {
          await executeReplication(false);
        } else {
          dataToReplicate = [];
        }
      } else {
        dataToReplicate = [];
      }
    }

    if (!isSilent) {
      skipKeyDownListener$.next(false);
    }
  }

  function openActionBackdrop() {
    dialogManager.dialogs$.next([
      {
        component: '<div/>',
        disableCloseOnClick: true
      }
    ]);
  }

  /** `routeId: null` leaves by going back in history (see back-nav.ts). */
  async function leaveReader(routeId: string | null, deleteLastItem = true) {
    let message;

    try {
      blockDataUpdates = true;

      await tick();

      autoScroller?.off();
    autoReader?.off();
      wasTrackerPaused = true;
      isTrackerPaused$.next(true);

      if ($confirmClose$ && storedExploredCharacter !== exploredCharCount) {
        const wasCanceled = await new Promise((resolver) => {
          dialogManager.dialogs$.next([
            {
              component: ConfirmDialog,
              props: {
                dialogHeader: tImmediate('dialog.confirmExit.header'),
                dialogMessage: tImmediate('dialog.confirmExit.body'),
                resolver
              },

              disableCloseOnClick: true
            }
          ]);
        });

        if (wasCanceled) {
          blockDataUpdates = false;
          return;
        }

        await tick();
      }

      openActionBackdrop();

      if (deleteLastItem) {
        await database.deleteLastItem();
      }

      if (!$manualBookmark$) {
        await bookmarkPage();
      }

      if ($statisticsEnabled$ && trackerElm) {
        const [hadError, updated] = await trackerElm.flushUpdates(true);

        if (hadError) {
          throw new Error(tImmediate('errors.statsUpdate'));
        }

        if (updated) {
          scheduleReplication(StorageDataType.STATISTICS);
        }
      }

      dialogManager.dialogs$.next([]);

      if (upSyncEnabled) {
        await executeReplication(false);
      }
    } catch (error: any) {
      message = error.message;
    }

    if (message) {
      logger.error(message);

      dismissDialogs = false;
      dialogManager.dialogs$.next([
        {
          component: MessageDialog,
          props: {
            title: tImmediate('common.error'),
            message
          },
          disableCloseOnClick: true
        }
      ]);
    }

    if (routeId === null) goBack();
    else goto(`${pagePath}${routeId}`);
  }

  function handleSetCustomReadingPoint() {
    if (!$customReadingPointEnabled$ && !isPaginated) {
      return;
    }

    const contentEl = document.querySelector('.book-content');

    if (!contentEl) {
      return;
    }

    stopPlaybackForJump();

    if ($pauseTrackerOnCustomPointChange$) {
      pauseTracker();
    }

    if (isPaginated) {
      customReadingPointTop = window.innerHeight / 2 - 2;
      customReadingPointLeft = window.innerWidth / 2 - 2;
    }

    showHeader = false;
    isSelectingCustomReadingPoint = true;
    document.body.classList.add('cursor-crosshair');

    const {
      elLeftReferencePoint,
      elTopReferencePoint,
      elRightReferencePoint,
      elBottomReferencePoint,
      pointGap
    } = getReferencePoints(window, contentEl, $verticalMode$, firstDimensionMargin);

    merge(fromEvent(document, 'pointerup'), fromEvent(document, 'pointermove'))
      .pipe(takeWhile(() => isSelectingCustomReadingPoint))
      .subscribe((event: Event) => {
        if (!(event instanceof PointerEvent)) {
          return;
        }

        if (event.type === 'pointerup') {
          document.body.classList.remove('cursor-crosshair');
          isSelectingCustomReadingPoint = false;

          tick().then(() => {
            customReadingPointLeft = $verticalMode$ ? event.x : customReadingPointLeft;
            customReadingPointTop = $verticalMode$ ? customReadingPointTop : event.y;

            const result = getParagraphToPoint(customReadingPointLeft, customReadingPointTop);

            if (result) {
              pulseElement(result.parent, 'add', 0.5, 500);
            }

            if (isPaginated) {
              customReadingPointRange = result?.range;
            } else {
              let newPercentage = 0;

              if ($verticalMode$) {
                newPercentage = Math.ceil(
                  (Math.max(0, customReadingPointLeft - elLeftReferencePoint) /
                    (elRightReferencePoint - elLeftReferencePoint)) *
                    100
                );

                verticalCustomReadingPosition$.next(newPercentage);
              } else {
                newPercentage = Math.ceil(
                  (Math.max(0, customReadingPointTop - elTopReferencePoint) /
                    (elBottomReferencePoint - elTopReferencePoint)) *
                    100
                );

                horizontalCustomReadingPosition$.next(newPercentage);
              }

              customReadingPoint = newPercentage;
            }

            if ($pauseTrackerOnCustomPointChange$) {
              restartTrackerAfterCharacterChangeOrTime(1000);
            }
          });
        } else {
          const insideXBound =
            event.x >= elLeftReferencePoint + pointGap && event.x <= elRightReferencePoint;
          const insideYBound =
            event.y >= elTopReferencePoint && event.y <= elBottomReferencePoint - pointGap;

          if (isPaginated) {
            customReadingPointTop = insideYBound ? event.y : customReadingPointTop;
            customReadingPointLeft = insideXBound ? event.x : customReadingPointLeft;
          } else if ($verticalMode$ && insideXBound) {
            customReadingPointLeft = event.x;
          } else if (!$verticalMode$ && insideYBound) {
            customReadingPointTop = event.y;
          }
        }
      });
  }

  function pauseTracker(restartAfterCharacterChange = false) {
    if ($statisticsEnabled$ && !$isTrackerPaused$) {
      wasTrackerPaused = false;
      $isTrackerPaused$ = true;

      if (restartAfterCharacterChange) {
        restartTrackerAfterCharacterChangeOrTime();
      }
    }
  }

  function restartTrackerAfterCharacterChangeOrTime(timerAmount = 0) {
    if (!$statisticsEnabled$ || wasTrackerPaused) {
      return;
    }

    merge(fromEvent(document, PAGE_CHANGE), timerAmount ? timer(timerAmount) : NEVER)
      .pipe(debounceTime(200), take(1))
      .subscribe(() => {
        wasTrackerPaused = false;
        $isTrackerPaused$ = false;
      });
  }

  function openBookTextEditor() {
    const book = $rawBookData$;
    if (!book) return;
    const format = getEditableTextFormat(book);
    if (!format) return;
    // Vault-synced books are read-only here: the file is authoritative, so the
    // next scan would overwrite whatever was typed in.
    if (book.sourcePath) {
      dialogManager.dialogs$.next([
        {
          component: MessageDialog,
          props: {
            title: tImmediate('bookEditor.saveFailedTitle'),
            message: tImmediate('vaultSync.editDisabled')
          }
        }
      ]);
      return;
    }

    pauseTracker();
    showHeader = false;
    bookTextEditorFormat = format;
    bookTextEditorRecovered = typeof book.sourceText !== 'string';
    bookTextEditorSource = book.sourceText ?? recoverTextSource(book.elementHtml || '', format);
    bookTextEditorOriginal = book.sourceTextOriginal;
    bookTextEditorOpen = true;
  }

  async function saveBookTextSource(source: string) {
    const visibleBook = $rawBookData$;
    if (!visibleBook || bookTextEditorSaving) return;

    bookTextEditorSaving = true;
    try {
      const current = await database.getData(visibleBook.id);
      if (!current) throw new Error('Book data is no longer available');

      const format = getEditableTextFormat(current);
      if (!format) throw new Error('Only Markdown and TXT books can be edited');

      const currentSource =
        current.sourceText ?? recoverTextSource(current.elementHtml || '', format);
      const formatted = formatTextSource(source, format);
      const now = Date.now();
      const updated: BooksDbBookData = {
        ...current,
        sourceText: source,
        sourceTextOriginal: current.sourceTextOriginal ?? currentSource,
        elementHtml: formatted.elementHtml,
        characters: formatted.characters,
        sections: formatted.sections,
        lastBookModified: now
      };

      const shouldWriteExternal =
        !!externalStorageHandler &&
        (!!updated.storageSource ||
          $autoReplication$ === AutoReplicationType.Up ||
          $autoReplication$ === AutoReplicationType.All);

      // For an external-storage book, write the canonical bookdata archive
      // before updating the local cache. This prevents a stale disk copy from
      // winning on the next launch if the external write fails.
      if (shouldWriteExternal && externalStorageHandler) {
        const { id: _id, ...externalBookData } = updated;
        externalStorageHandler.startContext({
          id: updated.id,
          title: updated.title,
          imagePath: updated.coverImage
        });
        await externalStorageHandler.saveBook(externalBookData, true);
      }

      const db = await database.db;
      await db.put('data', updated);
      evictFormattedBookCache();
      bookTextEditorOpen = false;

      // Recreate the reader's section managers and text indexes from the new
      // source. The route is client-only, so a local reload is deterministic
      // and avoids leaving stale highlight/range objects alive.
      window.location.reload();
    } catch (error: any) {
      dialogManager.dialogs$.next([
        {
          component: MessageDialog,
          props: {
            title: tImmediate('bookEditor.saveFailedTitle'),
            message: tImmediate('bookEditor.saveFailed', {
              error: error?.message || String(error)
            })
          }
        }
      ]);
    } finally {
      bookTextEditorSaving = false;
    }
  }

  function scheduleReplication(dataType: StorageDataType) {
    if (upSyncEnabled) {
      const toReplicate = isReplicating ? dataToReplicateQueue : dataToReplicate;

      if (!toReplicate.includes(dataType)) {
        toReplicate.push(dataType);
      }

      if (!isReplicating) {
        dataToReplicate = [...dataToReplicate];
      }

      if (!blockDataUpdates) {
        executeReplicate$.next();
      }
    }
  }
</script>

<svelte:head>
  <title>{formatPageTitle($rawBookData$?.title ?? '')}</title>
</svelte:head>

{$collectReaderImageGallerySpoilerToggles$ ?? ''}
{$handleUpdateImageGalleryPictureSpoilers$ ?? ''}
{#if !showSpinner}
  <PlaybackDock {autoScroller} {autoReader} {toggleTts} />
{/if}
<div
  class="fixed inset-x-0 top-0 z-10 h-12 w-full"
  role="button"
  tabindex="-1"
  aria-label={$t('readerFooter.menuAria')}
  on:mouseenter={() => {
    clearTimeout(headerEnterTimer);
    headerEnterTimer = setTimeout(() => (showHeader = true), 200);
  }}
  on:mouseleave={() => clearTimeout(headerEnterTimer)}
  on:click={() => (showHeader = true)}
  on:keyup={activateOnKeyup}
></div>
<!-- writing-horizontal-tb: under vertical text, inset-inline would stretch
     the stack top to bottom and the reader would reserve the whole screen. -->
<div class="reader-banners writing-horizontal-tb" bind:borderBoxSize={bannerStackSize}>
  <!-- An OCR'd book is no longer "scanned", but the banner also offers AI
       correction of its text layer: mounting on isScannedPdf alone hid that
       from every book a whole-book run had finished. -->
  {#if $rawBookData$ && (isScannedPdf($rawBookData$) || hasCorrectableText($rawBookData$))}
    <PdfOcrBanner book={$rawBookData$} />
  {/if}
  {#if $rawBookData$}
    <OcrDoneBanner book={$rawBookData$} {exploredCharCount} />
  {/if}
  {#if $rawBookData$ && isComicBook($rawBookData$) && !comicHasTranslation}
    <ComicTranslateBanner
      bookId={$rawBookData$.id}
      bookTitle={$rawBookData$.title}
      on:translate={() => leaveReader(`${mergeEntries.TRANSLATE.routeId}?bookId=${$rawBookData$?.id || ''}`, false)}
    />
  {/if}
</div>
{#if $rawBookData$ && isComicBook($rawBookData$)}
  <ComicOverlay title={$rawBookData$.title} on:hasTranslation={() => (comicHasTranslation = true)} />
{/if}
{#if imageZoomMode}
  <BookImageZoom />
{/if}
<WrFootnotePopup />
{#if $rawBookData$ && /data-pdf-page=/.test($rawBookData$.elementHtml || '')}
  <PdfPageContextMenu book={$rawBookData$} />
{/if}
{#if $rawBookData$}
  <KeyboardShortcutsHelp />
{/if}

{#if showHeader}
  <!-- 100vw, not inset-x-0: scroll mode has a page scrollbar and paged mode
       has none, so a bar sized to the layout viewport narrowed by its width
       and every right-hand button jumped on switching — with the switch
       itself among them. The root scrollbar paints over fixed boxes, so the
       part of the bar under it is simply hidden. -->
  <div
    class="elevation-4 writing-horizontal-tb fixed left-0 top-0 z-10 w-screen"
    transition:fly|local={{ y: -300, duration: 180, easing: quintInOut }}
    use:clickOutside={() => (showHeader = false)}
  >
    <BookReaderHeader
      hasChapterData={!!$sectionData$?.length}
      hasText={!!bookCharCount}
      textEditable={!!($rawBookData$ && getEditableTextFormat($rawBookData$))}
      aiAvailable={$rawBookData$ ? hasIndexableText($rawBookData$) : true}
      hasReadableText={$rawBookData$ ? hasIndexableText($rawBookData$) : true}
      hasCustomReadingPoint={!!(
        ($customReadingPointEnabled$ || isPaginated) &&
        ((isPaginated && customReadingPointRange) ||
          (!isPaginated && customReadingPointLeft > -1 && customReadingPointTop > -1))
      )}
      showFullscreenButton={fullscreenManager.fullscreenEnabled}
      bookTitle={$rawBookData$?.title ?? ''}
      {hasBookmarkData}
      bind:isBookmarkScreen
      on:editTextClick={openBookTextEditor}
      on:tocClick={() => {
        pauseTracker();

        showHeader = false;
        tocIsOpen$.next(true);
      }}
      on:highlightClick={() => {
        pauseTracker();
        showHeader = false;
        highlightSidebarOpen$.next(true);
      }}
      on:aiClick={async () => {
        pauseTracker();
        showHeader = false;
        await loadAiDrawer();
        aiDrawerOpen = true;
      }}
      on:jumpClick={handleJump}
      on:searchClick={handleSearch}
      on:completeBook={completeBook}
      on:setCustomReadingPoint={handleSetCustomReadingPoint}
      on:showCustomReadingPoint={() => {
        showHeader = false;
        showCustomReadingPoint = true;
      }}
      on:resetCustomReadingPoint={() => {
        showHeader = false;

        if ($pauseTrackerOnCustomPointChange$) {
          pauseTracker();
        }

        if (isPaginated) {
          customReadingPointRange = undefined;
        } else if ($verticalMode$) {
          verticalCustomReadingPosition$.next(100);
          customReadingPoint = 100;
        } else {
          horizontalCustomReadingPosition$.next(0);
          customReadingPoint = 0;
        }

        if ($pauseTrackerOnCustomPointChange$) {
          restartTrackerAfterCharacterChangeOrTime(1000);
        }
      }}
      on:fullscreenClick={onFullscreenClick}
      on:bookmarkClick={() => bookmarkPage(true)}
      on:scrollToBookmarkClick={() => {
        showHeader = false;
        scrollToBookmark();
      }}
      on:statisticsClick={() => {
        if ($rawBookData$) {
          $preFilteredTitlesForStatistics$ = new Set([$rawBookData$.title]);
        }

        leaveReader(mergeEntries.STATISTICS.routeId, false);
      }}
      on:translateClick={() => {
        showHeader = false;
        leaveReader(`${mergeEntries.TRANSLATE.routeId}?bookId=${$rawBookData$?.id || ''}`, false);
      }}
      on:readerImageGalleryClick={async () => {
        showHeader = false;
        await loadImageGallery();
        showReaderImageGallery = true;
      }}
      on:settingsClick={async () => {
        showHeader = false;
        await loadReaderSettingsDrawer();
        settingsDrawerOpen = true;
      }}
      on:domainHintClick={onDomainHintClick}
      on:bookManagerClick={() => leaveReader(mergeEntries.MANAGE.routeId)}
      on:backClick={() => leaveReader(null, false)}
    />
  </div>
{/if}

{#if $bookData$ && $rawBookData$}
  {#if $statisticsEnabled$ && BookReadingTracker}
    <svelte:component
      this={BookReadingTracker}
      fontColor={$themeOption$.fontColor}
      backgroundColor={$backgroundColor$}
      bookTitle={$rawBookData$.title}
      sectionData={$sectionData$}
      isPdfBook={isPagedBook($rawBookData$)}
      {frozenPosition}
      {exploredCharCount}
      {bookCharCount}
      {autoScroller}
      {blockDataUpdates}
      bind:wasTrackerPaused
      bind:this={trackerElm}
      on:freezeCurrentLocation={freezeTrackerPosition}
      on:statisticsSaved={() => {
        if (!blockDataUpdates) {
          scheduleReplication(StorageDataType.STATISTICS);
        }
      }}
      {userPausedTracking}
    on:trackerAvailable={() => (showTrackerIcon = true)}
      on:trackerMenuClosed={() => {
        if (!wasTrackerPaused) {
          isTrackerPaused$.next(false);
        }

        isTrackerMenuOpen$.next(false);

        bookCompleted = false;
      }}
    />
  {/if}
  <StyleSheetRenderer styleSheet={$bookData$.styleSheet} />
  <div style:padding-top={bannerReserve ? `${bannerReserve}px` : null}>
    <BookReader
      htmlContent={$bookData$.htmlContent}
      language={effectiveLanguage}
      width={$containerViewportWidth$ ?? 0}
      height={($containerViewportHeight$ ?? 0) - (isPaginated || $verticalMode$ ? bannerReserve : 0)}
      {fontFeatureSettings}
      {verticalTextOrientation}
      prioritizeReaderStyles={$prioritizeReaderStyles$}
      enableTextJustification={$enableTextJustification$}
      enableTextWrapPretty={$enableTextWrapPretty$}
      verticalMode={$verticalMode$}
      fontColor={$themeOption$?.fontColor}
      backgroundColor={$backgroundColor$}
      hintFuriganaFontColor={$themeOption$?.hintFuriganaFontColor}
      hintFuriganaShadowColor={$themeOption$?.hintFuriganaShadowColor}
      fontFamilyGroupOne={$fontFamilyGroupOne$}
      fontFamilyGroupTwo={$fontFamilyGroupTwo$}
      fontWeight={$fontWeight$}
      fontSize={$fontSize$}
      lineHeight={$lineHeight$}
      textIndentation={$textIndentation$}
      textMarginMode={$textMarginMode$}
      textMarginValue={$textMarginValue$}
      hideSpoilerImage={$hideSpoilerImage$}
      hideFurigana={$hideFurigana$}
      furiganaStyle={$furiganaStyle$}
      viewMode={$viewMode$}
      secondDimensionMaxValue={$secondDimensionMaxValue$}
      {firstDimensionMargin}
      autoPositionOnResize={$autoPositionOnResize$}
      avoidPageBreak={$avoidPageBreak$}
      pageColumns={$pageColumns$}
      autoBookmark={$autoBookmark$}
      autoBookmarkTime={$autoBookmarkTime$}
      multiplier={$multiplier$}
      bind:exploredCharCount
      bind:bookCharCount
      bind:isBookmarkScreen
      bind:bookmarkData
      bind:autoScroller
      bind:autoReader
      bind:currentSectionIndex
      bind:sectionStartCharCount
      bind:bookmarkManager
      bind:pageManager
      bind:customReadingPoint
      bind:customReadingPointTop
      bind:customReadingPointLeft
      bind:customReadingPointScrollOffset
      bind:customReadingPointRange
      bind:showCustomReadingPoint
      on:bookmark={() => bookmarkPage()}
      on:trackerPause={() => pauseTracker(true)}
      on:contentChange={() => scheduleHighlightRender($hlStore$)}
    />
  </div>
  {$initBookmarkData$ ?? ''}
  {$setBackgroundColor$ ?? ''}
  {$setWritingMode$ ?? ''}
  {$textSelector$ ?? ''}
  {$replicator$ ?? ''}
  {$autoStartTracker$ ?? ''}
{:else}
  {$leaveIfBookMissing$ ?? ''}
{/if}

{#if $tocIsOpen$ && $sectionData$}
  <div
    data-reader-panel
    class="writing-horizontal-tb fixed top-0 left-0 z-[60] flex h-full w-full max-w-xl flex-col justify-between"
    style:color={$themeOption$?.fontColor}
    style:background-color={$backgroundColor$}
    in:fly|local={{ x: -100, duration: 100, easing: quintInOut }}
    use:clickOutside={() => {
      if ($statisticsEnabled$ && !wasTrackerPaused) {
        isTrackerPaused$.next(false);
      }
      tocIsOpen$.next(false);
    }}
  >
    <BookToc
      sectionData={$sectionData$}
      verticalMode={$verticalMode$}
      {exploredCharCount}
      {wasTrackerPaused}
    />
  </div>
{/if}

{#if settingsDrawerOpen && ReaderSettingsDrawer}
  <svelte:component
    this={ReaderSettingsDrawer}
    bookLanguage={effectiveLanguage}
    on:close={() => (settingsDrawerOpen = false)}
    on:openFullSettings={({ detail }) => {
      settingsDrawerOpen = false;
      leaveReader(detail, false);
    }}
  />
{/if}

{#if aiDrawerOpen && $rawBookData$ && AiReaderDrawer}
  <svelte:component
    this={AiReaderDrawer}
    bookId={$rawBookData$.id}
    bookTitle={$rawBookData$.title}
    elementHtml={$rawBookData$.elementHtml}
    {exploredCharCount}
    {bookCharCount}
    initialInput={aiInitialInput}
    on:close={() => {
      aiDrawerOpen = false;
      aiInitialInput = '';
    }}
  />
{/if}

{#if bookTextEditorOpen && $rawBookData$}
  <BookTextEditorDialog
    bookTitle={$rawBookData$.title}
    source={bookTextEditorSource}
    originalSource={bookTextEditorOriginal}
    format={bookTextEditorFormat}
    recoveredFromHtml={bookTextEditorRecovered}
    saving={bookTextEditorSaving}
    on:save={({ detail }) => saveBookTextSource(detail.source)}
    on:cancel={() => (bookTextEditorOpen = false)}
  />
{/if}

{#if $highlightSidebarOpen$}
  <HighlightSidebar
    highlights={$hlStore$}
    sections={$sectionData$ || []}
    on:navigate={({ detail }) => handleHlNavigate(detail)}
    on:editMemo={({ detail }) => handleHlSidebarEditMemo(detail)}
    on:delete={({ detail }) => handleHlSidebarDelete(detail)}
    on:close={() => {
      if ($statisticsEnabled$ && !wasTrackerPaused) {
        isTrackerPaused$.next(false);
      }
      highlightSidebarOpen$.next(false);
    }}
  />
{/if}

<HighlightContextMenu
  x={hlMenuX}
  y={hlMenuY}
  visible={hlMenuVisible}
  mode={hlMenuMode}
  hasMemo={hlEditTarget?.memo ? true : false}
  aiAvailable={$rawBookData$ ? hasIndexableText($rawBookData$) : false}
  on:color={({ detail }) => handleHlColor(detail)}
  on:memo={handleHlMemoRequest}
  on:editMemo={handleHlEditMemoRequest}
  on:lookup={handleHlLookup}
  on:startHere={handleHlStartHere}
  on:copy={handleHlCopy}
  on:askAi={handleHlAskAi}
  on:delete={handleHlDelete}
  on:close={() => { hlMenuVisible = false; hlEditTarget = undefined; }}
/>

{#if dictPopupOpen}
  <DictPopup
    word={dictPopupWord}
    sentence={dictPopupSentence}
    bookTitle={$rawBookData$?.title ?? ''}
    x={dictPopupX}
    y={dictPopupY}
    on:close={() => (dictPopupOpen = false)}
  />
{/if}

{#if hlMemoDialogOpen}
  <HighlightMemoDialog
    memo={hlMemoText}
    selectedText={hlMemoSelectedText}
    tags={hlMemoTags}
    on:save={({ detail }) => handleHlMemoSave(detail)}
    on:cancel={() => { hlMemoDialogOpen = false; hlEditTarget = undefined; skipKeyDownListener$.next(false); }}
  />
{/if}

<HighlightMemoCard anchor={memoCardAnchor} memo={memoCardText} tags={memoCardTags} />

{#if showReaderImageGallery && BookReaderImageGallery}
  <svelte:component
    this={BookReaderImageGallery}
    fontColor={$themeOption$.fontColor}
    backgroundColor={$backgroundColor$}
    on:close={() => (showReaderImageGallery = false)}
  />
{/if}

{#if (isSelectingCustomReadingPoint && !$isMobile$) || (!isPaginated && showCustomReadingPoint)}
  <div
    class="fixed left-0 z-20 h-[1px] w-full border border-red-500"
    style:top={`${customReadingPointTop}px`}
  />
  <div
    class="fixed top-0 z-20 h-full w-[1px] border border-red-500"
    style:left={`${customReadingPointLeft}px`}
  />
{/if}

{#if $enableTapEdgeToFlip$ && isPaginated && !$skipKeyDownListener$}
  <button
    class="fixed left-0 z-10"
    on:click={$verticalMode$ ? () => pageManager?.nextPage() : () => pageManager?.prevPage()}
    style:height={tapButtonHeight}
    style:top={tapButtonTop}
    style:width={tapEdgeWidth}
  />
  <button
    class="fixed right-0 z-10"
    on:click={$verticalMode$ ? () => pageManager?.prevPage() : () => pageManager?.nextPage()}
    style:height={tapButtonHeight}
    style:top={tapButtonTop}
    style:width={tapEdgeWidth}
  />
  <!-- Visual edge-flip hint. Pointer-events disabled because the clickable
       target is the big invisible button above; the chevron just signals
       "this side flips a page". -->
  {#if leftHintVisible}
    <div
      class="edge-flip-hint left"
      style:top={tapButtonTop}
      style:left="0.75rem"
      transition:fade={{ duration: 180 }}
    >
      <Fa icon={$verticalMode$ ? faChevronRight : faChevronLeft} />
    </div>
  {/if}
  {#if rightHintVisible}
    <div
      class="edge-flip-hint right"
      style:top={tapButtonTop}
      style:right="0.75rem"
      transition:fade={{ duration: 180 }}
    >
      <Fa icon={$verticalMode$ ? faChevronLeft : faChevronRight} />
    </div>
  {/if}
{/if}

{#if showSpinner}
  <div class="fixed inset-0 flex flex-col h-full w-full items-center justify-center gap-6">
    <Fa icon={faSpinner} spin class="text-7xl" />
    {#if loadProgress.stage !== 'idle' && loadProgress.stage !== 'done'}
      <div class="w-72 flex flex-col gap-2 items-center">
        <div class="text-sm opacity-75 tabular-nums">
          {$t(STAGE_LABELS[loadProgress.stage].labelKey)}
          <span class="opacity-60">· {loadProgress.pct}%</span>
        </div>
        <div class="w-full h-1.5 rounded bg-current/20 overflow-hidden">
          <div
            class="h-full rounded transition-[width] duration-150"
            style="width:{loadProgress.pct}%;background:var(--accent-color, #5f7e7b)"
          ></div>
        </div>
      </div>
    {/if}
  </div>
{/if}

<!-- The footer reads in the theme's own text colour. It used the legacy
     tooltipTextFontColor, which no theme sets, so every theme got the same
     dark teal at 70%: 1.3–3.5:1 against the page, close to invisible on the
     dark themes. Any opacity below the text colour's own drops some themes
     under 4.5:1 again (sage-green's body text is 5.3:1). -->
<div
  id="ttu-page-footer"
  tabindex="0"
  role="button"
  class="writing-horizontal-tb fixed bottom-0 left-0 z-10 flex h-8 w-full items-center justify-between text-xs leading-none"
  style:color={$themeOption$?.fontColor}
  on:click={() => (showFooter = !showFooter)}
  on:keyup={activateOnKeyup}
>
  <div class="flex h-full">
    {#if showTrackerIcon}
      <div
        role="button"
        title={($isTrackerPaused$ ? $t('readerFooter.statsMenuPaused') : $t('readerFooter.statsMenu')) +
          (frozenPosition > -1 ? $t('readerFooter.statsFrozen') : '')}
        class="flex h-full w-8 items-center justify-center text-sm sm:text-lg"
        class:text-danger={$isTrackerPaused$}
        class:animate-pulse={frozenPosition > -1}
        use:multiClickHandler={[trackerSingleClickHandler, trackerDblClickHandler]}
      >
        <!-- A stopwatch, not ▶ / ⏸: that pair is the typewriter's, one corner
             over, and starting playback resumes tracking — so pressing play
             flipped this one too, and it read as a second play button. Paused
             still shows as text-danger. -->
        <Fa icon={faStopwatch} />
      </div>
    {/if}
    {#if dataToReplicate.length}
      <div
        tabindex="0"
        role="button"
        class="flex h-full w-8 items-center justify-center text-sm sm:text-lg"
        class:text-danger={externalStorageErrors > 1}
        class:animate-pulse={externalStorageErrors > 1 || isReplicating}
        on:click|stopPropagation={() => {
          if ($statisticsEnabled$) {
            wasTrackerPaused = $isTrackerPaused$;
            isTrackerPaused$.next(true);
          }

          executeReplication(false).finally(() => {
            if ($statisticsEnabled$ && !wasTrackerPaused) {
              isTrackerPaused$.next(false);
            }
          });
        }}
        on:keyup={activateOnKeyup}
      >
        <Fa icon={faCloudBolt} />
      </div>
    {/if}
  </div>
  {#if showFooter && bookCharCount}
    {@const currentProgress = [
      $showCharacterCounter$ ? `${exploredCharCount} / ${bookCharCount}` : '',
      $showPercentage$ ? `${((exploredCharCount / bookCharCount) * 100).toFixed(2)}%` : '',
      $showFooterChapterCharacterCounter$ || $showFooterChapterPercentage$ ? 'T' : ''
    ]
      .filter(Boolean)
      .join(' ')}
    <div
      tabindex="0"
      role="button"
      title={$t('readerFooter.copyProgress')}
      class="writing-horizontal-tb fixed bottom-2 right-2 z-10 text-xs leading-none select-none whitespace-pre"
      class:invisible={!$showCharacterCounter$ &&
        !$showPercentage$ &&
        !$showFooterChapterCharacterCounter$ &&
        !$showFooterChapterPercentage$}
      style:color={$themeOption$?.fontColor}
      on:click|stopPropagation={({ target }) => {
        if (!$showCharacterCounter$ && !$showPercentage$) {
          return;
        }

        copyCurrentProgress(currentProgress.replace(/ T$/, ''));

        if (target instanceof HTMLElement) {
          pulseElement(target.parentElement || target, 'add', 0.5, 500);
        }
      }}
      on:keyup={activateOnKeyup}
    >
      <span class="mr-4" class:invisible={!footerChapterProgress}>{footerChapterProgress}</span>
      <span class:invisible={!$showCharacterCounter$ && !$showPercentage$}>{currentProgress}</span>
    </div>
  {/if}
</div>

{#if bookCompleted}
  <BookCompletionConfetti {confettiWidthModifier} {confettiMaxRuns} {window} />
{/if}

<svelte:window
  on:keydown={onKeydown}
  on:beforeunload={handleUnload}
  on:pointermove={onWindowPointerMove}
  on:wheel={suspendTtsFollow}
  on:touchmove={suspendTtsFollow}
  on:resize={() => {
    if ($statisticsEnabled$ && !$isTrackerPaused$) {
      pauseTracker();

      merge(fromEvent(document, PAGE_CHANGE), timer(1000))
        .pipe(debounceTime(1000), take(1))
        .subscribe(() => {
          restartTrackerAfterCharacterChangeOrTime(1000);
        });
    }
  }}
/>

<style lang="scss">
  // Top is BANNER_TOP_REM: below the 2.5rem reader header, not over its book
  // title. A column so an OCR banner and its correction banner stack instead
  // of overlapping; the strip itself lets clicks through to the page.
  .reader-banners {
    position: fixed;
    top: calc(env(safe-area-inset-top, 0px) + 3.1rem);
    inset-inline: 0;
    z-index: 25;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.5rem;
    pointer-events: none;
    > :global(*) {
      pointer-events: auto;
    }
  }

  // Visual page-flip hint that fades in when the cursor enters the edge
  // tap zone. Pure UX: the wider invisible button under it handles the
  // actual click. `pointer-events: none` keeps it out of selection / drag
  // paths so reading and highlighting feel untouched.
  .edge-flip-hint {
    position: fixed;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 2.4rem;
    height: 2.4rem;
    border-radius: 999px;
    background: rgba(0, 0, 0, 0.32);
    color: rgba(255, 255, 255, 0.88);
    font-size: 1.1rem;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
    z-index: 11;
    pointer-events: none;
    backdrop-filter: blur(4px);
    -webkit-backdrop-filter: blur(4px);
    // Vertical center inside the tap-button band (tapButtonTop -> bottom);
    // translateY moves the chevron off the band's top to its visual middle.
    transform: translateY(40vh);
  }
</style>
