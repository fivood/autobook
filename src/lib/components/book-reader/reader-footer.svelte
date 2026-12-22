<script lang="ts">
  import { createEventDispatcher } from 'svelte';
  import {
    faBookOpen,
    faCloudBolt,
    faICursor,
    faStopwatch,
    faVolumeHigh
  } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import { isTrackerPaused$ } from '$lib/components/book-reader/book-reading-tracker/book-reading-tracker';
  import {
    getChapterData,
    type SectionWithProgress
  } from '$lib/components/book-reader/book-toc/book-toc';
  import { secondsLeft, type ReadingPaces } from '$lib/components/book-reader/finish-estimate';
  import { playbackMode$ } from '$lib/components/book-reader/playback-progress';
  import { formatDuration } from '$lib/components/statistics/statistics-format';
  import { logger } from '$lib/data/logger';
  import {
    showCharacterCounter$,
    showFinishEstimate$,
    showFooterChapterCharacterCounter$,
    showFooterChapterPercentage$,
    showPercentage$
  } from '$lib/data/store';
  import { multiClickHandler } from '$lib/functions/multi-click-handler';
  import { pulseElement } from '$lib/functions/range-util';
  import { activateOnKeyup, getWeightedAverage } from '$lib/functions/utils';
  import { t } from '$lib/i18n';

  export let sectionData: SectionWithProgress[] | undefined;
  export let exploredCharCount = 0;
  export let bookCharCount = 0;
  export let fontColor: string | undefined;
  /** Set where the text scrolls underneath: without it the two print over
   *  each other. */
  export let backgroundColor: string | undefined = undefined;
  export let readingPaces: ReadingPaces | undefined = undefined;
  export let showTrackerIcon = false;
  export let trackerFrozen = false;
  export let replicationPending = false;
  export let replicationFailing = false;
  export let isReplicating = false;

  const dispatch = createEventDispatcher<{
    trackerClick: void;
    trackerDblClick: void;
    replicate: void;
  }>();

  let showFooter = true;

  /** Same icons as the playback buttons. */
  const ESTIMATES = [
    { mode: 'manual', icon: faBookOpen, labelKey: 'tracker.eta.manual' },
    { mode: 'typewriter', icon: faICursor, labelKey: 'tracker.eta.typewriter' },
    { mode: 'tts', icon: faVolumeHigh, labelKey: 'tracker.eta.tts' }
  ] as const;

  $: footerChapterProgress = getCurrentChapterProgress(sectionData);

  function getCurrentChapterProgress(sectionData: SectionWithProgress[] | undefined) {
    if (
      (!$showFooterChapterCharacterCounter$ && !$showFooterChapterPercentage$) ||
      !sectionData?.length
    ) {
      return '';
    }

    let chapterProgress = '';
    let chapterCharacters = '';

    const [mainChapters, chapterIndex, referenceId] = getChapterData(sectionData);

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
</script>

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
  style:color={fontColor}
  style:background-color={backgroundColor}
  on:click={() => (showFooter = !showFooter)}
  on:keyup={activateOnKeyup}
>
  <div class="flex h-full">
    {#if showTrackerIcon}
      <div
        role="button"
        title={($isTrackerPaused$ ? $t('readerFooter.statsMenuPaused') : $t('readerFooter.statsMenu')) +
          (trackerFrozen ? $t('readerFooter.statsFrozen') : '')}
        class="flex h-full w-8 items-center justify-center text-sm sm:text-lg"
        class:text-danger={$isTrackerPaused$}
        class:animate-pulse={trackerFrozen}
        use:multiClickHandler={[() => dispatch('trackerClick'), () => dispatch('trackerDblClick')]}
      >
        <!-- A stopwatch, not ▶ / ⏸: that pair is the typewriter's, one corner
             over, and starting playback resumes tracking — so pressing play
             flipped this one too, and it read as a second play button. Paused
             still shows as text-danger. -->
        <Fa icon={faStopwatch} />
      </div>
    {/if}
    {#if replicationPending}
      <div
        tabindex="0"
        role="button"
        class="flex h-full w-8 items-center justify-center text-sm sm:text-lg"
        class:text-danger={replicationFailing}
        class:animate-pulse={replicationFailing || isReplicating}
        on:click|stopPropagation={() => dispatch('replicate')}
        on:keyup={activateOnKeyup}
      >
        <Fa icon={faCloudBolt} />
      </div>
    {/if}
    {#if showFooter && $showFinishEstimate$ && readingPaces && bookCharCount}
      <div class="ml-1 flex items-center gap-3 tabular-nums">
        {#each ESTIMATES as item (item.mode)}
          {@const pace = readingPaces[item.mode]}
          {#if pace}
            {@const left =
              (pace.guess ? $t('tracker.eta.about') : '') +
              formatDuration(secondsLeft(bookCharCount - exploredCharCount, pace))}
            <!-- Narrow windows keep only the way being read right now. -->
            <span
              class="items-center gap-1 whitespace-nowrap {$playbackMode$ === item.mode
                ? 'flex font-bold'
                : 'hidden sm:flex'}"
              title={`${$t(item.labelKey)} ${left}${pace.guess ? `\n${$t('tracker.eta.guessHint')}` : ''}`}
            >
              <Fa icon={item.icon} size="sm" />
              {left}
            </span>
          {/if}
        {/each}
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
      style:color={fontColor}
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
