<script lang="ts">
  import { browser } from '$app/environment';
  import ButtonToggleGroup from '$lib/components/button-toggle-group/button-toggle-group.svelte';
  import {
    optionsForToggle,
    type ToggleOption
  } from '$lib/components/button-toggle-group/toggle-option';
  import SettingsDimensionPopover from '$lib/components/settings/settings-dimension-popover.svelte';
  import SettingsItemGroup from '$lib/components/settings/settings-item-group.svelte';
  import SettingsSectionHeader from '$lib/components/settings/settings-section-header.svelte';
  import { inputClasses } from '$lib/css-classes';
  import { BlurMode } from '$lib/data/blur-mode';
  import {
    autoBookmark$,
    autoBookmarkTime$,
    autoPositionOnResize$,
    avoidPageBreak$,
    confirmClose$,
    customReadingPointEnabled$,
    disableWheelNavigation$,
    enableReaderWakeLock$,
    enableTapEdgeToFlip$,
    firstDimensionMargin$,
    hideSpoilerImage$,
    hideSpoilerImageMode$,
    horizontalCustomReadingPosition$,
    lastBookHasImages$,
    manualBookmark$,
    pageColumns$,
    pauseTrackerOnCustomPointChange$,
    prioritizeReaderStyles$,
    secondDimensionMaxValue$,
    selectionToBookmarkEnabled$,
    showCharacterCounter$,
    showFooterChapterCharacterCounter$,
    showFinishEstimate$,
    showFooterChapterPercentage$,
    showPercentage$,
    statisticsEnabled$,
    swipeThreshold$,
    verticalCustomReadingPosition$,
    viewMode$,
    writingMode$
  } from '$lib/data/store';
  import { ViewMode } from '$lib/data/view-mode';
  import { activateOnKeyup } from '$lib/functions/utils';
  import { t } from '$lib/i18n';

  /** Off inside the reader drawer, which titles itself — same as settings-tts. */
  export let showSectionHeader = true;
  /** The reader's top bar has its own toggle for this; the drawer drops it. */
  export let showViewMode = true;

  $: verticalMode = $writingMode$ === 'vertical-rl';
  $: wakeLockSupported = browser && 'wakeLock' in navigator;

  $: optionsForViewMode = [
    { id: ViewMode.Continuous, text: $t('settings.value.viewMode.continuous') },
    { id: ViewMode.Paginated, text: $t('settings.value.viewMode.paginated') }
  ] as ToggleOption<ViewMode>[];

  $: optionsForBlurMode = [
    { id: BlurMode.NONE, text: $t('settings.value.blur.none') },
    { id: BlurMode.AFTER_TOC, text: $t('settings.value.blur.cover') },
    { id: BlurMode.ALL, text: $t('settings.value.blur.all') }
  ] as ToggleOption<BlurMode>[];

  /**
   * One three-state control instead of an on/off switch plus a scope picker
   * that only appeared once it was on. Two stores still back it because both
   * are read elsewhere — the boolean drives a content class, the mode rides in
   * the formatted-book cache key — but "off" and "scope" were never two
   * decisions, and hiding one behind the other made a small feature look like
   * a section of its own.
   */
  // Deliberately a plain `let`, seeded once, not a `$:` derived from the two
  // stores. ButtonToggleGroup only offers two-way binding, so a derived value
  // that also wrote back would emit -> recompute -> emit.
  let blurChoice: BlurMode = hideSpoilerImage$.getValue()
    ? hideSpoilerImageMode$.getValue()
    : BlurMode.NONE;

  function applyBlurChoice(choice: BlurMode) {
    if (choice === BlurMode.NONE) {
      hideSpoilerImage$.next(false);
      hideSpoilerImageMode$.next(BlurMode.NONE);
      return;
    }
    hideSpoilerImage$.next(true);
    hideSpoilerImageMode$.next(choice);
  }

  $: applyBlurChoice(blurChoice);

  $: autoBookmarkTooltip = $t('settings.tip.autoBookmark', { n: $autoBookmarkTime$ });
  $: avoidPageBreakTooltip = $avoidPageBreak$
    ? $t('settings.tip.avoidBreak.on')
    : $t('settings.tip.avoidBreak.off');
</script>

