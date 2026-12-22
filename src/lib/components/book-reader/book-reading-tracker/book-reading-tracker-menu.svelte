<script lang="ts">
  import {
    faChevronLeft,
    faChevronRight,
    faFloppyDisk,
    faPause,
    faPlay,
    faRepeat,
    faSpinner,
    faTrash,
    faXmark,
    type IconDefinition,
    faLock
  } from '@fortawesome/free-solid-svg-icons';
  import type { TrackingHistory } from '$lib/components/book-reader/book-reading-tracker/book-reading-tracker';
  import {
    getChapterData,
    type SectionWithProgress
  } from '$lib/components/book-reader/book-toc/book-toc';
  import {
    secondsLeft,
    type ReadingPace,
    type ReadingPaces
  } from '$lib/components/book-reader/finish-estimate';
  import type { PlaybackMode } from '$lib/components/book-reader/playback-progress';
  import { formatDuration } from '$lib/components/statistics/statistics-format';
  import { dialogManager } from '$lib/data/dialog-manager';
  import type { BooksDbStatistic } from '$lib/data/database/books-db/versions/books-db';
  import type { ReadingGoal } from '$lib/data/reading-goal';
  import { lastBlurredTrackerItems$, skipKeyDownListener$ } from '$lib/data/store';
  import { secondsToMinutes, toTimeString } from '$lib/functions/statistic-util';
  import { caluclatePercentage, activateOnKeyup } from '$lib/functions/utils';
  import { createEventDispatcher, onMount } from 'svelte';
  import Fa from 'svelte-fa';
  import { t } from '$lib/i18n';

  // Section id keys are stable identifiers (used in equality checks
  // throughout the template) — DO NOT translate them. `labelKey` maps
  // each id to its display key resolved at render time.
  const SECTION_LABEL_KEYS: Record<string, string> = {
    '当前会话': 'tracker.section.session',
    '今日': 'tracker.section.today',
    '累计': 'tracker.section.allTime',
    '已完成': 'tracker.section.completed',
    '自动滚动': 'tracker.section.autoScroll'
  };

  export let fontColor: string;
  export let backgroundColor: string;
  export let actionInProgress: boolean;
  export let hadError: boolean;
  export let currentReadingGoal: ReadingGoal | undefined;
  export let currentTimeGoal: number;
  export let currentCharacterGoal: number;
  export let currentReadingGoalStart: string;
  export let currentReadingGoalEnd: string;
  export let remainingTimeInReadingGoalWindow: string;
  export let wasTrackerPaused: boolean;
  export let canSaveStatistics: boolean;
  export let readingPaces: ReadingPaces | undefined;
  export let bookCharCount: number;
  export let sectionData: SectionWithProgress[];
  export let exploredCharCount: number;
  export let lastExploredCharCount: number;
  export let previousLastExploredCharCount: number;
  export let frozenPosition: number;
  export let trackingHistory: TrackingHistory[];
  export let sessionStatistics: BooksDbStatistic;
  export let todaysStatistics: BooksDbStatistic;
  export let allTimeStatistics: BooksDbStatistic;
  export let bookCompletionStatistics:
    | Omit<BooksDbStatistic, 'title' | 'lastStatisticModified'>
    | undefined;
  export let autoScrollerStatistics: BooksDbStatistic | undefined;
  export let bookStartDate: string;

  const dispatch = createEventDispatcher<{
    trackerMenuClosed: void;
    updateCurrentLocation: void;
    freezeCurrentLocation: void;
    saveStatistics: void;
    revertStatistic: TrackingHistory;
  }>();

  const actions = [
    { icon: faPlay, event: 'toggleTracker', titleKey: 'tracker.action.toggle' },
    { icon: faRepeat, event: 'updateCurrentLocation', titleKey: 'tracker.action.updateLocation' },
    { icon: faLock, event: 'freezeCurrentLocation', titleKey: 'tracker.action.freezeLocation' },
    { icon: faFloppyDisk, event: 'saveStatistics', titleKey: 'tracker.action.save' }
  ];

  const trackingItemsPerPage = 15;

  let trackingHistoryIndex = 0;
  let chapterCharactersLeft: number | undefined;

  const ETA_ROWS: { mode: PlaybackMode; labelKey: string }[] = [
    { mode: 'manual', labelKey: 'tracker.eta.manual' },
    { mode: 'typewriter', labelKey: 'tracker.eta.typewriter' },
    { mode: 'tts', labelKey: 'tracker.eta.tts' }
  ];

  $: allStatistics = autoScrollerStatistics
    ? [
        { id: '当前会话', ...sessionStatistics },
        { id: '今日', ...todaysStatistics },
        { id: '累计', ...allTimeStatistics },
        ...(bookCompletionStatistics
          ? [{ id: '已完成', ...bookCompletionStatistics }]
          : []),
        { id: '自动滚动', ...autoScrollerStatistics }
      ]
    : [
        { id: '当前会话', ...sessionStatistics },
        { id: '今日', ...todaysStatistics },
        { id: '累计', ...allTimeStatistics },
        ...(bookCompletionStatistics
          ? [{ id: '已完成', ...bookCompletionStatistics }]
          : [])
      ];

  $: currentTrackingHistoryIndex = Math.max(0, trackingHistoryIndex * trackingItemsPerPage);

  $: trackingHistoryItems = trackingHistory.slice(
    currentTrackingHistoryIndex,
    currentTrackingHistoryIndex + trackingItemsPerPage
  );

  $: hasNextPage = trackingHistory.length > currentTrackingHistoryIndex + trackingItemsPerPage;

  onMount(() => {
    $skipKeyDownListener$ = true;
    dialogManager.dialogs$.next([
      {
        component: '<div/>',
        disableCloseOnClick: true
      }
    ]);

    if (sectionData) {
      const [mainChapters, chapterIndex] = getChapterData(sectionData);
      const currentChapter = mainChapters[chapterIndex];
      chapterCharactersLeft =
        (currentChapter.startCharacter ?? 0) +
        (currentChapter.characters ?? 0) -
        (exploredCharCount ?? 0);
    }

    return () => {
      $skipKeyDownListener$ = false;
      dialogManager.dialogs$.next([]);
    };
  });

  /** Takes $t so the template re-renders when the language changes. */
  function etaText(translate: typeof $t, pace: ReadingPace | null) {
    if (!pace) return '—';
    const about = pace.guess ? translate('tracker.eta.about') : '';
    const book = about + formatDuration(secondsLeft(bookCharCount - exploredCharCount, pace));
    return chapterCharactersLeft === undefined
      ? book
      : translate('tracker.eta.withChapter', {
          book,
          chapter: about + formatDuration(secondsLeft(chapterCharactersLeft, pace))
        });
  }

  function executeAction(event: string) {
    switch (event) {
      case 'toggleTracker':
        wasTrackerPaused = !wasTrackerPaused;
        break;
      case 'updateCurrentLocation':
      case 'freezeCurrentLocation':
      case 'saveStatistics':
        dispatch(event);
        break;

      default:
        break;
    }
  }

  function handleBlurredKey(dataKey: string) {
    if (window.getSelection()?.toString().trim()) {
      return;
    }

    if ($lastBlurredTrackerItems$.has(dataKey)) {
      $lastBlurredTrackerItems$.delete(dataKey);
    } else {
      $lastBlurredTrackerItems$.add(dataKey);
    }

    $lastBlurredTrackerItems$ = new Set([...$lastBlurredTrackerItems$]);
  }

  function getActionIcon(
    action: { icon: IconDefinition; event: string; titleKey: string },
    trackerPaused: boolean
  ) {
    if (action.event === 'toggleTracker') {
      return trackerPaused ? faPlay : faPause;
    }

    return action.icon;
  }

  function getActionLabelKey(
    action: { event: string; titleKey: string },
    trackerPaused: boolean,
    frozen: boolean
  ) {
    switch (action.event) {
      case 'toggleTracker':
        return trackerPaused ? 'tracker.short.start' : 'tracker.short.pause';
      case 'updateCurrentLocation':
        return 'tracker.short.update';
      case 'freezeCurrentLocation':
        return frozen ? 'tracker.short.unlock' : 'tracker.short.lock';
      default:
        return action.titleKey;
    }
  }
