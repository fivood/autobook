<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import { loadFile, type LoadedText } from '$lib/load-file';
  import type { ParsedPdf } from '$lib/load-pdf';
  import { parseText, type ParsedBook } from '$lib/parse-text';
  import { pdfPageShell } from '$lib/pdf-page-shell';
  import { addReadingSeconds, getTodayTotal, remote$, startSyncLoop } from '$lib/stats';
  import { formatDuration } from '$lib/format';
  import StatsSheet from '$lib/stats-sheet.svelte';
  import SyncSettings from '$lib/sync-settings.svelte';
  import SegmentBlock from '$lib/segment-block.svelte';
  import { createTypewriter, type TypewriterEngine } from '$lib/typewriter';
  import {
    acquireWakeLock,
    ensureVisibilityReacquire,
    releaseWakeLock,
    wakeLockSupported
  } from '$lib/wake-lock';
  import {
    formatOf,
    getPosition,
    hashContent,
    listRecent,
    removePosition,
    savePosition,
    type SavedPosition
  } from '$lib/persist';
  import { FORMAT_HUE, FORMAT_LABEL, type BookFormat } from '$lib/book-format';
  import { deleteStoredBook, getStoredBook, storeBook } from '$lib/book-store';
  import { t, tImmediate, locale$, LOCALES } from '$lib/i18n';

  const SPEED_KEY = 'tw-speed';
  const STOP_KEY = 'tw-stop-at-chapter';
  const RESUME_KEY = 'tw-auto-resume';
  const IMMERSIVE_KEY = 'tw-immersive';
  const READMODE_KEY = 'tw-read-mode';
  const EPUB_STYLE_KEY = 'tw-epub-style';

  let book: ParsedBook | undefined;
  /** PDF books take a parallel state slot — they don't share the
   * typewriter engine. `bookKind` is the discriminator the template
   * branches on. */
  let pdfBook: ParsedPdf | undefined;
  let pdfPageUrls: string[] = [];
  let pdfCurrentPage = 0;
  $: bookKind = pdfBook ? 'pdf' : book ? 'text' : 'none';
  let title = '';
  /** What reading time is recorded under — see LoadedText.statsTitle. */
  let statsTitle = '';
  let bookHash = '';
  let engine: TypewriterEngine | undefined;
  let revealed = 0;
  let total = 0;
  let playing = false;
  let chapterIdx = 0;
  let speed = 8;
  let stopAtChapter = false;
  /** Draw an EPUB's own bold / italic / alignment (see load-epub.ts). */
  let epubStyle = false;
  let viewport: HTMLDivElement;
  /** EPUB side-channels: asset key → blob URL, and footnote id → body text.
   * Neither is persisted — reopening re-extracts them from the cached
   * original file, which is also what keeps blob URLs from outliving the
   * book they belong to. */
  let imageUrls = new Map<string, string>();
  let noteBodies = new Map<string, string>();
  /** Footnote currently shown in the sheet; '' = closed. */
  let openNote = '';
  let recents: Array<SavedPosition & { hash: string }> = [];
  let busy = false;
  let error = '';
  let syncOpen = false;
  let statsOpen = false;
  let tickTimer: ReturnType<typeof setInterval> | undefined;
  let todaySeconds = 0;
  // "吃饭看书" tweaks: keep screen on while playing, resume on foreground,
  // tap viewport to pause / resume, hide chrome in immersive mode.
  let autoResumeOnVisible = true;
  let wasPlayingBeforeHide = false;
  let immersive = false;
  // Hidden bars can be shown briefly over the text, then auto-hide again.
  let chromeFlashUntil = 0;
  let chromeFlashTimer: ReturnType<typeof setTimeout> | undefined;
  /** Playback puts the bottom bar away and pausing leaves it away: only the
   * mini buttons or a swipe bring it back, so neither one moves the page. */
  let barAway = false;
  let tocOpen = false;
  // Before the derived flags: Svelte runs `$:` once per update, and what this
  // call assigns isn't visible to it as a dependency.
  $: if (playing) putBarAway();
  $: typewriterView = !!book && readMode === 'typewriter';
  $: flashing = Date.now() < chromeFlashUntil;
  $: chromeVisible = !immersive || flashing;
  $: barVisible = flashing || !(immersive || (barAway && typewriterView));
  /** 'typewriter' = char-by-char reveal driven by the engine (current
   * default); 'scroll' = render the whole book and let the user swipe
   * through it like a normal ebook. Stored separately from playing
   * state so flipping modes doesn't lose place. */
  let readMode: 'typewriter' | 'scroll' = 'typewriter';

  $: currentChapterTitle = book ? book.chapters[chapterIdx]?.title || '' : '';
  $: progressPct = total > 0 ? Math.round((revealed / total) * 100) : 0;

  /** Per-segment render state: reveal slice + a lookahead of pending text
   * after the cursor, laid out but hidden so lines don't reflow as it
   * reveals. Limits the lookahead window so very long paragraphs don't
   * dump the entire chapter on screen. */
  $: visibleSegments = book
    ? book.segments
        .filter((seg) => seg.startChar < revealed + 1500)
        .map((seg) => {
          const len = seg.text.length;
          if (seg.endChar <= revealed) return { seg, cut: len, pendingEnd: len, hasCursor: false };
          // `>` not `>=`: a seek landing exactly on a segment start (TOC jump,
          // restart) still needs the caret there, or requestScrollToCursor
          // finds nothing and leaves the view parked over hidden text.
          if (seg.startChar > revealed) {
            return {
              seg,
              cut: 0,
              pendingEnd: Math.max(0, Math.min(len, revealed + 800 - seg.startChar)),
              hasCursor: false
            };
          }
          const cut = revealed - seg.startChar;
          return { seg, cut, pendingEnd: Math.min(len, cut + 800), hasCursor: true };
        })
    : [];

  let visible = true;
  let lastTickMs = 0;
  /** Baseline for the chars-read delta pushed into stats each tick. Text
   * books use the typewriter's revealed count (monotonic); PDF books skip
   * chars entirely (their `revealed` is a page index) and set this to -1
   * as a sentinel. */
  let lastRevealedForTick = -1;

  // Manual-reading activity window. PDF and scroll-mode text books have no
  // `playing` state — the reader is "active" as long as the user keeps
  // touching / scrolling. Each interaction restarts a 3-minute window;
  // when it lapses we treat the book as idle: wake lock releases (screen
  // can dim, battery survives a forgotten open PDF) and reading seconds
  // stop accumulating (an abandoned tab no longer inflates stats).
  // 3 minutes ≈ the slowest realistic dwell on one PDF page or scroll
  // viewport before the next gesture.
  const INTERACTION_IDLE_MS = 3 * 60 * 1000;
  let recentlyInteracted = true;
  let interactionIdleTimer: ReturnType<typeof setTimeout> | undefined;

  function noteInteraction() {
    recentlyInteracted = true;
    if (interactionIdleTimer) clearTimeout(interactionIdleTimer);
    interactionIdleTimer = setTimeout(() => (recentlyInteracted = false), INTERACTION_IDLE_MS);
  }

  function onVisibilityChange() {
    visible = document.visibilityState === 'visible';
    // Reset the wall-clock anchor so resuming after a long background gap
    // doesn't dump the gap into reading time.
    if (visible) {
      lastTickMs = Date.now();
      // Re-acquire screen wake lock — the browser auto-releases on hide,
      // and the user came back to a paused-looking screen otherwise.
      if (playing && wakeLockSupported()) acquireWakeLock().catch(() => {});
      // Auto-resume if we were playing when the page got hidden (user
      // checked their phone for a message and came back to the book).
      if (autoResumeOnVisible && wasPlayingBeforeHide && !playing) {
        engine?.start();
      }
      wasPlayingBeforeHide = false;
    } else {
      wasPlayingBeforeHide = playing;
    }
  }

  onMount(async () => {
    // Web Share Target pickup: if the SW redirected here (/?shared=1) after a
    // share, grab the stashed blob and ingest it, then clear the stash. The
    // rest of onMount (prefs, listeners, sync) still runs so the reader UI is
    // fully wired even for a shared-file first open.
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('shared')) {
        const resp = await fetch('/__pending_share__');
        if (resp.ok) {
          const blob = await resp.blob();
          const name = resp.headers.get('x-filename') || 'shared';
          const cache = await caches.open('pending-share');
          await cache.delete('/__pending_share__');
          history.replaceState({}, '', location.pathname);
          await ingestFile(new File([blob], name));
        }
      }
    } catch {
      // best-effort: fall through to normal mount
    }
    speed = Number(localStorage.getItem(SPEED_KEY)) || 8;
    stopAtChapter = localStorage.getItem(STOP_KEY) === '1';
    epubStyle = localStorage.getItem(EPUB_STYLE_KEY) === '1';
    // Default both UX prefs ON — they're the whole point of the v1.14.2
    // mobile pass; user can flip in settings if disliked.
    const savedResume = localStorage.getItem(RESUME_KEY);
    autoResumeOnVisible = savedResume === null ? true : savedResume === '1';
    const savedImmersive = localStorage.getItem(IMMERSIVE_KEY);
    immersive = savedImmersive === '1';
    const savedMode = localStorage.getItem(READMODE_KEY);
    readMode = savedMode === 'scroll' ? 'scroll' : 'typewriter';
    prefsLoaded = true;
    recents = listRecent();
    startSyncLoop();
    visible = document.visibilityState === 'visible';
    document.addEventListener('visibilitychange', onVisibilityChange);
    ensureVisibilityReacquire();
    // scroll doesn't bubble, so listen in capture phase to hear the inner
    // reader containers; passive keeps momentum scrolling smooth.
    window.addEventListener('pointerdown', noteInteraction, { passive: true });
    window.addEventListener('wheel', noteInteraction, { passive: true });
    window.addEventListener('keydown', noteInteraction);
    window.addEventListener('scroll', noteInteraction, { passive: true, capture: true });
    noteInteraction();
  });

  onDestroy(() => {
    engine?.destroy();
    if (tickTimer) clearInterval(tickTimer);
    if (chromeFlashTimer) clearTimeout(chromeFlashTimer);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointerdown', noteInteraction);
      window.removeEventListener('wheel', noteInteraction);
      window.removeEventListener('keydown', noteInteraction);
      window.removeEventListener('scroll', noteInteraction, { capture: true } as EventListenerOptions);
    }
    if (interactionIdleTimer) clearTimeout(interactionIdleTimer);
    releaseWakeLock().catch(() => {});
  });

  // Wall-clock-aware tick: count actual elapsed seconds since last tick, but
  // cap each tick at 2s so a throttled background timer can't dump a 30-second
  // delta on the next firing. Only counts while the page is visible AND the
  // typewriter is actively revealing — paused or backgrounded reading doesn't
  // contribute, and a sleeping screen doesn't either.
  // Reading time accumulates while:
  //   - typewriter book is actively revealing (`playing`), or
  //   - a manually-paged book (PDF, or text in scroll mode) is open in the
  //     foreground AND the user has interacted within the idle window —
  //     otherwise a PDF left open overnight would hold the wake lock and
  //     rack up fake reading hours, while a scroll-mode text book (the
  //     hands-on reading case) previously got neither wake lock nor stats.
  // The visible + title guards still apply so a backgrounded tab doesn't
  // contribute and a no-book landing page doesn't either.
  $: manualReading = bookKind === 'pdf' || (bookKind === 'text' && readMode === 'scroll');
  $: readingActive = title !== '' && visible && (playing || (manualReading && recentlyInteracted));
  $: if (typeof window !== 'undefined') {
    if (readingActive) {
      if (!tickTimer) {
        lastTickMs = Date.now();
        // Baseline for the chars delta; typewriter's `revealed` grows
        // monotonically as characters get revealed. PDF mode uses `revealed`
        // as a page index, so we deliberately skip chars for that case.
        lastRevealedForTick = bookKind === 'text' ? revealed : -1;
        tickTimer = setInterval(() => {
          const now = Date.now();
          const elapsedMs = Math.min(now - lastTickMs, 2000);
          lastTickMs = now;
          const seconds = Math.round(elapsedMs / 1000);
          let charsDelta = 0;
          if (bookKind === 'text' && lastRevealedForTick >= 0) {
            const raw = revealed - lastRevealedForTick;
            // Cap per-tick delta so a user-initiated seek (jump chapters etc.)
            // doesn't dump thousands of "read" chars into today's totals.
            // Typewriter tops out at 60 chars/sec; 200 leaves generous slack.
            const cap = Math.max(1, seconds) * 200;
            charsDelta = raw > cap ? 0 : Math.max(0, raw);
            lastRevealedForTick = revealed;
          }
          if (seconds > 0) {
            addReadingSeconds(statsTitle, seconds, charsDelta, playing);
            todaySeconds = getTodayTotal(statsTitle, $remote$);
          }
        }, 1000);
      }
    } else if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = undefined;
    }
  }

  $: if (title) {
    todaySeconds = getTodayTotal(statsTitle, $remote$);
  }

  $: if (engine) engine.setSpeed(speed);
  $: if (engine) engine.setStopAtChapter(stopAtChapter);

  // Reactive blocks run at component init, before onMount — unguarded, this
  // wrote the defaults over every saved pref before they were read back.
  let prefsLoaded = false;
  $: if (browser() && prefsLoaded) {
    localStorage.setItem(SPEED_KEY, String(speed));
    localStorage.setItem(STOP_KEY, stopAtChapter ? '1' : '0');
    localStorage.setItem(EPUB_STYLE_KEY, epubStyle ? '1' : '0');
    localStorage.setItem(RESUME_KEY, autoResumeOnVisible ? '1' : '0');
    localStorage.setItem(IMMERSIVE_KEY, immersive ? '1' : '0');
    localStorage.setItem(READMODE_KEY, readMode);
  }

  // Drive the wake lock from the readingActive flag — typewriter while
  // playing, manual reading (PDF / scroll mode) while recently interacted.
  // Acquire is a no-op on browsers without the API; degrades to "screen
  // dims like today".
  $: if (browser()) {
    if (readingActive) {
      acquireWakeLock().catch(() => {});
    } else {
      releaseWakeLock().catch(() => {});
    }
  }

  function browser() {
    return typeof window !== 'undefined';
  }

  let pendingCover: string | undefined;
  /** Format of the book currently open, carried from `loadFile` to the
   * debounced save so the recents list can label it. */
  let pendingFormat: BookFormat | undefined;

  /** Only the hue varies per format; lightness and saturation are decided in
   * CSS so `prefers-color-scheme` can flip them without any JS. Unknown
   * (legacy entry) gets a neutral hue that the stylesheet also desaturates. */
  function fmtVars(format: BookFormat | undefined): string {
    return `--fmt-h:${format ? FORMAT_HUE[format] : 220};--fmt-s-scale:${format ? 1 : 0.25}`;
  }

  /** Resolve the format once per row. Doing it here rather than in the markup
   * keeps the template free of non-null assertions, which Svelte's expression
   * parser rejects. */
  $: recentRows = recents.map((r) => {
    const fmt = formatOf(r);
    return {
      ...r,
      fmtLabel: fmt ? FORMAT_LABEL[fmt] : '',
      fmtStyle: fmtVars(fmt)
    };
  });

  let pdfLoadProgress = '';

  async function handleFile(ev: Event) {
    const input = ev.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    await ingestFile(file);
    input.value = '';
  }

  /** Shared loader used by the file picker AND the drag-drop dropzone
   * AND the resume-from-recent path (which feeds back a File built
   * from a cached IDB blob). Sets busy / progress / error and
   * dispatches to PDF or text loader based on the discriminator
   * returned by loadFile. */
  async function ingestFile(file: File) {
    busy = true;
    error = '';
    pdfLoadProgress = '';
    try {
      const loaded = await loadFile(file, (loadedPages, totalPages) => {
        pdfLoadProgress = tImmediate('ingest.pdfProgress', { loaded: loadedPages, total: totalPages });
      });
      pendingFormat = loaded.format;
      if (loaded.kind === 'pdf') {
        await openPdf(loaded.pdf);
      } else {
        pendingCover = loaded.coverDataUrl;
        await loadBook(loaded.title, loaded);
      }
      // Cache the original Blob so "最近阅读" can reopen without
      // re-prompting for the file. Fire-and-forget; storage quota
      // errors don't break the open flow.
      if (bookHash) {
        storeBook(bookHash, title, file, file.name).catch((err) => {
          console.warn('[book-store] save failed', err);
        });
      }
    } catch (e: any) {
      error = tImmediate('ingest.readFail', { err: e?.message || e });
    } finally {
      busy = false;
      pdfLoadProgress = '';
    }
  }

  // Drag-and-drop on the landing page. Desktop browsers / iPad with a
  // file picker can drop a book onto the window; mobile fingers fall
  // back to the existing tap-to-pick button.
  let dragOver = false;
  function onDragEnter(ev: DragEvent) {
    if (!ev.dataTransfer) return;
    if (![...ev.dataTransfer.types].includes('Files')) return;
    ev.preventDefault();
    dragOver = true;
  }
  function onDragOver(ev: DragEvent) {
    if (!ev.dataTransfer) return;
    if (![...ev.dataTransfer.types].includes('Files')) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'copy';
  }
  function onDragLeave(ev: DragEvent) {
    // Only clear when the cursor truly leaves the drop target — leave
    // events also fire when crossing into a child element. Check that
    // the new relatedTarget isn't inside the landing area.
    const next = ev.relatedTarget as Node | null;
    if (next && (ev.currentTarget as HTMLElement).contains(next)) return;
    dragOver = false;
  }
  async function onDrop(ev: DragEvent) {
    dragOver = false;
    ev.preventDefault();
    const file = ev.dataTransfer?.files?.[0];
    if (!file) return;
    if (busy) return;
    await ingestFile(file);
  }

  async function openPdf(parsed: ParsedPdf) {
    closeAnyBook();
    pdfBook = parsed;
    title = parsed.title;
    statsTitle = parsed.statsTitle;
    pdfPageUrls = parsed.pages.map((p) => URL.createObjectURL(p.imageBlob));
    total = parsed.pages.length;
    bookHash = await hashContent(`pdf:${title}:${total}:${parsed.totalChars}`);
    const saved = getPosition(bookHash);
    pdfCurrentPage =
      saved?.page != null && saved.page < total
        ? saved.page
        : saved?.revealed && saved.revealed < total
        ? saved.revealed
        : 0;
    revealed = pdfCurrentPage;
    recents = listRecent();
    await tick();
    requestScrollToPdfPage(pdfCurrentPage);
  }

  /** Tear down typewriter / PDF state cleanly. Always run before
   * switching to a different book so blob URLs from the prior PDF get
   * revoked and the engine stops ticking. */
  function closeAnyBook() {
    engine?.destroy();
    engine = undefined;
    book = undefined;
    for (const url of imageUrls.values()) URL.revokeObjectURL(url);
    imageUrls = new Map();
    noteBodies = new Map();
    openNote = '';
    if (pdfPageUrls.length) {
      for (const u of pdfPageUrls) URL.revokeObjectURL(u);
      pdfPageUrls = [];
    }
    pdfBook = undefined;
    pdfCurrentPage = 0;
    revealed = 0;
    total = 0;
    playing = false;
    barAway = false;
    tocOpen = false;
  }

  /** The key a text book's place and cached file are saved under. */
  function textBookHash(loaded: LoadedText, parsed?: ParsedBook): Promise<string> {
    if (loaded.identityText !== undefined) {
      return hashContent(parseText(loaded.identityText).flatText);
    }
    return hashContent((parsed ?? parseText(loaded.text)).flatText);
  }

  async function loadBook(name: string, loaded: LoadedText) {
    closeAnyBook();
    const parsed = parseText(loaded.text);
    if (!parsed.totalChars) {
      error = tImmediate('ingest.noReadableContent');
      return;
    }
    title = name;
    statsTitle = loaded.statsTitle;
    // The cache-miss resume path comes here without ingestFile().
    pendingFormat = loaded.format;
    book = parsed;
    total = parsed.totalChars;
    bookHash = await textBookHash(loaded, parsed);
    // ponytail: a Markdown place saved before formatting was rendered counts
    // characters of the old plain conversion, so it lands a little off (about
    // one character per wrapped line) on the first open, then saves anew.
    const saved = getPosition(bookHash);
    revealed = saved?.revealed && saved.revealed < total ? saved.revealed : 0;
    chapterIdx = 0;

    // Blob URLs are minted after closeAnyBook() has revoked the last book's,
    // so the map is never a mix of two books' assets.
    if (loaded.images) {
      imageUrls = new Map([...loaded.images].map(([key, blob]) => [key, URL.createObjectURL(blob)]));
    }
    noteBodies = loaded.notes ?? new Map();

    engine = createTypewriter({ total, speed });
    engine.setStopAtChapter(stopAtChapter);
    engine.setChapterBoundaries(parsed.chapters.map((c) => c.startChar));
    engine.seek(revealed);
    engine.state.subscribe((s) => {
      revealed = s.revealed;
      total = s.total;
      playing = s.playing;
      chapterIdx = s.chapterIdx;
      persistDebounced();
      requestScrollToCursor();
    });

    recents = listRecent();
    await tick();
    // Scroll mode has no caret to scroll to; without this a book opened in
    // scroll mode showed its first page, and the first swipe saved that.
    if (readMode === 'scroll') requestScrollToRevealed();
    else requestScrollToCursor();
  }

  let persistTimer: ReturnType<typeof setTimeout> | undefined;
  function persistDebounced() {
    if (!bookHash) return;
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      const existing = getPosition(bookHash);
      // Cover from this session beats any older sniff; otherwise keep the
      // previously saved cover so re-uploading without the original file
      // doesn't drop the thumbnail.
      const coverDataUrl =
        (pdfBook?.coverDataUrl as string | undefined) ||
        pendingCover ||
        existing?.coverDataUrl;
      // Same "this session wins, else keep what was stored" rule as the
      // cover: resuming from a cached blob re-runs the loader, but a book
      // saved before this field existed must not lose it on a plain
      // position update.
      const format = pendingFormat || existing?.format;
      if (pdfBook) {
        savePosition(bookHash, {
          title,
          revealed: pdfCurrentPage,
          total: pdfBook.pages.length,
          updatedAt: Date.now(),
          preview: tImmediate('ingest.pdfPreview', { n: pdfBook.pages.length }),
          kind: 'pdf',
          page: pdfCurrentPage,
          format: 'pdf',
          ...(coverDataUrl ? { coverDataUrl } : {})
        });
      } else if (book) {
        savePosition(bookHash, {
          title,
          revealed,
          total,
          updatedAt: Date.now(),
          preview: book.flatText.slice(0, 60).replace(/\n/g, ' '),
          kind: 'text',
          ...(format ? { format } : {}),
          ...(coverDataUrl ? { coverDataUrl } : {})
        });
      }
      recents = listRecent();
    }, 400);
  }

  let scrollRaf = 0;
  function requestScrollToCursor() {
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      // The caret lives inside SegmentBody now, so find it rather than
      // threading a binding out through an {#each}.
      const cursorEl = viewport?.querySelector('.cursor');
      if (!viewport || !cursorEl) return;
      const cursorRect = cursorEl.getBoundingClientRect();
      const vpRect = viewport.getBoundingClientRect();
      const targetTop = cursorRect.top - vpRect.top + viewport.scrollTop;
      const desired = targetTop - viewport.clientHeight * 0.55;
      viewport.scrollTo({ top: Math.max(0, desired), behavior: 'smooth' });
    });
  }

  /** Scroll the PDF viewport so the requested page sits at the top of
   * the visible area. Used both on initial resume and when jumping via
   * the page indicator. */
  function requestScrollToPdfPage(idx: number) {
    requestAnimationFrame(() => {
      if (!viewport) return;
      const target = viewport.querySelector(`[data-pdf-page-index="${idx}"]`);
      if (!target) return;
      const r = (target as HTMLElement).getBoundingClientRect();
      const vp = viewport.getBoundingClientRect();
      const top = r.top - vp.top + viewport.scrollTop;
      viewport.scrollTo({ top: Math.max(0, top - 8), behavior: 'instant' as ScrollBehavior });
    });
  }

  /** Update `pdfCurrentPage` based on which page wrapper sits closest
   * to the top of the viewport. Throttled via rAF so a continuous
   * scroll doesn't fire 60 times per second. */
  let pdfScrollRaf = 0;
  function onPdfScroll() {
    if (!pdfBook || pdfScrollRaf) return;
    pdfScrollRaf = requestAnimationFrame(() => {
      pdfScrollRaf = 0;
      if (!viewport || !pdfBook) return;
      const wraps = viewport.querySelectorAll<HTMLElement>('[data-pdf-page-index]');
      const vpTop = viewport.scrollTop;
      let best = 0;
      let bestDist = Infinity;
      for (const w of wraps) {
        const dist = Math.abs(w.offsetTop - vpTop);
        if (dist < bestDist) {
          bestDist = dist;
          best = +(w.dataset.pdfPageIndex || 0);
        }
      }
      if (best !== pdfCurrentPage) {
        pdfCurrentPage = best;
        revealed = best;
        persistDebounced();
      }
    });
  }

  function togglePlay() {
    engine?.toggle();
  }

  /** Open the footnote sheet. Stops the typewriter first — the reader
   * broke off to read a note, and letting it run on would cost them the
   * line they were on. */
  function showNote(id: string) {
    if (!noteBodies.has(id)) return;
    engine?.stop();
    openNote = id;
  }

  function toggleReadMode() {
    if (!book) {
      readMode = readMode === 'typewriter' ? 'scroll' : 'typewriter';
      return;
    }
    if (readMode === 'typewriter') {
      // Going to scroll. Stop the typewriter, freeze position, scroll
      // the rendered viewport so the current `revealed` is near the top.
      engine?.stop();
      readMode = 'scroll';
      requestAnimationFrame(() => requestScrollToRevealed());
    } else {
      // Going back to typewriter. Use the scroll-derived `revealed` as
      // the engine's new starting point so the cursor lands where the
      // eye left off.
      readMode = 'typewriter';
      engine?.seek(revealed);
      requestAnimationFrame(() => requestScrollToCursor());
    }
  }

  /** Scroll the text viewport so the segment containing `revealed`
   * sits near the top — used when flipping into scroll mode so the
   * user doesn't lose place. */
  function requestScrollToRevealed() {
    if (!viewport || !book) return;
    // Find the first segment whose endChar > revealed (i.e. the one
    // currently being read), then look up its rendered element by data
    // attribute and bring it into view.
    const seg = book.segments.find((s) => s.endChar > revealed);
    if (!seg) return;
    const target = viewport.querySelector<HTMLElement>(`[data-seg-start="${seg.startChar}"]`);
    if (!target) return;
    const frac = seg.text.length ? (revealed - seg.startChar) / seg.text.length : 0;
    const y = target.offsetTop - viewport.offsetTop + frac * target.offsetHeight;
    viewport.scrollTo({ top: Math.max(0, y - SCROLL_PROBE), behavior: 'instant' as ScrollBehavior });
  }

  /** Scroll mode maps a character to a height inside its segment, both ways
   * through the same line SCROLL_PROBE px below the viewport top, so a round
   * trip (mode switch, reopen) lands on the character it left. Positions are
   * offsetTop minus the viewport's own: the segments' offsetParent is
   * .reader, so raw offsetTop was off by the top bar's height. */
  const SCROLL_PROBE = 16;

  /** Recompute `revealed` from current scroll position in scroll mode.
   * Finds the segment whose rendered top crossed the viewport top and
   * estimates how many chars into it the reader has likely got. */
  let scrollModeRaf = 0;
  function onScrollModeScroll() {
    if (readMode !== 'scroll' || !book || scrollModeRaf) return;
    scrollModeRaf = requestAnimationFrame(() => {
      scrollModeRaf = 0;
      if (!viewport || !book) return;
      const probe = viewport.scrollTop + SCROLL_PROBE;
      const base = viewport.offsetTop;
      const wraps = viewport.querySelectorAll<HTMLElement>('[data-seg-start]');
      let bestSeg: HTMLElement | undefined;
      for (const w of wraps) {
        if (w.offsetTop - base > probe) break;
        bestSeg = w;
      }
      if (!bestSeg) return;
      const startChar = +(bestSeg.dataset.segStart || 0);
      // The segment's rendered height maps linearly to its char length.
      const segHeight = bestSeg.offsetHeight || 1;
      const frac = Math.min(1, Math.max(0, (probe - (bestSeg.offsetTop - base)) / segHeight));
      const seg = book.segments.find((s) => s.startChar === startChar);
      const segChars = seg ? seg.text.length : 0;
      // round, not floor: scrollTop snaps to device pixels, and floor turned
      // that sub-pixel loss into a character lost on every round trip.
      const into = Math.round(frac * segChars);
      const nextRevealed = Math.min(total, startChar + into);
      if (nextRevealed !== revealed) {
        revealed = nextRevealed;
        if (book && book.chapters.length) {
          chapterIdx = book.chapters.reduce(
            (acc, ch, i) => (ch.startChar <= revealed ? i : acc),
            0
          );
        }
        persistDebounced();
      }
    });
  }

  // Tap-anywhere-on-reading-area toggle. Greasy / one-handed friendly —
  // small play button bottom-center is too far to thumb-reach. We detect
  // a "tap" as a pointerdown→up within 8px movement and 300ms; anything
  // longer or further is treated as a scroll gesture and lets the
  // browser handle it.
  let tapDownX = 0;
  let tapDownY = 0;
  let tapDownT = 0;
  let tapDownScrollTop = 0;
  function onViewportPointerDown(ev: PointerEvent) {
    tapDownX = ev.clientX;
    tapDownY = ev.clientY;
    tapDownT = ev.timeStamp;
    tapDownScrollTop = viewport?.scrollTop ?? 0;
  }
  function onViewportPointerUp(ev: PointerEvent) {
    const dx = Math.abs(ev.clientX - tapDownX);
    const dy = Math.abs(ev.clientY - tapDownY);
    const dt = ev.timeStamp - tapDownT;
    const scrollMoved = Math.abs((viewport?.scrollTop ?? 0) - tapDownScrollTop) > 4;
    if (dx > 10 || dy > 10 || dt > 350 || scrollMoved) return;
    // A tap on typewriter text only ever plays or pauses, full screen
    // included: showing the bars first covered the text and made every
    // pause two taps. The mini buttons are the way to the bars there.
    if (typewriterView) {
      togglePlay();
      return;
    }
    // Manual-reading surfaces (PDF, scroll mode) have no play/pause
    // concept — tap only reveals the bars in immersive mode.
    // Selection still works because the text layer spans capture
    // pointer events before bubbling here.
    if (immersive && !chromeVisible) flashChrome();
  }

  function flashChrome(ms = 2400) {
    chromeFlashUntil = Date.now() + ms;
    clearTimeout(chromeFlashTimer);
    chromeFlashTimer = setTimeout(() => {
      // Don't pull the chapter list away from someone reading it.
      if (tocOpen && typewriterView) flashChrome(ms);
      else chromeFlashUntil = 0;
    }, ms + 100);
  }

  function putBarAway() {
    barAway = true;
    tocOpen = false;
    chromeFlashUntil = 0;
    clearTimeout(chromeFlashTimer);
  }

  /** Mini menu button: stays while paused, leaves by itself otherwise. */
  function showBar() {
    if (immersive || playing) flashChrome(4000);
    else barAway = false;
  }

  // Swipe the bottom bar down to go full screen (both bars away), up to pin
  // them back — e.g. after a tap has flashed them in full screen. The TOC
  // floats inside the bar and scrolls, so a drag that starts there is its own.
  let barDownX = 0;
  let barDownY = 0;
  let barTracking = false;
  function onBarPointerDown(ev: PointerEvent) {
    barTracking = !(ev.target as Element).closest('.toc');
    barDownX = ev.clientX;
    barDownY = ev.clientY;
    // A flashed bar would slide away under a slow thumb mid-swipe.
    if (flashing) flashChrome(4000);
  }
  function onBarPointerUp(ev: PointerEvent) {
    if (!barTracking) return;
    barTracking = false;
    const dx = ev.clientX - barDownX;
    const dy = ev.clientY - barDownY;
    if (Math.abs(dy) < 40 || Math.abs(dy) < Math.abs(dx) * 1.5) return;
    immersive = dy > 0;
    barAway = false;
    chromeFlashUntil = 0;
    clearTimeout(chromeFlashTimer);
  }

  function toggleImmersive() {
    immersive = !immersive;
    if (!immersive) chromeFlashUntil = 0;
  }

  function bumpSpeed(delta: number) {
    speed = Math.max(1, Math.min(60, speed + delta));
  }

  async function resumeFromRecent(item: SavedPosition & { hash: string }) {
    // Cache hit: re-ingest from the stored Blob — instant resume, no
    // file picker.
    try {
      const stored = await getStoredBook(item.hash);
      if (stored) {
        const file = new File([stored.blob], stored.fileName, {
          type: stored.blob.type
        });
        await ingestFile(file);
        return;
      }
    } catch (err) {
      console.warn('[book-store] read failed, falling back to picker', err);
    }
    // Cache miss (legacy recents from before book-store landed, or
    // IDB unavailable): fall back to asking for the file.
    busy = true;
    try {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept =
        item.kind === 'pdf' ? '.pdf' : '.txt,.epub,.md,.markdown,.pdf';
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) return;
        try {
          const loaded = await loadFile(file, (p, t) => {
            pdfLoadProgress = tImmediate('ingest.pdfProgress', { loaded: p, total: t });
          });
          if (loaded.kind === 'pdf') {
            const h = await hashContent(
              `pdf:${loaded.pdf.title}:${loaded.pdf.pages.length}:${loaded.pdf.totalChars}`
            );
            if (h !== item.hash) {
              error = tImmediate('ingest.hashMismatch');
              return;
            }
            await openPdf(loaded.pdf);
          } else {
            const h = await textBookHash(loaded);
            if (h !== item.hash) {
              error = tImmediate('ingest.hashMismatch');
              return;
            }
            await loadBook(item.title, loaded);
          }
        } catch (e: any) {
          error = tImmediate('ingest.readFail', { err: e?.message || e });
        }
      };
      input.click();
    } finally {
      busy = false;
    }
  }

  function deleteRecent(hash: string) {
    removePosition(hash);
    deleteStoredBook(hash).catch(() => {
      // best-effort cleanup; if IDB fails we just orphan a blob
    });
    recents = listRecent();
  }

  function jumpToChapter(idx: number) {
    if (!book || !engine) return;
    engine.seek(book.chapters[idx].startChar);
    tocOpen = false;
  }

  function restart() {
    engine?.seek(0);
  }