{#if showViewMode}
  {#if showSectionHeader}
    <SettingsSectionHeader title={$t('settings.section.viewMode')} hint={$t('settings.section.viewModeHint')} />
  {/if}
  <div class="h-full">
    <SettingsItemGroup title={$t('settings.item.readerView')}>
      <ButtonToggleGroup options={optionsForViewMode} bind:selectedOptionId={$viewMode$} />
    </SettingsItemGroup>
  </div>
{/if}


<!-- 视图模式专属 -->
<SettingsSectionHeader title={$t($viewMode$ === ViewMode.Continuous ? 'settings.section.readerBehavior.continuous' : 'settings.section.readerBehavior.paginated')} hint={$t($viewMode$ === ViewMode.Continuous ? 'settings.section.readerBehavior.continuousHint' : 'settings.section.readerBehavior.paginatedHint')} />
{#if $viewMode$ === ViewMode.Continuous}
  <SettingsItemGroup
    title={$t('settings.item.customReadingPoint')}
    tooltip={$t('settings.tip.customReadingPoint')}
  >
    <div class="flex items-center">
      <ButtonToggleGroup
        options={optionsForToggle}
        bind:selectedOptionId={$customReadingPointEnabled$}
      />
      {#if $customReadingPointEnabled$}
        <div
          tabindex="0"
          role="button"
          class="ml-4 hover:underline"
          on:click={() => {
            verticalCustomReadingPosition$.next(100);
            horizontalCustomReadingPosition$.next(0);
          }}
          on:keyup={activateOnKeyup}
        >
          {$t('settings.button.resetReadingPoint')}
        </div>
      {/if}
    </div>
  </SettingsItemGroup>
  <SettingsItemGroup title={$t('settings.item.autoRepositionOnResize')}>
    <ButtonToggleGroup
      options={optionsForToggle}
      bind:selectedOptionId={$autoPositionOnResize$}
    />
  </SettingsItemGroup>
{:else}
  <SettingsItemGroup title={$t('settings.item.avoidPaginationBreak')} tooltip={avoidPageBreakTooltip}>
    <ButtonToggleGroup options={optionsForToggle} bind:selectedOptionId={$avoidPageBreak$} />
  </SettingsItemGroup>
  <SettingsItemGroup
    title={$t('settings.item.selectionBookmark')}
    tooltip={$t('settings.tip.selectionBookmark')}
  >
    <ButtonToggleGroup
      options={optionsForToggle}
      bind:selectedOptionId={$selectionToBookmarkEnabled$}
    />
  </SettingsItemGroup>
  <SettingsItemGroup title={$t('settings.item.tapToTurnPage')} tooltip={$t('settings.tip.tapToTurnPage')}>
    <ButtonToggleGroup options={optionsForToggle} bind:selectedOptionId={$enableTapEdgeToFlip$} />
  </SettingsItemGroup>
  {#if !verticalMode}
    <SettingsItemGroup title={$t('settings.item.columnCount')} tooltip={$t('settings.tip.columnCount')}>
      <input type="number" class={inputClasses} step="1" min="0" bind:value={$pageColumns$} />
    </SettingsItemGroup>
  {/if}
  <SettingsItemGroup title={$t('settings.item.swipeThreshold')} tooltip={$t('settings.tip.swipeThreshold')}>
    <input
      type="number"
      step="1"
      min="10"
      class={inputClasses}
      bind:value={$swipeThreshold$}
      on:blur={() => {
        if ($swipeThreshold$ < 10 || typeof $swipeThreshold$ !== 'number') $swipeThreshold$ = 10;
      }}
    />
  </SettingsItemGroup>
  <SettingsItemGroup title={$t('settings.item.disableWheelPageTurn')}>
    <ButtonToggleGroup
      options={optionsForToggle}
      bind:selectedOptionId={$disableWheelNavigation$}
    />
  </SettingsItemGroup>
{/if}

<SettingsSectionHeader title={$t('settings.section.readerArea')} hint={$t('settings.section.readerAreaHint')} />
<SettingsItemGroup title={verticalMode ? $t('settings.item.readerPaddingH') : $t('settings.item.readerPaddingV')}>
  <SettingsDimensionPopover
    slot="header"
    isFirstDimension
    isVertical={verticalMode}
    bind:dimensionValue={$firstDimensionMargin$}
  />
  <input
    type="number"
    class={inputClasses}
    step="1"
    min="0"
    bind:value={$firstDimensionMargin$}
  />
</SettingsItemGroup>
<SettingsItemGroup title={verticalMode ? $t('settings.item.readerMaxHeight') : $t('settings.item.readerMaxWidth')}>
  <SettingsDimensionPopover
    slot="header"
    isVertical={verticalMode}
    bind:dimensionValue={$secondDimensionMaxValue$}
  />
  <input
    type="number"
    class={inputClasses}
    step="1"
    min="0"
    bind:value={$secondDimensionMaxValue$}
  />
</SettingsItemGroup>

<SettingsSectionHeader title={$t('settings.section.bookmarks')} hint={$t('settings.section.bookmarksHint')} />
<SettingsItemGroup title={$t('settings.item.autoBookmark')} tooltip={autoBookmarkTooltip}>
  <ButtonToggleGroup options={optionsForToggle} bind:selectedOptionId={$autoBookmark$} />
</SettingsItemGroup>
{#if $autoBookmark$}
  <SettingsItemGroup title={$t('settings.item.autoBookmarkDelay')} tooltip={$t('settings.tip.autoBookmarkDelay')}>
    <input
      type="number"
      step="1"
      min="1"
      class={inputClasses}
      bind:value={$autoBookmarkTime$}
      on:blur={() => {
        if ($autoBookmarkTime$ < 1 || typeof $autoBookmarkTime$ !== 'number') $autoBookmarkTime$ = 3;
      }}
    />
  </SettingsItemGroup>
{/if}
<SettingsItemGroup
  title={$t('settings.item.manualOnlyBookmark')}
  tooltip={$t('settings.tip.manualOnlyBookmark')}
>
  <ButtonToggleGroup options={optionsForToggle} bind:selectedOptionId={$manualBookmark$} />
</SettingsItemGroup>

<SettingsSectionHeader title={$t('settings.section.footerDisplay')} hint={$t('settings.section.footerDisplayHint')} />
<SettingsItemGroup title={$t('settings.item.showCharacters')}>
  <ButtonToggleGroup options={optionsForToggle} bind:selectedOptionId={$showCharacterCounter$} />
</SettingsItemGroup>
<SettingsItemGroup title={$t('settings.item.showPercent')}>
  <ButtonToggleGroup options={optionsForToggle} bind:selectedOptionId={$showPercentage$} />
</SettingsItemGroup>
<SettingsItemGroup
  title={$t('settings.item.finishEstimate')}
  tooltip={$t('settings.tip.finishEstimate')}
>
  <ButtonToggleGroup options={optionsForToggle} bind:selectedOptionId={$showFinishEstimate$} />
</SettingsItemGroup>
<SettingsItemGroup title={$t('settings.item.footerChapterChars')}>
  <ButtonToggleGroup
    options={optionsForToggle}
    bind:selectedOptionId={$showFooterChapterCharacterCounter$}
  />
</SettingsItemGroup>
<SettingsItemGroup title={$t('settings.item.footerChapterPercent')}>
  <ButtonToggleGroup
    options={optionsForToggle}
    bind:selectedOptionId={$showFooterChapterPercentage$}
  />
</SettingsItemGroup>

{#if $lastBookHasImages$ || $statisticsEnabled$}
  <SettingsSectionHeader
    title={$t('settings.section.imagesReadingPoint')}
    hint={$t('settings.section.imagesReadingPointHint')}
  />
{/if}
{#if $lastBookHasImages$}
  <SettingsItemGroup
    title={$t('settings.item.blurImages')}
    tooltip={$t('settings.tip.blurImages')}
  >
    <ButtonToggleGroup options={optionsForBlurMode} bind:selectedOptionId={blurChoice} />
  </SettingsItemGroup>
{/if}
{#if $statisticsEnabled$}
  <SettingsItemGroup
    title={$t('settings.item.customReadingPointPause')}
    tooltip={$t('settings.tip.customReadingPointPause')}
  >
    <ButtonToggleGroup
      options={optionsForToggle}
      bind:selectedOptionId={$pauseTrackerOnCustomPointChange$}
    />
  </SettingsItemGroup>
{/if}

<SettingsSectionHeader title={$t('settings.section.miscReader')} hint={$t('settings.section.miscReaderHint')} />
{#if wakeLockSupported}
  <SettingsItemGroup
    title={$t('settings.item.keepAwake')}
    tooltip={$t('settings.tip.keepAwake')}
  >
    <ButtonToggleGroup options={optionsForToggle} bind:selectedOptionId={$enableReaderWakeLock$} />
  </SettingsItemGroup>
{/if}
<SettingsItemGroup
  title={$t('settings.item.confirmClose')}
  tooltip={$t('settings.tip.confirmClose')}
>
  <ButtonToggleGroup options={optionsForToggle} bind:selectedOptionId={$confirmClose$} />
</SettingsItemGroup>
<SettingsItemGroup
  title={$t('settings.item.preferReaderStyle')}
  tooltip={$t('settings.tip.preferReaderStyle')}
>
  <ButtonToggleGroup options={optionsForToggle} bind:selectedOptionId={$prioritizeReaderStyles$} />
</SettingsItemGroup>

