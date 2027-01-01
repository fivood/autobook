<script lang="ts">
  import {
    getDefaultStatistic,
    isTrackerPaused$,
    type TrackingHistory,
    isTrackerMenuOpen$,
    TrackerSkipThresholdAction,
    TrackerAutoPause
  } from '$lib/components/book-reader/book-reading-tracker/book-reading-tracker';
  import BookTimerMenu from '$lib/components/book-reader/book-reading-tracker/book-reading-tracker-menu.svelte';
  import type { SectionWithProgress } from '$lib/components/book-reader/book-toc/book-toc';
  import type { AutoScroller } from '$lib/components/book-reader/types';
  import type {
    BooksDbReadingGoal,
    BooksDbStatistic
  } from '$lib/data/database/books-db/versions/books-db';
  import { dialogManager } from '$lib/data/dialog-manager';
  import { PAGE_CHANGE } from '$lib/data/events';
  import {
    playbackCharacters$,
    playbackMode$,
    type PlaybackMode
  } from '$lib/components/book-reader/playback-progress';
  import {
    addEngineSample,
    resolvePaces,
    startManualTrack,
    trackManual,
    type ReadingPaces
  } from '$lib/components/book-reader/finish-estimate';
  import { logger } from '$lib/data/logger';
  import { MergeMode } from '$lib/data/merge-mode';
  import { getReadingGoalWindow, type ReadingGoal } from '$lib/data/reading-goal';
  import {
    adjustStatisticsAfterIdleTime$,
    database,
    enginePace$,
    multiplier$,
    readerRate$,
    readingGoal$,
    startDayHoursForTracker$,
    trackerAutoPause$,
    trackerBackwardSkipThreshold$,
    trackerForwardSkipThreshold$,
    trackerIdleTime$,
    trackerPopupDetection$,
    trackerSkipThresholdAction$
  } from '$lib/data/store';
  import { ReplicationSaveBehavior } from '$lib/functions/replication/replication-options';
  import { reduceToEmptyString } from '$lib/functions/rxjs/reduce-to-empty-string';
  import {
    getDate,
    getDateKey,
    getDateTimeString,
    getPreviousDayKey,
    getSecondsToDate,
    toTimeString
  } from '$lib/functions/statistic-util';
  import { clickOutside } from '$lib/functions/use-click-outside';
  import { filterNotNullAndNotUndefined } from '$lib/functions/utils';
  import {
    filter,
    fromEvent,
    interval,
    merge,
    NEVER,
    Observable,
    startWith,
    switchMap,
    tap,
    throttleTime
  } from 'rxjs';
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import { quintInOut } from 'svelte/easing';
  import { fly } from 'svelte/transition';

  export let fontColor: string;
  export let backgroundColor: string;
  export let bookTitle: string;
  export let wasTrackerPaused: boolean;
  /** The reader switched tracking off on purpose; playback must not undo it. */
  export let userPausedTracking = false;
  export let exploredCharCount: number;
  export let bookCharCount: number;
  export let sectionData: SectionWithProgress[];
  export let frozenPosition: number;
  export let autoScroller: AutoScroller | undefined;
  export let blockDataUpdates: boolean;
  /** When true, treat each section as one page and track unique pages visited
   * (with a dwell threshold) so pure-image PDFs still get a meaningful daily
   * statistic. Set by /b based on the loaded book's format. */
  export let isPdfBook = false;
  export let language = '';
  /** Out: how fast this book goes by each means, for the footer. */
  export let readingPaces: ReadingPaces | undefined = undefined;

  export function processStatistics(
    characterDiff: number,
    timeDiff = 1,
    referenceTick = Date.now(),
    flushData = true,
    mode: PlaybackMode = 'manual',
    playbackCharacterDiff = 0
  ) {
    const todayDate = new Date();
    const absoluteTimeDiff = Math.abs(timeDiff);
    const isNegativeTimeDiff = timeDiff < 0;
    const referenceDate = new Date(referenceTick);
    const referenceDateKey = getDateKey($startDayHoursForTracker$, referenceDate);
    const lastStatisticModified = referenceDate.getTime();
    const secondsOnDay = getSecondsToDate($startDayHoursForTracker$, referenceDate) || 1;
    const overlappedDay = absoluteTimeDiff > secondsOnDay;
    const timeDiffForToday = overlappedDay ? secondsOnDay : absoluteTimeDiff;
    const dateTimeKey = getDateTimeString(lastStatisticModified);
    const trackerHistory: TrackingHistory[] = [
      {
        id: lastStatisticModified * Math.random(),
        dateKey: referenceDateKey,
        dateTimeKey,
        timeDiff: isNegativeTimeDiff ? -timeDiffForToday : timeDiffForToday,
        characterDiff,
        saved: false
      }
    ];

    todayKey = getDateKey($startDayHoursForTracker$, todayDate);

    if (overlappedDay || referenceDateKey !== todayKey) {
      let otherDayTimeDiff = 0;

      if (overlappedDay) {
        otherDayTimeDiff = isNegativeTimeDiff
          ? -(absoluteTimeDiff - secondsOnDay)
          : absoluteTimeDiff - secondsOnDay;
      } else {
        otherDayTimeDiff = isNegativeTimeDiff ? -timeDiffForToday : timeDiffForToday;
      }

      const otherDayKey = overlappedDay
        ? getPreviousDayKey($startDayHoursForTracker$, referenceDate)
        : referenceDateKey;
      const otherDayStatistics =
        statistics.get(otherDayKey) || getDefaultStatistic(bookTitle, otherDayKey);

      updateStatistic(
        otherDayStatistics,
        otherDayTimeDiff,
        characterDiff,
        lastStatisticModified,
        mode,
        playbackCharacterDiff
      );

      statistics.set(otherDayKey, otherDayStatistics);
      statisticsToStore.add(otherDayKey);

      if (overlappedDay) {
        trackerHistory.unshift({
          id: lastStatisticModified * Math.random(),
          dateKey: otherDayStatistics.dateKey,
          dateTimeKey,
          timeDiff: otherDayTimeDiff,
          characterDiff,
          saved: false
        });
      }
    }

    todaysStatistics =
      todaysStatistics.dateKey === todayKey
        ? todaysStatistics
        : statistics.get(todayKey) || getDefaultStatistic(bookTitle, todayKey);

    if (todayKey === referenceDateKey) {
      updateStatistic(
        todaysStatistics,
        isNegativeTimeDiff ? -timeDiffForToday : timeDiffForToday,
        characterDiff,
        lastStatisticModified,
        mode,
        playbackCharacterDiff
      );
    } else {
      updateStatistic(todaysStatistics, 0, 0, lastStatisticModified);
    }

    if (isPdfBook && todayKey === referenceDateKey) {
      tickPageDwell(todayKey, Math.max(0, timeDiffForToday * 1000));
      todaysStatistics.sectionsRead = pageVisitedToday.size;
      todaysStatistics.sectionsTotal = sectionData?.length || 0;
      sessionStatistics.sectionsRead = pageVisitedToday.size;
      sessionStatistics.sectionsTotal = sectionData?.length || 0;
    }

    statistics.set(todayKey, todaysStatistics);
    statisticsToStore.add(todayKey);

    updateStatistic(
      sessionStatistics,
      timeDiff,
      characterDiff,
      lastStatisticModified,
      mode,
      playbackCharacterDiff
    );
    updateStatistic(
      allTimeStatistics,
      timeDiff,
      characterDiff,
      lastStatisticModified,
      mode,
      playbackCharacterDiff
    );

    // Mirror into the pause-to-pause session buffer. Idle time taken back is a
    // negative timeDiff and has to come off here too.
    if (activeSessionStartTs) {
      activeSessionDurationSec = Math.max(0, activeSessionDurationSec + timeDiff);
      if (characterDiff > 0) activeSessionCharsRead += characterDiff;
    }

    for (let index = 0, { length } = trackerHistory; index < length; index += 1) {
      if (historyIndex > 59) {
        historyIndex = 0;
      }

      if (trackingHistory.length < 60) {
        trackingHistory.unshift(trackerHistory[index]);
      } else {
        trackingHistory[historyIndex] = trackerHistory[index];
        trackingHistory.sort((t1, t2) => (t2.dateTimeKey > t1.dateTimeKey ? 1 : -1));
        historyIndex += 1;
      }
    }

    updateReadingPaces();

    return flushData ? flushUpdates() : Promise.resolve([false, 0]);
  }

  export async function flushUpdates(force = false) {
    if (!statisticsToStore.size || (blockDataUpdates && !force)) {
      return [false, 0];
    }

    actionInProgress = true;
    hadError = false;

    const toUpdate: string[] = JSON.parse(JSON.stringify([...statisticsToStore]));
    const itemsToStore = toUpdate
      .map((statisticToStore) => statistics.get(statisticToStore))
      .filter(filterNotNullAndNotUndefined);

    statisticsToStore.clear();

    try {
      await database.storeStatistics(
        bookTitle,
        itemsToStore,
        ReplicationSaveBehavior.Overwrite,
        MergeMode.LOCAL
      );

      trackingHistory = trackingHistory.map((item) => {
        const oldItem = item;

        oldItem.saved = toUpdate.some((dateKey) => dateKey === item.dateKey);

        return oldItem;
      });

      dispatch('statisticsSaved');
    } catch (error: any) {
      hadError = true;
      statisticsToStore = new Set([...statisticsToStore, ...toUpdate]);
      logger.error(`Error updating statistics: ${error.message}`);
    } finally {
      actionInProgress = false;
      lastTrackerFlushTime = Date.now();

      if ($isTrackerMenuOpen$) {
        updateReadingGoalWindow();
      }
    }

    return [hadError, toUpdate.length];
  }

  export function updateCompletedBook(
    completedBookStatistics: BooksDbStatistic,
    oldCompletedBookStatistics?: BooksDbStatistic
  ) {
    bookCompletionStatistics = completedBookStatistics.completedData;

    let statistic = statistics.get(completedBookStatistics.dateKey);

    if (statistic) {
      statistic = {
        ...statistic,
        ...{ completedBook: 1, completedData: bookCompletionStatistics }
      };
      statistics.set(completedBookStatistics.dateKey, statistic);
    } else {
      statistics.set(completedBookStatistics.dateKey, completedBookStatistics);
    }

    if (oldCompletedBookStatistics) {
      statistics.set(oldCompletedBookStatistics.dateKey, oldCompletedBookStatistics);
    }
  }

  let yomiPopover: HTMLElement | null;
  let jpdbPopover: HTMLElement | null;
  let actionInProgress = false;
  let hadError = false;
  let pausedByAutoPause = false;
  let pausedByIdle = false;
  let visibilityState: DocumentVisibilityState;
  let currentReadingGoalStart = '';
  let currentReadingGoalEnd = '';
  let remainingTimeInReadingGoalWindow = '';
  let currentReadingGoal: ReadingGoal | undefined;
  let currentTimeGoal = 0;
  let currentCharacterGoal = 0;
  let statistics = new Map<string, BooksDbStatistic>();
  let todayKey = getDateKey($startDayHoursForTracker$);
  let sessionStatistics = getDefaultStatistic(bookTitle, todayKey);
  let todaysStatistics = getDefaultStatistic(bookTitle, todayKey);
  let allTimeStatistics = getDefaultStatistic(bookTitle, todayKey);
  let bookCompletionStatistics:
    | Omit<BooksDbStatistic, 'title' | 'lastStatisticModified'>
    | undefined;
  let bookStartDate = todayKey;
  let otherBooksStatistics: BooksDbStatistic[] = [];
  let lastExploredCharCount = exploredCharCount;
  let previousLastExploredCharCount = 0;
  let trackingHistory: TrackingHistory[] = [];
  let historyIndex = 0;
  let autoScrollerStatistics: BooksDbStatistic | undefined;
  let autoScrollerTimer$: Observable<''> | undefined;
  let lastExploredCharCountScroller = exploredCharCount;
  let statisticsToStore = new Set<string>();
  let lastTrackerTick = 0;
  let manualTrack = startManualTrack(undefined, []);

  // Page dwell tracker — runs in parallel with the character tracker so
  // pure-image PDFs still produce a useful daily "pages visited" stat.
  const PAGE_DWELL_THRESHOLD_MS = 3000;
  let pageDwellDateKey = '';
  let pageDwellSection = -1;
  let pageDwellMs = 0;
  let pageVisitedToday = new Set<number>();

  function currentSectionFromExplored(): number {
    if (!sectionData || !sectionData.length) return -1;
    let lo = 0;
    let hi = sectionData.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      const start = sectionData[mid].startCharacter ?? 0;
      if (start <= exploredCharCount) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  function tickPageDwell(dateKey: string, elapsedMs: number) {
    if (!isPdfBook) return;
    if (pageDwellDateKey !== dateKey) {
      pageDwellDateKey = dateKey;
      pageVisitedToday = new Set();
      pageDwellSection = -1;
      pageDwellMs = 0;
    }
    const idx = currentSectionFromExplored();
    if (idx < 0) return;
    if (pageDwellSection !== idx) {
      pageDwellSection = idx;
      pageDwellMs = 0;
      return;
    }
    pageDwellMs += elapsedMs;
    if (pageDwellMs >= PAGE_DWELL_THRESHOLD_MS && !pageVisitedToday.has(idx)) {
      // Every reader of this set is a plain function call that looks at .size,
      // not a template or a $: block — so the mutation is all that is needed.
      // A self-assignment used to sit here claiming to drive reactivity; it
      // does not (see the expander bug in statistics-summary-new.svelte).
      pageVisitedToday.add(idx);
    }
  }

  let lastTrackerFlushTime = 0;
  let trackerIdleTime = 0;

  // Persistent per-session record (unpause → pause stretch). We commit a row
  // into the `session` IDB store on each pause / unmount if the stretch is
  // long enough that it's worth recording. Kept separate from the in-memory
  // `sessionStatistics` (which is book-open-lifetime cumulative, and can span
  // many pauses).
  const MIN_SESSION_SEC = 30;
  let activeSessionStartTs = 0;
  let activeSessionDateKey = '';
  let activeSessionDurationSec = 0;
  let activeSessionCharsRead = 0;

  function startActiveSession(now: number) {
    activeSessionStartTs = now;
    activeSessionDateKey = getDateKey($startDayHoursForTracker$, new Date(now));
    activeSessionDurationSec = 0;
    activeSessionCharsRead = 0;
  }

  async function commitActiveSession(endTs = Date.now()) {
    if (!activeSessionStartTs || activeSessionDurationSec < MIN_SESSION_SEC) {
      activeSessionStartTs = 0;
      return;
    }
    const record = {
      title: bookTitle,
      startTs: activeSessionStartTs,
      endTs,
      durationSec: activeSessionDurationSec,
      charsRead: activeSessionCharsRead,
      dateKey: activeSessionDateKey,
      ...(isPdfBook ? { sectionsRead: pageVisitedToday.size } : {})
    };
    activeSessionStartTs = 0;
    try {
      await database.appendSession(record);
    } catch (error: any) {
      logger.warn(`Failed to persist reading session: ${error?.message ?? error}`);
    }
  }

  const dispatch = createEventDispatcher<{
    trackerAvailable: void;
    statisticsSaved: void;
    trackerMenuClosed: void;
  }>();
  const yomiObserver = new MutationObserver(handleYomiMutation);
  const dictionaryObserver = new MutationObserver(handleMutation);

  /** Playback counter value at the previous tick, so ticks take deltas. */
  let lastPlaybackCharacters = playbackCharacters$.getValue();

  const readingTracker$ = isTrackerPaused$.pipe(
    switchMap((isPaused) => {
      if (isPaused) {
        trackerIdleTime = 0;

        flushUpdates();
        commitActiveSession();

        return NEVER;
      }

      const now = Date.now();

      lastTrackerFlushTime = now;
      lastTrackerTick = now;
      lastPlaybackCharacters = playbackCharacters$.getValue();
      startActiveSession(now);

      return interval(1000);
    }),
    tap(processTicks),
    reduceToEmptyString()
  );

  const updateTrackerIdleTime$ = isTrackerPaused$.pipe(
    switchMap((isPaused) => {
      if (isPaused) {
        // Back from being away: turning a page goes on counting. Any other
        // pause was asked for, or has its own way back.
        return pausedByIdle
          ? fromEvent(document, PAGE_CHANGE).pipe(
              filter(() => !$isTrackerMenuOpen$),
              tap(() => {
                wasTrackerPaused = false;
                isTrackerPaused$.next(false);
              })
            )
          : NEVER;
      }
      pausedByIdle = false;
      return $trackerIdleTime$ <= 0
        ? NEVER
        : merge(
            fromEvent(document, PAGE_CHANGE),
            fromEvent<PointerEvent>(window, 'pointermove'),
            fromEvent<Event>(document, 'selectionchange')
          ).pipe(
            startWith(true),
            throttleTime(1000),
            tap(() => (trackerIdleTime = Date.now() + $trackerIdleTime$ * 1000))
          );
    }),
    reduceToEmptyString()
  );

  /**
   * Playback is reading, so it starts the clock.
   *
   * Before this, the tracker only ever started from the auto-start timer or a
   * double-click on the tracker icon — and auto-start is off by default. Press
   * play, listen for an hour, and nothing was recorded: the two flagship ways
   * of consuming a book were the two the statistics never saw.
   *
   * A reader who switched tracking off on purpose keeps it off — that is what
   * `userPausedTracking` is for. `wasTrackerPaused` cannot stand in for it: it
   * starts `true` merely because nothing has started the tracker yet.
   */
  $: if ($playbackMode$ !== 'manual' && $isTrackerPaused$ && !userPausedTracking) {
    isTrackerPaused$.next(false);
  }

  $: updateReadingPaces($readerRate$, $multiplier$, language, bookCharCount);

  $: hasReadingGoal = !!($readingGoal$.goalStartDate && todayKey >= $readingGoal$.goalStartDate);

  $: handleVisibilityChange(visibilityState);

  $: updateReadingGoalWindowForPausedState($isTrackerMenuOpen$);

  $: if (!$isTrackerPaused$) {
    updateLastExploredCharCount();
  }

  $: if (autoScroller && !autoScrollerTimer$) {
    autoScrollerTimer$ = autoScroller.wasAutoScrollerEnabled$.pipe(
      tap((isEnabled) => {
        if (isEnabled) {
          todayKey = getDateKey($startDayHoursForTracker$);
          autoScrollerStatistics = getDefaultStatistic(bookTitle, todayKey);
          lastExploredCharCountScroller = exploredCharCount;
        } else {
          autoScrollerStatistics = undefined;
        }
      }),
      switchMap((isEnabled) => (isEnabled ? interval(1000) : NEVER)),
      tap(() => {
        if (!autoScrollerStatistics) {
          return;
        }

        const diff = exploredCharCount - lastExploredCharCountScroller;

        lastExploredCharCountScroller = exploredCharCount;
        autoScrollerStatistics = {
          ...updateStatistic(autoScrollerStatistics, 1, diff, Date.now())
        };
      }),
      reduceToEmptyString()
    );
  }

  $: if ($trackerAutoPause$ !== TrackerAutoPause.OFF && !yomiPopover) {
    yomiPopover = document.querySelector(
      '.yomichan-popup,.yomichan-float,.yomitan-popup,.yomitan-float'
    );

    if (!yomiPopover) {
      yomiObserver.observe(document.body, { childList: true, subtree: false });
    }
  } else {
    yomiObserver.disconnect();
  }

  $: if ($trackerAutoPause$ !== TrackerAutoPause.OFF && !$trackerPopupDetection$) {
    if (yomiPopover) {
      dictionaryObserver.observe(yomiPopover, { attributes: true });
    }

    if (jpdbPopover) {
      dictionaryObserver.observe(jpdbPopover, { attributes: true });
    }
  } else {
    dictionaryObserver.disconnect();
  }

  onMount(init);

  onDestroy(() => {
    yomiObserver.disconnect();
    dictionaryObserver.disconnect();
    // Reader is closing — persist whatever session buffer is still open so a
    // reader-close during active reading doesn't drop the last stretch.
    commitActiveSession();
  });

  function handleYomiMutation() {
    yomiPopover = document.querySelector(
      '.yomichan-popup,.yomichan-float,.yomitan-popup,.yomitan-float'
    );

    if (yomiPopover) {
      yomiObserver.disconnect();
    }
  }

  function handleMutation() {
    if (!jpdbPopover && !yomiPopover) {
      return;
    }

    const isDisplayed = isDictionaryDisplayed();

    if (isDisplayed && !$isTrackerPaused$) {
      pausedByAutoPause = true;
      isTrackerPaused$.next(true);
    } else if (!isDisplayed && $isTrackerPaused$ && !wasTrackerPaused && pausedByAutoPause) {
      pausedByAutoPause = false;
      isTrackerPaused$.next(false);
    }
  }

  function isDictionaryDisplayed() {
    return (
      (yomiPopover && yomiPopover.style.visibility !== 'hidden') ||
      (jpdbPopover && jpdbPopover.style.opacity !== '0')
    );
  }

  function handleBlur() {
    if (
      $isTrackerPaused$ ||
      $trackerAutoPause$ !== TrackerAutoPause.STRICT ||
      ($trackerPopupDetection$ && isDictionaryDisplayed())
    ) {
      return;
    }

    pausedByAutoPause = true;
    isTrackerPaused$.next(true);
  }

  function handleFocus() {
    if (
      !$isTrackerPaused$ ||
      !pausedByAutoPause ||
      wasTrackerPaused ||
      $trackerAutoPause$ !== TrackerAutoPause.STRICT ||
      (!$trackerPopupDetection$ && isDictionaryDisplayed())
    ) {
      return;
    }

    pausedByAutoPause = false;
    isTrackerPaused$.next(false);
  }

  function updateLastExploredCharCount() {
    const referenceCharCount = frozenPosition !== -1 ? frozenPosition : exploredCharCount;

    if (lastExploredCharCount !== referenceCharCount) {
      previousLastExploredCharCount = lastExploredCharCount;
      lastExploredCharCount = referenceCharCount;
    }
  }

  function revertTrackerHistory({ detail: historyItem }: CustomEvent<TrackingHistory>) {
    const entry = statistics.get(historyItem.dateKey);

    if (!entry) {
      trackingHistory = trackingHistory.filter((item) => item.id !== historyItem.id);
      return;
    }

    actionInProgress = true;

    const lastStatisticModified = Date.now();

    updateStatistic(
      entry,
      -historyItem.timeDiff,
      -historyItem.characterDiff,
      lastStatisticModified
    );
    updateStatistic(
      sessionStatistics,
      -historyItem.timeDiff,
      -historyItem.characterDiff,
      lastStatisticModified
    );
    updateStatistic(
      allTimeStatistics,
      -historyItem.timeDiff,
      -historyItem.characterDiff,
      lastStatisticModified
    );

    statistics.set(entry.dateKey, entry);
    statisticsToStore.add(entry.dateKey);

    trackingHistory = trackingHistory.map((item) =>
      item.id === historyItem.id
        ? {
            id: historyItem.id,
            dateKey: historyItem.dateKey,
            dateTimeKey: getDateTimeString(lastStatisticModified),
            timeDiff: -historyItem.timeDiff,
            characterDiff: -historyItem.characterDiff,
            saved: false
          }
        : item
    );
    trackingHistory.sort((t1, t2) => (t2.dateTimeKey > t1.dateTimeKey ? 1 : -1));
    sessionStatistics = { ...sessionStatistics };

    updateReadingPaces();
    flushUpdates();
  }

  function handleVisibilityChange(state: DocumentVisibilityState) {
    if ($trackerAutoPause$ !== TrackerAutoPause.MODERATE) {
      return;
    }

    if (
      state === 'hidden' &&
      !$isTrackerPaused$ &&
      (!$trackerPopupDetection$ || !isDictionaryDisplayed())
    ) {
      pausedByAutoPause = true;
      isTrackerPaused$.next(true);
    } else if (
      state === 'visible' &&
      $isTrackerPaused$ &&
      pausedByAutoPause &&
      !wasTrackerPaused &&
      ($trackerPopupDetection$ || !isDictionaryDisplayed())
    ) {
      pausedByAutoPause = false;
      isTrackerPaused$.next(false);
    }
  }

  function updateReadingGoalWindowForPausedState(isTrackerMenuOpen: boolean) {
    if (isTrackerMenuOpen && wasTrackerPaused) {
      updateReadingGoalWindow();
    }
  }

  async function init() {
    try {
      todayKey = getDateKey($startDayHoursForTracker$);
      jpdbPopover = document.getElementById('jpdb-popup');

      const statisticsForTitle = await database.getStatisticsForBook(bookTitle);
      const setFirstBookReadResult = await database.setFirstBookRead(
        bookTitle,
        $startDayHoursForTracker$,
        statisticsForTitle[0]
      );

      bookStartDate = setFirstBookReadResult[0] as string;

      if (setFirstBookReadResult[1]) {
        dispatch('statisticsSaved');
      }

      for (let index = 0, { length } = statisticsForTitle; index < length; index += 1) {
        const statisticEntry = statisticsForTitle[index];

        statistics.set(statisticEntry.dateKey, statisticEntry);

        addToStatistic(allTimeStatistics, statisticEntry);

        if (todayKey === statisticEntry.dateKey) {
          addToStatistic(todaysStatistics, statisticEntry);
        }

        if (statisticEntry.completedBook && statisticEntry.completedData) {
          bookCompletionStatistics = statisticEntry.completedData;
        }
      }

      otherBooksStatistics = (await database.getStatisticsForTimeWindow('', '9')).filter(
        (entry) => entry.title !== bookTitle
      );
      manualTrack = startManualTrack($enginePace$[`manual:${bookTitle}`], [...statistics.values()]);
      updateReadingPaces();

      dispatch('trackerAvailable');
    } catch ({ message }: any) {
      logger.error(`Error initializing timer: ${message}`);
    }
  }

  async function updateReadingGoalWindow() {
    todayKey = getDateKey($startDayHoursForTracker$);
    todaysStatistics = statistics.get(todayKey) || getDefaultStatistic(bookTitle, todayKey);

    try {
      await tick();

      let currentClosedReadingGoal: BooksDbReadingGoal | undefined;

      if (!hasReadingGoal) {
        currentClosedReadingGoal = await database.getCurrentClosedReadingGoal(todayKey);

        if (!currentClosedReadingGoal) {
          return;
        }
      }

      currentReadingGoal = currentClosedReadingGoal || $readingGoal$;
      [currentReadingGoalStart, currentReadingGoalEnd, remainingTimeInReadingGoalWindow] =
        getReadingGoalWindow(todayKey, $startDayHoursForTracker$, currentReadingGoal);

      if (
        currentClosedReadingGoal?.goalEndDate &&
        currentClosedReadingGoal.goalEndDate < currentReadingGoalEnd
      ) {
        currentReadingGoalEnd = currentClosedReadingGoal.goalEndDate;

        const adjustedEndDate = getDate(currentReadingGoalEnd, $startDayHoursForTracker$);

        remainingTimeInReadingGoalWindow = toTimeString(
          (adjustedEndDate.getTime() + 8.64e7 - Date.now()) / 1000
        );
      }

      const statisticsForTimeWindow = await database.getStatisticsForTimeWindow(
        currentReadingGoalStart,
        currentReadingGoalEnd
      );

      currentTimeGoal = 0;
      currentCharacterGoal = 0;

      for (let index = 0, { length } = statisticsForTimeWindow; index < length; index += 1) {
        const statistic = statisticsForTimeWindow[index];

        currentTimeGoal += statistic.readingTime;
        currentCharacterGoal += statistic.charactersRead;
      }
    } catch ({ message }: any) {
      logger.error(`Error updating Goal Data: ${message}`);
    }
  }

  function processTicks() {
    const now = Date.now();
    const nowTick = trackerIdleTime ? Math.min(trackerIdleTime, now) : now;
    const trackerIdleTimeReached = trackerIdleTime && nowTick >= trackerIdleTime;
    const elapsed = Math.round((nowTick - lastTrackerTick) / 1000);

    lastTrackerTick = nowTick;

    if (trackerIdleTimeReached) {
      const idleSeconds = $adjustStatisticsAfterIdleTime$ ? $trackerIdleTime$ : 0;

      // Before pausing: that commits the session, which must not keep the idle
      // time the day's row gives back.
      if (frozenPosition === -1) {
        if (elapsed - idleSeconds) {
          processStatistics(0, elapsed - idleSeconds, lastTrackerTick, false);
        }
        sampleManual(0, elapsed - $trackerIdleTime$);
        commitActiveSession(nowTick - idleSeconds * 1000);
      }

      pausedByIdle = true;
      wasTrackerPaused = true;
      isTrackerPaused$.next(true);

      return;
    }

    if (frozenPosition === -1) {
      const characterDiff = exploredCharCount - lastExploredCharCount;
      let finalCharacterDiff =
        characterDiff < 0 && Math.abs(characterDiff) > sessionStatistics.charactersRead
          ? -sessionStatistics.charactersRead
          : characterDiff;

      if (
        (finalCharacterDiff > 0 &&
          $trackerForwardSkipThreshold$ &&
          finalCharacterDiff >= $trackerForwardSkipThreshold$) ||
        (finalCharacterDiff < 0 &&
          $trackerBackwardSkipThreshold$ &&
          finalCharacterDiff <= -Math.abs($trackerBackwardSkipThreshold$))
      ) {
        if ($trackerSkipThresholdAction$ === TrackerSkipThresholdAction.PAUSE) {
          wasTrackerPaused = true;
          isTrackerPaused$.next(true);
          return;
        }
        finalCharacterDiff = 0;
      }

      previousLastExploredCharCount = lastExploredCharCount;
      lastExploredCharCount = exploredCharCount;

      // Playback delivers a known amount of text; reading position does not
      // measure it (the follow-scroll corrects backwards and the delta goes
      // negative). Take the engine's number for the per-mode split.
      const playbackNow = playbackCharacters$.getValue();
      const playbackDiff = Math.max(0, playbackNow - lastPlaybackCharacters);
      lastPlaybackCharacters = playbackNow;
      if ($playbackMode$ === 'manual') sampleManual(finalCharacterDiff, elapsed);
      else sampleEngine($playbackMode$, playbackDiff, elapsed);

      processStatistics(
        finalCharacterDiff,
        elapsed,
        lastTrackerTick,
        now - lastTrackerFlushTime > 10000,
        $playbackMode$,
        playbackDiff
      );
    }
  }

  function addToStatistic(statisticObject: BooksDbStatistic, entry: BooksDbStatistic) {
    const statistic = statisticObject;

    statistic.title = entry.title;
    statistic.readingTime += entry.readingTime;
    statistic.charactersRead += entry.charactersRead;
    statistic.lastReadingSpeed = statistic.readingTime
      ? Math.ceil((3600 * statistic.charactersRead) / statistic.readingTime)
      : 0;
    statistic.minReadingSpeed = statistic.minReadingSpeed
      ? Math.min(statistic.minReadingSpeed, statistic.lastReadingSpeed)
      : statistic.lastReadingSpeed;
    statistic.altMinReadingSpeed = statistic.altMinReadingSpeed
      ? Math.min(statistic.altMinReadingSpeed, statistic.lastReadingSpeed)
      : statistic.lastReadingSpeed;
    statistic.maxReadingSpeed = Math.max(statistic.maxReadingSpeed, statistic.lastReadingSpeed);
    statistic.lastStatisticModified = Math.max(
      statistic.lastStatisticModified,
      entry.lastStatisticModified
    );
  }

  function updateStatistic(
    statisticObject: BooksDbStatistic,
    timeDiff: number,
    characterDiff: number,
    lastStatisticModified: number,
    mode: PlaybackMode = 'manual',
    playbackCharacterDiff = 0
  ) {
    const statistic = statisticObject;

    statistic.readingTime = Math.max(0, statistic.readingTime + timeDiff);
    statistic.charactersRead = Math.max(0, statistic.charactersRead + characterDiff);

    // The playback share is accumulated separately, from what the engine says
    // it delivered — the totals above still follow reading position, which is
    // what every existing number and the reading-goal logic are built on.
    if (mode === 'tts') {
      if (timeDiff > 0) statistic.ttsSeconds = (statistic.ttsSeconds || 0) + timeDiff;
      if (playbackCharacterDiff > 0) {
        statistic.ttsCharacters = (statistic.ttsCharacters || 0) + playbackCharacterDiff;
      }
    } else if (mode === 'typewriter') {
      if (timeDiff > 0) {
        statistic.typewriterSeconds = (statistic.typewriterSeconds || 0) + timeDiff;
      }
      if (playbackCharacterDiff > 0) {
        statistic.typewriterCharacters =
          (statistic.typewriterCharacters || 0) + playbackCharacterDiff;
      }
    }
    statistic.lastReadingSpeed = statistic.readingTime
      ? Math.ceil((3600 * statistic.charactersRead) / statistic.readingTime)
      : 0;
    statistic.minReadingSpeed = statistic.minReadingSpeed
      ? Math.min(statistic.minReadingSpeed, statistic.lastReadingSpeed)
      : statistic.lastReadingSpeed;
    statistic.maxReadingSpeed = Math.max(statistic.maxReadingSpeed, statistic.lastReadingSpeed);
    statistic.lastStatisticModified = lastStatisticModified;

    if (characterDiff) {
      statistic.altMinReadingSpeed = statistic.altMinReadingSpeed
        ? Math.min(statistic.altMinReadingSpeed, statistic.lastReadingSpeed)
        : statistic.lastReadingSpeed;
    }

    return statistic;
  }

  function sampleEngine(mode: PlaybackMode, characters: number, seconds: number) {
    // A longer gap is the machine waking from sleep, not a slow voice.
    if (mode === 'manual' || seconds <= 0 || seconds > 10) return;
    const key = `${mode}:${language}`;
    const speed = mode === 'tts' ? $readerRate$ : $multiplier$;
    enginePace$.next({
      ...$enginePace$,
      [key]: addEngineSample($enginePace$[key], characters, seconds, speed)
    });
  }

  function sampleManual(characters: number, seconds: number) {
    const before = manualTrack.sample;
    // Waking from sleep, as above.
    manualTrack = trackManual(manualTrack, characters, seconds > 10 ? 0 : seconds);
    if (manualTrack.sample && manualTrack.sample !== before) {
      // ponytail: one small entry per book ever read here, never removed; drop
      // them with the book if localStorage ever gets tight.
      enginePace$.next({ ...$enginePace$, [`manual:${bookTitle}`]: manualTrack.sample });
    }
  }

  /** The arguments only tell Svelte when to call this again. */
  function updateReadingPaces(..._changed: unknown[]) {
    // Scanned pages and comics have next to no text to measure the rest by.
    if (!bookCharCount || (isPdfBook && bookCharCount < 50 * (sectionData?.length || 0))) {
      readingPaces = undefined;
      return;
    }
    readingPaces = resolvePaces({
      bookRows: [...statistics.values()],
      otherRows: otherBooksStatistics,
      manualSample: manualTrack.sample,
      ttsSample: $enginePace$[`tts:${language}`],
      typewriterSample: $enginePace$[`typewriter:${language}`],
      ttsRate: $readerRate$,
      typewriterSpeed: $multiplier$
    });
  }
</script>

{$readingTracker$ ?? ''}
{$updateTrackerIdleTime$ ?? ''}
{$autoScrollerTimer$ ?? ''}

<svelte:window on:blur={handleBlur} on:focus={handleFocus} />
<svelte:document bind:visibilityState />

{#if $isTrackerMenuOpen$}
  <div
    class="writing-horizontal-tb fixed top-0 left-0 z-[60] flex h-full w-full max-w-xl flex-col justify-between"
    style:color={fontColor}
    style:background-color={backgroundColor}
    in:fly|local={{ x: -100, duration: 100, easing: quintInOut }}
    use:clickOutside={() => {
      if (!actionInProgress) {
        dialogManager.dialogs$.next([]);
        dispatch('trackerMenuClosed');
      }
    }}
  >
    <BookTimerMenu
      {fontColor}
      {backgroundColor}
      {actionInProgress}
      {hadError}
      {currentReadingGoal}
      {currentTimeGoal}
      {currentCharacterGoal}
      {currentReadingGoalStart}
      {currentReadingGoalEnd}
      {remainingTimeInReadingGoalWindow}
      {readingPaces}
      {bookCharCount}
      {exploredCharCount}
      {lastExploredCharCount}
      {previousLastExploredCharCount}
      {frozenPosition}
      {trackingHistory}
      {sessionStatistics}
      {todaysStatistics}
      {allTimeStatistics}
      {bookCompletionStatistics}
      {autoScrollerStatistics}
      {bookStartDate}
      {sectionData}
      canSaveStatistics={statisticsToStore.size > 0}
      bind:wasTrackerPaused
      on:trackerMenuClosed
      on:freezeCurrentLocation
      on:updateCurrentLocation={updateLastExploredCharCount}
      on:saveStatistics={() => flushUpdates()}
      on:revertStatistic={revertTrackerHistory}
    />
  </div>
{/if}