</script>

<svelte:head>
  <title>{bookKind !== 'none' ? `${title} · AutoBook` : 'AutoBook'}</title>
</svelte:head>

{#if bookKind === 'none'}
  <main
    class="landing"
    class:drag-over={dragOver}
    on:dragenter={onDragEnter}
    on:dragover={onDragOver}
    on:dragleave={onDragLeave}
    on:drop={onDrop}
    role="region"
    aria-label={$t('landing.dropAria')}
  >
    {#if dragOver}
      <div class="drop-hint">{$t('landing.dropHint')}</div>
    {/if}
    <h1>AutoBook</h1>
    <p class="lead">{$t('landing.lead')}</p>
    <p class="lead-sub">{$t('landing.leadSub')}</p>

    <label class="upload">
      <input
        type="file"
        accept=".txt,.epub,.md,.markdown,.pdf"
        on:change={handleFile}
        disabled={busy}
      />
      <span>{busy ? (pdfLoadProgress || $t('landing.loading')) : $t('landing.pickFile')}</span>
    </label>

    {#if error}
      <p class="error">{error}</p>
    {/if}

    {#if recents.length}
      <section class="recents">
        <h2>{$t('landing.recentTitle')}</h2>
        <ul>
          {#each recentRows as r (r.hash)}
            <li>
              <button class="recent" on:click={() => resumeFromRecent(r)}>
                {#if r.coverDataUrl}
                  <div class="recent-cover-wrap">
                    <img class="recent-cover" src={r.coverDataUrl} alt="" loading="lazy" />
                    {#if r.fmtLabel}
                      <span class="fmt-chip" style={r.fmtStyle}>{r.fmtLabel}</span>
                    {/if}
                  </div>
                {:else}
                  <!-- No artwork: the tile itself becomes the format marker.
                       Books without a cover are exactly Markdown and plain
                       text, so this is the only place their format shows. -->
                  <div class="recent-cover generated" style={r.fmtStyle}>
                    <span class="generated-rule" />
                    <span class="generated-label">{r.fmtLabel || '—'}</span>
                  </div>
                {/if}
                <div class="recent-text">
                  <div class="recent-title">{r.title}</div>
                  <div class="recent-meta">
                    {#if r.kind === 'pdf'}
                      {$t('landing.recentPagesPdf', { page: (r.page ?? r.revealed) + 1, total: r.total })}
                    {:else}
                      {$t('landing.recentPct', { pct: Math.round((r.revealed / r.total) * 100), preview: r.preview })}
                    {/if}
                  </div>
                </div>
              </button>
              <button class="recent-del" title={$t('landing.recentDelete')} on:click={() => deleteRecent(r.hash)}>×</button>
            </li>
          {/each}
        </ul>
        <p class="hint">{$t('landing.recentHint')}</p>
      </section>
    {/if}

    <button class="stats-open" on:click={() => (statsOpen = true)}>
      {$t('stats.title')}<span aria-hidden="true">›</span>
    </button>

    <footer>
      <!-- Language sits on the landing page rather than inside the sync
           sheet: it used to need two taps through a dialog nobody opens
           unless they want sync. Each label is written in its own script so
           it stays findable when the UI is in a language you can't read. -->
      <div class="locale-row">
        <span>{$t('locale.label')}</span>
        <div class="locale-chips">
          {#each LOCALES as loc (loc)}
            <button
              type="button"
              class="locale-chip"
              class:active={$locale$ === loc}
              on:click={() => locale$.set(loc)}
            >{$t('locale.' + loc)}</button>
          {/each}
        </div>
      </div>
      <button class="link" on:click={() => (syncOpen = true)}>{$t('landing.syncOpen')}</button>
      <p>{@html $t('landing.desktopFullLink', { link: '<a href="https://github.com/fivood/autobook/releases/latest" rel="noopener">GitHub Releases</a>' })}</p>
    </footer>
  </main>
{:else}
  <div
    class="reader"
    class:immersive
    class:float-bar={immersive || typewriterView}
    class:chrome-hidden={!chromeVisible}
    class:bar-hidden={!barVisible}
  >
    <header class="topbar">
      <button class="ghost" on:click={closeAnyBook}>{$t('reader.close')}</button>
      <div class="header-title">
        <div class="book-title">{title}</div>
        {#if bookKind === 'text' && currentChapterTitle}
          <div class="chapter-title">{currentChapterTitle}</div>
        {/if}
      </div>
      <button
        class="ghost immersive-toggle"
        on:click={toggleImmersive}
        title={immersive ? $t('reader.immersiveOff') : $t('reader.immersiveOn')}
        aria-label={immersive ? $t('reader.immersiveOff') : $t('reader.immersiveOn')}
      >{immersive ? '◳' : '◰'}</button>
      <span class="progress-tag" title={$t('reader.progressAria')}>
        {#if bookKind === 'pdf'}
          {$t('reader.pdfProgress', { cur: pdfCurrentPage + 1, total, duration: formatDuration(todaySeconds) })}
        {:else}
          {$t('reader.textProgress', { pct: progressPct, duration: formatDuration(todaySeconds) })}
        {/if}
      </span>
    </header>

    {#if bookKind === 'pdf' && pdfBook}
      <div
        class="viewport pdf-viewport"
        bind:this={viewport}
        on:scroll={onPdfScroll}
        on:pointerdown={onViewportPointerDown}
        on:pointerup={onViewportPointerUp}
        use:pdfPageShell
      >
        {#each pdfBook.pages as page, i (i)}
          <div
            class="pdf-page-wrap"
            data-pdf-page-index={i}
          >
            <div
              class="pdf-page-shell"
              style:aspect-ratio="{page.width} / {page.height}"
              data-page-w={page.width}
              data-page-h={page.height}
            >
              <img
                src={pdfPageUrls[i]}
                alt={$t('pdf.alt', { n: i + 1 })}
                loading="lazy"
                decoding="async"
                class="pdf-page-img"
              />
              {#if page.textHtml}
                <div
                  class="pdf-text-layer"
                  data-page-w={page.width}
                  data-page-h={page.height}
                >{@html page.textHtml}</div>
              {/if}
            </div>
            <div class="pdf-page-label">{i + 1} / {total}</div>
          </div>
        {/each}
      </div>
    {:else if readMode === 'scroll' && book}
      <!-- Scroll mode: render the whole book at normal opacity, let the
           user swipe through it. revealed position tracked by which
           segment sits at the viewport top. -->
      <div
        class="viewport scroll-viewport"
        bind:this={viewport}
        on:scroll={onScrollModeScroll}
        on:pointerdown={onViewportPointerDown}
        on:pointerup={onViewportPointerUp}
      >
        <div class="page">
          {#each book.segments as seg (seg.startChar)}
            <SegmentBlock
              {seg}
              cut={seg.text.length}
              pendingEnd={seg.text.length}
              {imageUrls}
              onNote={showNote}
              anchor
              markdown={pendingFormat === 'md'}
              plain={pendingFormat === 'epub' && !epubStyle}
            />
          {/each}
        </div>
      </div>
    {:else}
      <div
        class="viewport"
        bind:this={viewport}
        on:pointerdown={onViewportPointerDown}
        on:pointerup={onViewportPointerUp}
      >
        <div class="page">
          {#each visibleSegments as v (v.seg.startChar)}
            <SegmentBlock
              seg={v.seg}
              cut={v.cut}
              pendingEnd={v.pendingEnd}
              hasCursor={v.hasCursor}
              cursorOn={playing}
              {imageUrls}
              onNote={showNote}
              markdown={pendingFormat === 'md'}
              plain={pendingFormat === 'epub' && !epubStyle}
            />
          {/each}
        </div>
      </div>
    {/if}

    <!-- Always-visible reading progress strip. 2px high, no chrome. -->
    <div class="progress-strip" aria-hidden="true">
      <div class="progress-fill" style:width="{progressPct}%" />
    </div>

    {#if bookKind === 'pdf' && pdfBook}
      <div
        class="controls pdf-controls"
        on:pointerdown={onBarPointerDown}
        on:pointerup={onBarPointerUp}
        on:pointercancel={() => (barTracking = false)}
      >
        <button
          class="chip"
          on:click={() => requestScrollToPdfPage(Math.max(0, pdfCurrentPage - 1))}
          disabled={pdfCurrentPage <= 0}
          aria-label={$t('pdf.prevPage')}
        >‹</button>
        <span class="speed">{$t('pdf.pageOf', { cur: pdfCurrentPage + 1, total })}</span>
        <button
          class="chip"
          on:click={() => requestScrollToPdfPage(Math.min(total - 1, pdfCurrentPage + 1))}
          disabled={pdfCurrentPage >= total - 1}
          aria-label={$t('pdf.nextPage')}
        >›</button>
        <label class="row stop-at-chapter">
          <input type="checkbox" bind:checked={autoResumeOnVisible} />
          <span title={$t('pdf.resumeTooltip')}>{$t('pdf.resume')}</span>
        </label>
      </div>
    {:else if book}
      <!-- One bar for both text modes. The mode used to be a bare icon next to
           play that showed the *other* mode, so you couldn't tell which one
           you were in; the labelled two-way switch shows both. -->
      <div
        class="controls text-controls"
        on:pointerdown={onBarPointerDown}
        on:pointerup={onBarPointerUp}
        on:pointercancel={() => (barTracking = false)}
      >
        <div class="row options-row">
          <div class="mode-switch" role="group" aria-label={$t('mode.label')}>
            <button type="button" class:active={readMode === 'typewriter'} aria-pressed={readMode === 'typewriter'} on:click={() => readMode !== 'typewriter' && toggleReadMode()}>{$t('mode.auto')}</button>
            <button type="button" class:active={readMode === 'scroll'} aria-pressed={readMode === 'scroll'} on:click={() => readMode !== 'scroll' && toggleReadMode()}>{$t('mode.manual')}</button>
          </div>
          <label class="row stop-at-chapter">
            <input type="checkbox" bind:checked={autoResumeOnVisible} />
            <span title={readMode === 'scroll' ? $t('pdf.resumeTooltip') : $t('typewriter.resumeTooltip')}>{$t('typewriter.resume')}</span>
          </label>
          {#if readMode === 'typewriter'}
            <label class="row stop-at-chapter">
              <input type="checkbox" bind:checked={stopAtChapter} />
              <span>{$t('typewriter.chapterStop')}</span>
            </label>
          {/if}
          {#if pendingFormat === 'epub'}
            <label class="row stop-at-chapter">
              <input type="checkbox" bind:checked={epubStyle} />
              <span title={$t('typewriter.epubStyleTooltip')}>{$t('typewriter.epubStyle')}</span>
            </label>
          {/if}
        </div>
        {#if readMode === 'typewriter'}
          <div class="row play-row">
            <button class="chip" on:click={() => bumpSpeed(-1)}>−</button>
            <span class="speed">{$t('typewriter.speedUnit', { n: speed })}</span>
            <button class="chip" on:click={() => bumpSpeed(1)}>+</button>
            <button class="play" on:click={togglePlay} aria-label={playing ? $t('typewriter.pause') : $t('typewriter.play')}>
              {#if playing}
                <svg viewBox="0 0 24 24" width="32" height="32"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>
              {:else}
                <svg viewBox="0 0 24 24" width="32" height="32"><path d="M7 5v14l12-7L7 5z"/></svg>
              {/if}
            </button>
          </div>
        {/if}

      <!-- Inside the bar so it's anchored to the bar's top edge: a fixed
           offset from the screen bottom fell behind once the bar grew a
           second row, and the pill sat on the mode switch. -->
      {#if readMode === 'typewriter' && book.chapters.length > 1}
        <details class="toc" bind:open={tocOpen}>
          <summary>{$t('typewriter.tocSummary', { n: book.chapters.length })}</summary>
          <ul>
            {#each book.chapters as ch, i (i)}
              <li>
                <button class:active={i === chapterIdx} on:click={() => jumpToChapter(i)}>
                  {ch.title || $t('typewriter.untitledChapter', { n: i + 1 })}
                </button>
              </li>
            {/each}
          </ul>
          <button class="restart" on:click={restart}>{$t('typewriter.restart')}</button>
        </details>
      {/if}
      </div>
      {#if typewriterView && !barVisible}
        <div class="mini-controls" class:playing>
          <button on:click={showBar} title={$t('reader.showBar')} aria-label={$t('reader.showBar')}>
            <svg viewBox="0 0 24 24" width="20" height="20"><path d="M6 14.5l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <button on:click={togglePlay} aria-label={playing ? $t('typewriter.pause') : $t('typewriter.play')}>
            {#if playing}
              <svg viewBox="0 0 24 24" width="20" height="20"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>
            {:else}
              <svg viewBox="0 0 24 24" width="20" height="20"><path d="M7 5v14l12-7L7 5z"/></svg>
            {/if}
          </button>
        </div>
      {/if}
    {/if}
  </div>
{/if}

{#if openNote}
  <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
  <div
    class="note-overlay"
    on:click={(ev) => {
      if (ev.target === ev.currentTarget) openNote = '';
    }}
  >
    <div class="note-sheet" role="dialog" aria-modal="true">
      <header>
        <h2>{$t('note.title')}</h2>
        <button on:click={() => (openNote = '')} aria-label={$t('note.close')}>✕</button>
      </header>
      <p class="note-text">{noteBodies.get(openNote) ?? ''}</p>
    </div>
  </div>
{/if}

{#if statsOpen}
  <StatsSheet on:close={() => (statsOpen = false)} on:sync={() => (syncOpen = true)} />
{/if}

{#if syncOpen}
  <SyncSettings on:close={() => (syncOpen = false)} />
{/if}

<style>
  .landing {
    max-width: 480px;
    margin: 0 auto;
    padding: 12vh 1.5rem 4rem;
    text-align: center;
    position: relative;
    min-height: 70vh;
  }
  .landing.drag-over {
    outline: 2px dashed var(--accent);
    outline-offset: -16px;
    border-radius: 12px;
  }
  /* Big "drop to import" hint that takes over the landing area while
     the user is mid-drag. Pointer-events:none lets the actual drop
     event reach the landing container, not this overlay. */
  .drop-hint {
    position: absolute;
    inset: 16px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: color-mix(in srgb, var(--bg) 85%, var(--accent));
    color: var(--accent-text);
    border-radius: 12px;
    font-size: 1.25rem;
    font-weight: 600;
    z-index: 10;
    pointer-events: none;
  }
  .lead-sub {
    margin: -1rem 0 1.5rem;
    color: var(--fg-dim);
    font-size: 0.85rem;
  }
  @media (hover: none) and (pointer: coarse) {
    /* Mobile / touch — hide the "拖文件进来" hint, just shows the picker. */
    .lead-sub { display: none; }
  }
  .landing h1 {
    margin: 0 0 0.5rem;
    font-size: 2rem;
    letter-spacing: 0.03em;
  }
  .lead {
    margin: 0 0 2rem;
    color: var(--fg-dim);
    line-height: 1.6;
  }
  .upload {
    display: inline-block;
    padding: 0.9rem 2rem;
    background: var(--accent);
    color: var(--accent-text);
    border-radius: 999px;
    font-weight: 600;
    cursor: pointer;
  }
  .upload input {
    display: none;
  }
  .error {
    color: #c64a4a;
    margin-top: 1rem;
  }
  .recents {
    margin-top: 3rem;
    text-align: left;
  }
  .recents h2 {
    font-size: 0.9rem;
    text-transform: uppercase;
    opacity: 0.6;
    margin-bottom: 0.5rem;
  }
  .recents ul {
    list-style: none;
    padding: 0;
    margin: 0;
  }
  .recents li {
    display: flex;
    align-items: stretch;
    gap: 0.3rem;
    margin-bottom: 0.5rem;
    min-width: 0;
  }
  .recent {
    flex: 1 1 0;
    min-width: 0;
    display: flex;
    align-items: stretch;
    gap: 0.7rem;
    text-align: left;
    padding: 0.55rem 0.7rem;
    border: 1px solid var(--fg-dim);
    border-radius: 0.6rem;
    overflow: hidden;
  }
  .recent-cover {
    flex: 0 0 auto;
    width: 2.6rem;
    height: 3.6rem;
    object-fit: cover;
    border-radius: 0.25rem;
    background: var(--chip-bg);
  }
  /* Format colours. Only the hue comes from JS; these stops decide how a hue
     becomes a colour, and they invert for dark mode. Lightening the dark
     recipe instead of inverting it does not work — the tile and its label
     converge and the label stops being readable. Measured on the desktop
     build, which uses the same hues: inverted gives >= 4.9:1, "just lighter"
     gives 2.6:1. */
  :root {
    --fmt-tile-l: 88%;
    --fmt-tile-s: 34%;
    --fmt-ink-l: 28%;
    --fmt-ink-s: 52%;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --fmt-tile-l: 22%;
      --fmt-tile-s: 38%;
      --fmt-ink-l: 70%;
      --fmt-ink-s: 45%;
    }
  }

  .recent-cover-wrap {
    position: relative;
    flex: 0 0 auto;
    line-height: 0;
  }
  .recent-cover-wrap .recent-cover {
    display: block;
  }

  /* Chip over real artwork. Kept dark in both schemes on purpose: it sits on
     an arbitrary cover image, not on the page, so its contrast has nothing to
     do with the colour scheme. */
  .fmt-chip {
    position: absolute;
    top: 0.15rem;
    left: 0.15rem;
    padding: 0.05rem 0.25rem;
    border-radius: 999px;
    font-size: 0.55rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    line-height: 1.5;
    color: #fff;
    background: hsl(var(--fmt-h) calc(42% * var(--fmt-s-scale, 1)) 22%);
    box-shadow:
      0 1px 2px rgba(0, 0, 0, 0.45),
      inset 0 0 0 1px hsl(var(--fmt-h) calc(45% * var(--fmt-s-scale, 1)) 55%);
  }

  /* No artwork: the tile is the marker. Markdown and plain text never carry a
     cover, so without this they would be indistinguishable rectangles. */
  .recent-cover.generated {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.22rem;
    background: hsl(var(--fmt-h) calc(var(--fmt-tile-s) * var(--fmt-s-scale, 1)) var(--fmt-tile-l));
    color: hsl(var(--fmt-h) calc(var(--fmt-ink-s) * var(--fmt-s-scale, 1)) var(--fmt-ink-l));
  }
  .generated-rule {
    width: 1.15rem;
    height: 2px;
    border-radius: 1px;
    background: currentColor;
    opacity: 0.55;
  }
  .generated-label {
    font-size: 0.56rem;
    font-weight: 700;
    letter-spacing: 0.05em;
  }
  .recent-text {
    flex: 1 1 0;
    min-width: 0;
  }
  .recent-title {
    font-weight: 600;
    word-break: break-word;
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .recent-meta {
    font-size: 0.8rem;
    color: var(--fg-dim);
    margin-top: 0.2rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .recent-del {
    flex: 0 0 auto;
    padding: 0 0.8rem;
    border: 1px solid var(--fg-dim);
    border-radius: 0.6rem;
    color: var(--fg-dim);
    font-size: 1.2rem;
  }
  .hint {
    font-size: 0.75rem;
    color: var(--fg-dim);
    margin-top: 0.6rem;
  }
  .stats-open {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    min-height: 44px;
    margin-top: 2rem;
    padding: 0 0.9rem;
    border: 1px solid var(--fg-dim);
    border-radius: 0.6rem;
  }
  footer {
    margin-top: 3rem;
    font-size: 0.78rem;
    color: var(--fg-dim);
  }
  .locale-row {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.6rem;
    margin-bottom: 0.9rem;
    flex-wrap: wrap;
  }
  .locale-chips {
    display: flex;
    gap: 0.35rem;
    flex-wrap: wrap;
  }
  .locale-chip {
    padding: 0.3rem 0.65rem;
    border: 1px solid var(--fg-dim);
    border-radius: 999px;
    background: transparent;
    color: inherit;
    font-size: 0.78rem;
    cursor: pointer;
  }
  .locale-chip.active {
    background: color-mix(in srgb, currentColor 18%, transparent);
    font-weight: 600;
  }
    .reader {
    display: flex;
    flex-direction: column;
    height: 100vh;
    height: 100dvh;
    padding-top: env(safe-area-inset-top);
    padding-bottom: env(safe-area-inset-bottom);
    position: relative;
    /* Hidden bars are slid off-screen, not removed; without this they
       made the page itself scrollable by a bar's height. */
    overflow: hidden;
  }
  /* Immersive: the bars float over the text instead of taking rows of the
     column, so the viewport gets the full screen. Left in flow, fading
     them out only left blank bands top and bottom that swallowed taps.
     A short fade keeps tap-to-flash from feeling jarring. The TOC lives
     inside .controls and hides with it. The typewriter's bottom bar floats
     in every mode: it comes and goes with playback, and in flow each change
     of the viewport's height scrolled the line being read. */
  .reader.immersive .topbar,
  .reader.float-bar .controls {
    position: absolute;
    left: 0;
    right: 0;
    z-index: 5;
  }
  .reader.immersive .topbar {
    top: env(safe-area-inset-top);
    background: var(--bg);
  }
  /* Full screen reaches the bottom edge: the reader's safe-area padding is
     what left a blank band under the text. The bar covers that band itself
     when it shows, and the progress strip rides the very bottom. */
  .reader.immersive {
    padding-bottom: 0;
  }
  .reader.float-bar .controls {
    bottom: 0;
    padding-bottom: calc(0.6rem + env(safe-area-inset-bottom));
  }
  .reader.immersive .progress-strip {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 4;
  }
  .reader.chrome-hidden .topbar,
  .reader.bar-hidden .controls {
    opacity: 0;
    pointer-events: none;
    transform: translateY(var(--chrome-shift, 0));
    transition: opacity 200ms ease, transform 200ms ease;
  }
  .reader.chrome-hidden .topbar { --chrome-shift: -100%; }
  .reader.bar-hidden .controls { --chrome-shift: 100%; }
  .reader .topbar,
  .reader .controls {
    transition: opacity 180ms ease, transform 180ms ease;
  }
  /* Stand-in for the bottom bar while it's away. Sits below the caret line,
     where the typewriter's text isn't revealed yet, and stays faint. */
  .mini-controls {
    position: absolute;
    right: calc(env(safe-area-inset-right) + 0.6rem);
    bottom: calc(env(safe-area-inset-bottom) + 0.6rem);
    z-index: 4;
    display: flex;
    gap: 0.4rem;
    opacity: 0.7;
    transition: opacity 180ms ease;
  }
  .mini-controls.playing {
    opacity: 0.35;
  }
  .mini-controls button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    border-radius: 999px;
    background: var(--bg);
    color: var(--fg);
  }
  .mini-controls svg {
    fill: currentColor;
  }
  .immersive-toggle {
    font-size: 1.1rem;
    line-height: 1;
    padding: 0.3rem 0.5rem;
    min-width: 44px;
    min-height: 44px;
  }
  .topbar {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.6rem 1rem;
    border-bottom: 1px solid rgba(0, 0, 0, 0.08);
  }
  .ghost {
    padding: 0.4rem 0.6rem;
    font-size: 0.95rem;
    min-height: 44px;
  }
  .link {
    display: block;
    margin: 0 0 0.6rem;
    padding: 0;
    color: inherit;
    text-decoration: underline;
    opacity: 0.7;
    font-size: 0.78rem;
  }
  .header-title {
    flex: 1;
    overflow: hidden;
  }
  .book-title {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .chapter-title {
    font-size: 0.78rem;
    color: var(--fg-dim);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .progress-tag {
    font-variant-numeric: tabular-nums;
    font-size: 0.85rem;
    color: var(--fg-dim);
  }

  .viewport {
    flex: 1;
    overflow-y: auto;
    padding: 1.4rem 1.2rem 60vh;
    line-height: 2;
    font-size: 1.15rem;
    -webkit-overflow-scrolling: touch;
    /* Tap-to-toggle picks up clicks but text selection is unlikely in the
       reveal area (only revealed text is selectable normal; pending text
       is visibility:hidden and can't be selected). */
    user-select: none;
    -webkit-user-select: none;
  }
  /* iPad / large screen: bump base font + tighten line-height so a
     dinner-table iPad doesn't feel like reading a margin. */
  @media (min-width: 720px) {
    .viewport { font-size: 1.45rem; line-height: 1.95; padding: 2rem 2.5rem 60vh; }
    .page { max-width: 42em; }
  }
  @media (min-width: 1024px) {
    .viewport { font-size: 1.6rem; padding: 2.5rem 3rem 60vh; }
    .page { max-width: 46em; }
  }
  /* Scroll mode: full opacity text, bottom padding tighter than
     typewriter (no 60vh chase room). User-select on so they can copy
     a quote. */
  .scroll-viewport {
    padding: 1.4rem 1.2rem 2rem;
    user-select: text;
    -webkit-user-select: text;
  }
  /* Mode chips: round like the speed +/- chips so they fit the same
     visual rhythm. SVG icons inside are sized 20×20, color inherits
     from chip-text. */

  /* PDF reader: each page wrapped in a shell that holds the rendered
     JPEG plus the transparent text-layer overlay. aspect-ratio keeps
     the shell sized correctly before the img loads (no jumpy reflow
     on lazy decode). */
  .pdf-viewport {
    padding: 0.6rem 0.5rem 60vh;
    line-height: 1; /* avoid extra space around image lines */
  }
  .pdf-page-wrap {
    max-width: 900px;
    margin: 0 auto 0.6rem;
  }
  .pdf-page-shell {
    position: relative;
    width: 100%;
    overflow: hidden;
    background: #fff;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.18);
  }
  .pdf-page-shell > img.pdf-page-img {
    display: block;
    width: 100%;
    height: 100%;
  }
  /* Text layer: scaled via CSS variable so the per-span px coords stay
     aligned with the visible image at any container width. The page
     wrapper sets --pdf-scale-factor when the image loads (see action
     below). */
  .pdf-text-layer {
    position: absolute;
    inset: 0;
    transform-origin: 0 0;
    transform: scale(var(--pdf-scale-factor, 1));
    pointer-events: none;
    line-height: 1;
    font-family: serif;
  }
  .pdf-text-layer > :global(span) {
    position: absolute;
    color: transparent;
    white-space: pre;
    transform-origin: 0 0;
    pointer-events: auto;
    cursor: text;
    user-select: text;
  }
  .pdf-text-layer > :global(span::selection) {
    background: rgba(0, 110, 255, 0.32);
    color: transparent;
  }
  .pdf-page-label {
    text-align: center;
    font-size: 0.72rem;
    opacity: 0.5;
    margin: 0.25rem 0 0.6rem;
    font-variant-numeric: tabular-nums;
  }
  .pdf-controls {
    justify-content: space-between;
  }
  .pdf-controls .chip {
    width: 2.4rem;
    height: 2.4rem;
    font-size: 1.2rem;
  }
  .pdf-controls .chip:disabled {
    opacity: 0.3;
    cursor: not-allowed;
  }

  /* 2px-tall progress strip pinned above the controls bar. Always
     visible even in immersive mode so you can side-eye remaining
     progress while eating. */
  .progress-strip {
    height: 2px;
    background: rgba(127, 127, 127, 0.15);
    flex-shrink: 0;
    overflow: hidden;
  }
  .progress-fill {
    height: 100%;
    background: var(--accent);
    transition: width 200ms linear;
  }
  .reader.chrome-hidden .progress-strip {
    /* In immersive, keep the strip but make it subtle. */
    opacity: 0.65;
  }
  .page {
    max-width: 36em;
    margin: 0 auto;
    word-break: break-word;
  }
  /* Segment blocks (titles, paragraphs, Markdown) and everything inside them
     are styled in SegmentBlock / SegmentBody — Svelte scoping stops this
     file's rules from reaching into a child component. */

  .note-overlay {
    position: fixed;
    inset: 0;
    z-index: 90;
    background: rgba(0, 0, 0, 0.5);
    display: flex;
    align-items: flex-end;
    justify-content: center;
  }
  .note-sheet {
    width: 100%;
    max-width: 30rem;
    max-height: 70vh;
    overflow-y: auto;
    border-radius: 1rem 1rem 0 0;
    padding: 1rem 1rem calc(env(safe-area-inset-bottom) + 1rem);
    background: var(--bg);
    color: var(--fg);
  }
  .note-sheet header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 0.6rem;
  }
  .note-sheet header h2 {
    margin: 0;
    font-size: 1rem;
    color: var(--fg-dim);
  }
  .note-sheet header button {
    padding: 0.4rem;
    opacity: 0.7;
    min-width: 44px;
    min-height: 44px;
  }
  .note-text {
    margin: 0;
    font-size: 0.95rem;
    line-height: 1.7;
  }

  .controls {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.8rem;
    padding: 0.6rem 1rem;
    background: var(--bg);
    border-top: 1px solid rgba(0, 0, 0, 0.08);
    /* The bar takes vertical swipes itself (down = full screen). Left to the
       browser, the drag became a pan and the pointer was cancelled. */
    touch-action: none;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 0.4rem;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 2.2rem;
    height: 2.2rem;
    border-radius: 999px;
    background: var(--chip-bg);
    color: var(--chip-text);
    font-size: 1.1rem;
    position: relative;
  }
  /* 2.2rem looks right but is under a fingertip's 44px; grow the hit box,
     not the chip. */
  .chip::after {
    content: '';
    position: absolute;
    inset: -5px;
  }
  .speed {
    min-width: 4.5em;
    text-align: center;
    font-variant-numeric: tabular-nums;
    font-size: 0.85rem;
  }
  .play {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 3.5rem;
    height: 3.5rem;
    border-radius: 999px;
    background: var(--accent);
    color: var(--accent-text);
    box-shadow: 0 6px 14px rgba(0, 0, 0, 0.2);
  }
  .play svg {
    fill: currentColor;
  }
  .stop-at-chapter {
    font-size: 0.8rem;
    color: var(--fg-dim);
    white-space: nowrap;
    min-height: 44px;
  }
  .text-controls {
    flex-direction: column;
    align-items: stretch;
    gap: 0.5rem;
  }
  /* Wraps whole options to a second line on a phone: unwrapped, the EPUB
     「原书样式」 box squeezed the mode switch into two-line buttons. */
  .options-row {
    gap: 0 0.8rem;
    flex-wrap: wrap;
  }
  .play-row {
    justify-content: center;
    gap: 0.8rem;
  }
  .mode-switch {
    display: inline-flex;
    margin-right: auto;
    border: 1px solid var(--fg-dim);
    border-radius: 999px;
    overflow: hidden;
  }
  .mode-switch button {
    padding: 0.35rem 0.8rem;
    font-size: 0.85rem;
    color: var(--fg-dim);
    min-height: 44px;
    white-space: nowrap;
  }
  .mode-switch button.active {
    background: var(--accent);
    color: var(--accent-text);
  }

  .toc {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    bottom: calc(100% + 0.5rem);
    max-width: 88vw;
    max-height: 60vh;
    overflow-y: auto;
    padding: 0.6rem 1rem;
    background: var(--bg);
    border: 1px solid rgba(0, 0, 0, 0.12);
    border-radius: 0.8rem;
    box-shadow: 0 10px 24px rgba(0, 0, 0, 0.18);
    font-size: 0.85rem;
    touch-action: pan-y;
  }
  /* The summary spans the pill's padding so the whole pill toggles it. */
  .toc summary {
    cursor: pointer;
    font-weight: 600;
    margin: -0.6rem -1rem 0;
    padding: 0.8rem 1rem;
    min-height: 44px;
  }
  .toc ul {
    list-style: none;
    padding: 0;
    margin: 0;
    max-height: 40vh;
    overflow-y: auto;
  }
  .toc li button {
    width: 100%;
    text-align: left;
    padding: 0.4rem 0.5rem;
    border-radius: 0.4rem;
    font-size: 0.85rem;
    min-height: 44px;
  }
  .toc li button.active {
    background: var(--accent);
    color: var(--accent-text);
  }
  .restart {
    margin-top: 0.6rem;
    padding: 0.3rem 0.7rem;
    border: 1px solid var(--fg-dim);
    border-radius: 0.4rem;
    font-size: 0.78rem;
    min-height: 44px;
  }
</style>