</script>

<div class="flex items-center justify-between min-h-[60px] px-4">
  <div class="mr-4">
    {#if hadError}
      {$t('tracker.lastUpdateFailed')}
    {/if}
  </div>
  <div
    tabindex="0"
    role="button"
    title={$t('tracker.close')}
    class="btn-icon hover-danger"
    on:click={() => dispatch('trackerMenuClosed')}
    on:keyup={activateOnKeyup}
  >
    <Fa icon={faXmark} />
  </div>
</div>
<div class="flex flex-1 flex-col overflow-auto p-4 text-body">
  {#if currentReadingGoal}
    <div class="mb-6">
      {#if currentReadingGoal.timeGoal}
        {@const timeGoalPercentage = caluclatePercentage(
          currentTimeGoal,
          currentReadingGoal.timeGoal
        )}
        <div>
          {$t('tracker.timeGoalRow', { used: secondsToMinutes(currentTimeGoal), goal: secondsToMinutes(currentReadingGoal.timeGoal), pct: timeGoalPercentage })}
        </div>
        <!-- eslint-disable-next-line svelte/no-unknown-style-directive-property -->
        <div class="w-full rounded-full h-2.5" style:background-Color={fontColor}>
          <div
            class="h-2.5 rounded-full opacity-70"
            style:width={`${Math.min(100, timeGoalPercentage)}%`}
            style:background-color={backgroundColor}
          ></div>
        </div>
      {/if}
      {#if currentReadingGoal.characterGoal}
        {@const characterGoalPercentage = caluclatePercentage(
          currentCharacterGoal,
          currentReadingGoal.characterGoal
        )}
        <div class="mt-4">
          {$t('tracker.charGoalRow', { used: currentCharacterGoal, goal: currentReadingGoal.characterGoal, pct: characterGoalPercentage })}
        </div>
        <!-- eslint-disable-next-line svelte/no-unknown-style-directive-property -->
        <div class="w-full rounded-full h-2.5" style:background-Color={fontColor}>
          <!-- eslint-disable svelte/no-unknown-style-directive-property -->
          <div
            class="h-2.5 rounded-full opacity-70"
            style:width={`${Math.min(100, characterGoalPercentage)}%`}
            style:background-Color={backgroundColor}
          ></div>
          <!-- eslint-enable svelte/no-unknown-style-directive-property -->
        </div>
      {/if}
      <div class="grid grid-cols-[max-content,auto] gap-x-4 gap-y-2 mt-4">
        <div>{$t('tracker.currentReadingGoal')}</div>
        <div class="flex flex-col sm:block">
          <span>{currentReadingGoalStart}</span>
          {#if currentReadingGoalEnd && currentReadingGoalStart !== currentReadingGoalEnd}
            <span>-</span>
            <span>{currentReadingGoalEnd}</span>
          {/if}
        </div>
        <div>{$t('tracker.timeRemaining')}</div>
        <div>
          {remainingTimeInReadingGoalWindow}
        </div>
      </div>
    </div>
  {/if}
  {#each allStatistics as statistic (statistic.id)}
    <div class="mb-7 last:mb-4">
      <div class="flex items-center">
        <div>
          {$t(SECTION_LABEL_KEYS[statistic.id] ?? statistic.id)}
        </div>
        {#if statistic.id === '当前会话'}
          {#each actions as action (action.event)}
            {#if action.event !== 'saveStatistics' || (action.event === 'saveStatistics' && canSaveStatistics)}
              <!-- Worded: ▶ ⟳ ⟲ alone left three unrelated actions to the
                   tooltip, and ⟲ (lock the counted position) read as undo. -->
              <button
                type="button"
                class="settings-btn ml-3"
                title={$t(action.titleKey)}
                on:click={() => executeAction(action.event)}
              >
                <Fa icon={getActionIcon(action, wasTrackerPaused)} />
                {$t(getActionLabelKey(action, wasTrackerPaused, frozenPosition > -1))}
              </button>
            {/if}
          {/each}
        {/if}
      </div>
      <hr class="border-current/20" />
      <div class="grid grid-cols-[max-content,auto] gap-x-4 gap-y-2">
        {#if statistic.id === '累计'}
          <div class="mt-3">{$t('tracker.startDate')}</div>
          <div class="mt-3">{bookStartDate}</div>
        {/if}
        {#if statistic.id === '已完成' && bookCompletionStatistics}
          <div class="mt-3">{$t('tracker.completedDate')}</div>
          <div class="mt-3">{bookCompletionStatistics.dateKey}</div>
        {/if}
        <button
          class="text-left"
          class:mt-3={statistic.id !== '累计' && statistic.id !== '已完成'}
          on:click={() => handleBlurredKey('charactersRead')}
        >
          {$t(statistic.sectionsTotal ? 'tracker.pagesRead' : 'tracker.charsRead')}
        </button>
        <div
          role="button"
          tabindex="0"
          class:blur={$lastBlurredTrackerItems$.has('charactersRead')}
          class:mt-3={statistic.id !== '累计' && statistic.id !== '已完成'}
          on:click={() => handleBlurredKey('charactersRead')}
          on:keyup={activateOnKeyup}
        >
          {#if statistic.sectionsTotal}
            {statistic.sectionsRead ?? 0} / {statistic.sectionsTotal}
          {:else}
            {statistic.charactersRead}
          {/if}
        </div>
        <button class="text-left" on:click={() => handleBlurredKey('lastReadingSpeed')}>
          {$t('tracker.speed')}
        </button>
        <div
          role="button"
          tabindex="0"
          class:blur={$lastBlurredTrackerItems$.has('lastReadingSpeed')}
          on:click={() => handleBlurredKey('lastReadingSpeed')}
          on:keyup={activateOnKeyup}
        >
          {statistic.lastReadingSpeed} / h
        </div>
        <button class="text-left" on:click={() => handleBlurredKey('readingTime')}>
          {$t('tracker.readingTime')}
        </button>
        <div
          role="button"
          tabindex="0"
          class:blur={$lastBlurredTrackerItems$.has('readingTime')}
          on:click={() => handleBlurredKey('readingTime')}
          on:keyup={activateOnKeyup}
        >
          {toTimeString(statistic.readingTime)}
        </div>
        {#if statistic.id === '当前会话'}
          {#if readingPaces}
            {#each ETA_ROWS as row (row.mode)}
              {@const pace = readingPaces[row.mode]}
              <button class="text-left" on:click={() => handleBlurredKey('finishETA')}>
                {$t(row.labelKey)}
              </button>
              <div
                role="button"
                tabindex="0"
                title={pace
                  ? pace.guess
                    ? $t('tracker.eta.guessHint')
                    : undefined
                  : $t('tracker.eta.noneHint')}
                class:blur={$lastBlurredTrackerItems$.has('finishETA')}
                on:click={() => handleBlurredKey('finishETA')}
                on:keyup={activateOnKeyup}
              >
                {etaText($t, pace)}
              </div>
            {/each}
          {/if}

          <div class="mt-3">{$t('tracker.currentPos')}</div>
          <div class="mt-3">{lastExploredCharCount}</div>
          <div>{$t('tracker.lastPos')}</div>
          <div>{previousLastExploredCharCount}</div>
          {#if frozenPosition > -1}
            <div>{$t('tracker.frozenPos')}</div>
            <div>{frozenPosition}</div>
          {/if}
        {/if}
      </div>
      {#if statistic.id === '当前会话' && trackingHistoryItems.length}
        <details class="mt-3 mr-4">
          <summary class="cursor-pointer">{$t('tracker.recentHistory')}</summary>
          <div class="grid grid-cols-[repeat(4,max-content)] gap-x-8 items-center">
            {#each trackingHistoryItems as trackingHistoryItem (trackingHistoryItem.id)}
              <div>{trackingHistoryItem.dateTimeKey}</div>
              <div
                class:text-green-500={trackingHistoryItem.timeDiff > 0}
                class:text-danger={trackingHistoryItem.timeDiff < 0}
              >
                {trackingHistoryItem.timeDiff}
              </div>
              <div
                class:text-green-500={trackingHistoryItem.characterDiff > 0}
                class:text-danger={trackingHistoryItem.characterDiff < 0}
              >
                {trackingHistoryItem.characterDiff}
              </div>
              <div class="flex">
                <button
                  title={$t('tracker.undoItem')}
                  class="btn-icon btn-icon-sm hover-danger"
                  on:click={() => dispatch('revertStatistic', trackingHistoryItem)}
                >
                  <Fa icon={faTrash} />
                </button>
                <div
                  title={$t('tracker.savedToDb')}
                  class="ml-4 cursor-not-allowed"
                  class:text-green-500={trackingHistoryItem.saved}
                >
                  <Fa icon={faFloppyDisk} />
                </div>
              </div>
            {/each}
          </div>
          <div class="flex justify-between mt-3">
            <button
              title={currentTrackingHistoryIndex === 0 ? '' : $t('tracker.prevPage')}
              class="btn-icon"
              disabled={currentTrackingHistoryIndex === 0}
              on:click={() => (trackingHistoryIndex -= 1)}
            >
              <Fa icon={faChevronLeft} />
            </button>
            <button
              title={hasNextPage ? $t('tracker.nextPage') : ''}
              class="btn-icon"
              disabled={!hasNextPage}
              on:click={() => (trackingHistoryIndex += 1)}
            >
              <Fa icon={faChevronRight} />
            </button>
          </div>
        </details>
      {/if}
    </div>
  {/each}
  {#if actionInProgress}
    <div class="tap-highlight-transparent absolute inset-0 bg-black/[.2]" />
    <div class="absolute inset-0 flex h-full w-full items-center justify-center text-7xl">
      <Fa icon={faSpinner} spin />
    </div>
  {/if}
</div>
