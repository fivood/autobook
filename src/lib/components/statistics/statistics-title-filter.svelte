<script lang="ts">
  import {
    faCalendar,
    faCalendarXmark,
    faChevronLeft,
    faChevronRight,
    faCircleCheck,
    faEye,
    faEyeSlash,
    faList,
    faListCheck,
    faTrash,
    faXmark
  } from '@fortawesome/free-solid-svg-icons';
  import {
    preFilteredTitlesForStatistics$,
    type StatisticsTitleFilterItem
  } from '$lib/components/statistics/statistics-types';
  import { dialogManager } from '$lib/data/dialog-manager';
  import {
    lastStatisticsFilterDateRangeOnly$,
    lastStatisticsFilterShowSelectedTitlesOnly$,
    skipKeyDownListener$
  } from '$lib/data/store';
  import { reduceToEmptyString } from '$lib/functions/rxjs/reduce-to-empty-string';
  import { convertRemToPixels, getFullHeight, limitToRange } from '$lib/functions/utils';
  import { debounceTime, fromEvent, tap } from 'rxjs';
  import { createEventDispatcher, onMount, tick } from 'svelte';
  import Fa from 'svelte-fa';
  import { t } from '$lib/i18n';

  export let statisticsTitleFilters: Map<string, boolean>;
  export let titlesInStatisticsDateRange: Set<string>;

  const dispatch = createEventDispatcher<{
    applyFilter: StatisticsTitleFilterItem[];
    clearPrefilter: void;
    close: void;
  }>();

  const resizeHandler$ = fromEvent(window, 'resize').pipe(
    debounceTime(250),
    tap(() => updateStatisticsTitleFilterRowsPerPage),
    reduceToEmptyString()
  );

  const statisticsTitleFilterBaseRowRem = 4;
  const statisticsTitleFilterBaseRowGap = 2;

  let statisticsTitleFilterTableContainerElm: HTMLElement;
  let statisticsTitleFilterButtonContainer: HTMLElement;
  let titleFilter = '';
  let titleFilterTimer: number | undefined;
  let titlesToFilter: StatisticsTitleFilterItem[] = [];
  let filteredTitles: StatisticsTitleFilterItem[] = [];
  let currentTitlesToFilterRows: StatisticsTitleFilterItem[] = [];
  let statisticsTitleFilterMaxPages = 0;
  let currentStatisticsTitleFilterPage = 1;
  let statisticsTitleFilterRowsPerPage = 0;

  $: statisticsTitleFilterPageLabel = `PAGE ${currentStatisticsTitleFilterPage} / ${statisticsTitleFilterMaxPages}`;

  $: setTitlesToFilter(statisticsTitleFilters);

  $: applyTitleFilters(
    $lastStatisticsFilterDateRangeOnly$,
    $lastStatisticsFilterShowSelectedTitlesOnly$
  );

  $: updateStatisticsTitleFilterTableData(currentStatisticsTitleFilterPage);

  onMount(() => {
    $skipKeyDownListener$ = true;
    dialogManager.dialogs$.next([{ component: '<div/>' }]);

    updateStatisticsTitleFilterRowsPerPage();

    return () => {
      dialogManager.dialogs$.next([]);
      $skipKeyDownListener$ = false;
    };
  });

  function handleTitleFilterChange() {
    clearTimeout(titleFilterTimer);
    titleFilterTimer = window.setTimeout(() => {
      applyTitleFilters();
    }, 500);
  }

  function handleSelectAll(valueToSet: boolean) {
    for (let index = 0, { length } = titlesToFilter; index < length; index += 1) {
      titlesToFilter[index].isSelected = valueToSet;
    }

    if ($lastStatisticsFilterShowSelectedTitlesOnly$) {
      applyTitleFilters();
    } else {
      updateStatisticsTitleFilterTableData(currentStatisticsTitleFilterPage);
    }
  }

  function setTitlesToFilter(_: any) {
    const entries = [...statisticsTitleFilters.entries()];

    titlesToFilter = entries.map(([title, isSelected]) => ({ title, isSelected }));

    applyTitleFilters();
  }

  function applyTitleFilters(..._: any) {
    tick().then(() => {
      filteredTitles = titlesToFilter.filter(
        (filterItem) =>
          (!titleFilter || filterItem.title.includes(titleFilter)) &&
          (!$lastStatisticsFilterDateRangeOnly$ ||
            titlesInStatisticsDateRange.has(filterItem.title)) &&
          (!$lastStatisticsFilterShowSelectedTitlesOnly$ || filterItem.isSelected)
      );

      updateStatisticsTitleFilterRowsPerPage(currentStatisticsTitleFilterPage);
    });
  }

  function updateStatisticsTitleFilterRowsPerPage(newPage?: number) {
    tick().then(() => {
      statisticsTitleFilterRowsPerPage = Math.max(
        1,
        Math.ceil(
          (getFullHeight(window, statisticsTitleFilterTableContainerElm) -
            getFullHeight(window, statisticsTitleFilterButtonContainer, true)) /
            convertRemToPixels(
              window,
              statisticsTitleFilterBaseRowRem + statisticsTitleFilterBaseRowGap + 0.4
            )
        )
      );

      updateStatisticsTitleFilterPageData(newPage);
    });
  }

  function updateStatisticsTitleFilterPageData(newPage?: number) {
    statisticsTitleFilterMaxPages = Math.ceil(
      filteredTitles.length / statisticsTitleFilterRowsPerPage
    );

    currentStatisticsTitleFilterPage = newPage
      ? limitToRange(1, statisticsTitleFilterMaxPages, newPage)
      : limitToRange(1, statisticsTitleFilterMaxPages, currentStatisticsTitleFilterPage);

    updateStatisticsTitleFilterTableData(currentStatisticsTitleFilterPage);
  }

  function updateStatisticsTitleFilterTableData(pageNumber: number) {
    if (!pageNumber) {
      return;
    }

    const currenPageStart = (pageNumber - 1) * statisticsTitleFilterRowsPerPage;

    currentTitlesToFilterRows = filteredTitles.slice(
      currenPageStart,
      currenPageStart + statisticsTitleFilterRowsPerPage
    );
  }
</script>

{$resizeHandler$ ?? ''}
<div class="flex items-center p-4">
  <button
    title={$t('stats.filter.close')}
    class="menu-icon-button"
    on:click={() => dispatch('close')}
  >
    <Fa icon={faXmark} />
  </button>
</div>
<div class="flex flex-col flex-1 px-4">
  <input
    type="search"
    placeholder={$t('stats.filter.placeholder')}
    class="settings-input w-full placeholder:text-current/70"
    bind:value={titleFilter}
    on:input={handleTitleFilterChange}
  />
  <div class="flex justify-between mt-6 text-lg">
    <button
      title={$t('stats.filter.apply')}
      class="menu-icon-button"
      on:click={() => {
        dispatch('applyFilter', titlesToFilter);
        dispatch('close');
      }}
    >
      <Fa icon={faCircleCheck} />
    </button>
    <button title={$t('stats.filter.selectAll')} class="menu-icon-button" on:click={() => handleSelectAll(true)}>
      <Fa icon={faListCheck} />
    </button>
    <button title={$t('stats.filter.selectNone')} class="menu-icon-button" on:click={() => handleSelectAll(false)}>
      <Fa icon={faList} />
    </button>
    <button
      title={$lastStatisticsFilterDateRangeOnly$
        ? $t('stats.filter.allTime')
        : $t('stats.filter.rangeOnly')}
      class="menu-icon-button"
      on:click={() => ($lastStatisticsFilterDateRangeOnly$ = !$lastStatisticsFilterDateRangeOnly$)}
    >
      <Fa icon={$lastStatisticsFilterDateRangeOnly$ ? faCalendarXmark : faCalendar} />
    </button>
    <button
      title={$lastStatisticsFilterShowSelectedTitlesOnly$
        ? $t('stats.filter.showAll')
        : $t('stats.filter.selectedOnly')}
      class="menu-icon-button"
      on:click={() =>
        ($lastStatisticsFilterShowSelectedTitlesOnly$ =
          !$lastStatisticsFilterShowSelectedTitlesOnly$)}
    >
      <Fa icon={$lastStatisticsFilterShowSelectedTitlesOnly$ ? faEyeSlash : faEye} />
    </button>
    {#if $preFilteredTitlesForStatistics$.size}
      <button
        title={$t('stats.filter.clearPrefilter')}
        class="menu-icon-button"
        on:click={() => dispatch('clearPrefilter')}
      >
        <Fa icon={faTrash} />
      </button>
    {/if}
  </div>
  <div class="grow mt-8 pl-1 overflow-auto" bind:this={statisticsTitleFilterTableContainerElm}>
    {#if filteredTitles.length}
      <div
        class="grid grid-cols-[max-content,auto] gap-x-8 items-center"
        style:grid-auto-rows={`${statisticsTitleFilterBaseRowRem}rem`}
        style:row-gap={`${statisticsTitleFilterBaseRowGap}rem`}
      >
        {#each currentTitlesToFilterRows as currentTitlesToFilterRow (currentTitlesToFilterRow.title)}
          <!-- The theme accent is the menu's own colour on some themes. -->
          <input
            type="checkbox"
            style="accent-color:var(--menu-foreground);"
            bind:checked={currentTitlesToFilterRow.isSelected}
            on:change={() => {
              if ($lastStatisticsFilterShowSelectedTitlesOnly$) {
                applyTitleFilters();
              }
            }}
          />
          <div
            class="line-clamp-3"
            class:opacity-50={!titlesInStatisticsDateRange.has(currentTitlesToFilterRow.title)}
            title={currentTitlesToFilterRow.title}
          >
            {currentTitlesToFilterRow.title}
          </div>
        {/each}
      </div>
    {:else}
      <div class="mt-6 text-center text-menu-muted">{$t('stats.filter.empty')}</div>
    {/if}
  </div>
  <div
    class="my-6 flex items-center justify-between"
    class:invisible={statisticsTitleFilterMaxPages < 2}
    bind:this={statisticsTitleFilterButtonContainer}
  >
    <button
      class="menu-icon-button"
      disabled={currentStatisticsTitleFilterPage === 1}
      class:opacity-25={currentStatisticsTitleFilterPage === 1}
      class:cursor-not-allowed={currentStatisticsTitleFilterPage === 1}
      on:click={() => (currentStatisticsTitleFilterPage -= 1)}
    >
      <Fa icon={faChevronLeft} />
    </button>
    <div class="mx-6">{statisticsTitleFilterPageLabel}</div>
    <button
      class="menu-icon-button"
      disabled={currentStatisticsTitleFilterPage === statisticsTitleFilterMaxPages}
      class:opacity-25={currentStatisticsTitleFilterPage === statisticsTitleFilterMaxPages}
      class:cursor-not-allowed={currentStatisticsTitleFilterPage === statisticsTitleFilterMaxPages}
      on:click={() => (currentStatisticsTitleFilterPage += 1)}
    >
      <Fa icon={faChevronRight} />
    </button>
  </div>
</div>
