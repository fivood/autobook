<script lang="ts">
  import {
    faBook,
    faCalendarDays,
    faChartPie,
    faClock,
    faGaugeHigh,
    faHighlighter,
    faUserPen
  } from '@fortawesome/free-solid-svg-icons';
  import SubNavSidebar from '$lib/components/page-header/sub-nav-sidebar.svelte';
  import StatisticsContent from '$lib/components/statistics/statistics-content.svelte';
  import StatisticsHeader from '$lib/components/statistics/statistics-header.svelte';
  import StatisticsSettings from '$lib/components/statistics/statistics-settings.svelte';
  import {
    StatisticsRangeTemplate,
    StatisticsTab,
    type StatisticsDateChange,
    preFilteredTitlesForStatistics$,
    statisticsActionInProgress$
  } from '$lib/components/statistics/statistics-types';
  import { pxScreen } from '$lib/css-classes';
  import {
    database,
    lastStartDayOfWeek$,
    lastStatisticsEndDate$,
    lastStatisticsRangeTemplate$,
    lastStatisticsStartDate$,
    lastStatisticsTab$,
    startDayHoursForTracker$
  } from '$lib/data/store';
  import {
    advanceDateDays,
    getDateKey,
    getDateString,
    getStartHoursDate
  } from '$lib/functions/statistic-util';
  import { clickOutside } from '$lib/functions/use-click-outside';
  import { map, share } from 'rxjs';
  import { onDestroy, tick } from 'svelte';
  import { quintInOut } from 'svelte/easing';
  import { fly } from 'svelte/transition';

  const currentBookId$ = database.lastItem$.pipe(
    map((item) => item?.dataId),
    share()
  );

  let showStatisticsSettings = false;

  // `key` is the stored value (the enum carries the Chinese literals that end
  // up in localStorage); only `labelKey` goes through $t.
  const tabs = [
    { key: StatisticsTab.MAIN, labelKey: 'stats.tab.main', icon: faGaugeHigh },
    { key: StatisticsTab.SUMMARY, labelKey: 'stats.tab.summary', icon: faCalendarDays },
    { key: StatisticsTab.BOOKS, labelKey: 'stats.tab.books', icon: faBook },
    { key: StatisticsTab.AUTHORS, labelKey: 'stats.tab.authors', icon: faUserPen },
    { key: StatisticsTab.SESSIONS, labelKey: 'stats.tab.sessions', icon: faClock },
    { key: StatisticsTab.YEAR, labelKey: 'stats.tab.year', icon: faChartPie },
    { key: StatisticsTab.HIGHLIGHTS, labelKey: 'stats.tab.highlights', icon: faHighlighter }
  ];

  $: if ($lastStatisticsRangeTemplate$ || $lastStartDayOfWeek$ > -1) {
    tick().then(() => setSelectedStatisticsDays());
  }

  onDestroy(() => ($preFilteredTitlesForStatistics$ = new Set()));

  function handleSelectedStatisticsDateChange({
    detail: { dateString, isStartDate }
  }: CustomEvent<StatisticsDateChange>) {
    const referenceDate = getStartHoursDate($startDayHoursForTracker$);
    const todayKey = getDateKey($startDayHoursForTracker$, referenceDate);

    $lastStatisticsRangeTemplate$ = StatisticsRangeTemplate.CUSTOM;

    if (isStartDate) {
      $lastStatisticsStartDate$ = dateString || todayKey;
    } else {
      $lastStatisticsEndDate$ = dateString || todayKey;
    }

    if ($lastStatisticsStartDate$ > $lastStatisticsEndDate$) {
      const originalStartDate = $lastStatisticsStartDate$;
      const originalEndDate = $lastStatisticsEndDate$;

      $lastStatisticsStartDate$ = originalEndDate;
      $lastStatisticsEndDate$ = originalStartDate;
    }

    setSelectedStatisticsDays(referenceDate);
  }

  function setSelectedStatisticsDays(referenceDate = getStartHoursDate($startDayHoursForTracker$)) {
    switch ($lastStatisticsRangeTemplate$) {
      case StatisticsRangeTemplate.TODAY: {
        const dateKey = getDateString(referenceDate);

        $lastStatisticsStartDate$ = dateKey;
        $lastStatisticsEndDate$ = dateKey;
        break;
      }
      case StatisticsRangeTemplate.WEEK: {
        const dayIndex = referenceDate.getDay();

        let dayDiff = 0;

        if ($lastStartDayOfWeek$ !== dayIndex) {
          if (!$lastStartDayOfWeek$) {
            dayDiff = -dayIndex;
          } else if (!dayIndex) {
            dayDiff = $lastStartDayOfWeek$ - 7;
          } else {
            dayDiff =
              $lastStartDayOfWeek$ > dayIndex
                ? $lastStartDayOfWeek$ - dayIndex - 7
                : $lastStartDayOfWeek$ - dayIndex;
          }
        }

        ({ dateString: $lastStatisticsStartDate$ } = advanceDateDays(referenceDate, dayDiff));
        ({ dateString: $lastStatisticsEndDate$ } = advanceDateDays(referenceDate, 6));
        break;
      }
      case StatisticsRangeTemplate.MONTH: {
        referenceDate.setDate(1);

        $lastStatisticsStartDate$ = getDateString(referenceDate);

        referenceDate.setMonth(referenceDate.getMonth() + 1);

        ({ dateString: $lastStatisticsEndDate$ } = advanceDateDays(referenceDate, -1));
        break;
      }
      case StatisticsRangeTemplate.YEAR: {
        referenceDate.setMonth(0);
        referenceDate.setDate(1);

        $lastStatisticsStartDate$ = getDateString(referenceDate);

        referenceDate.setFullYear(referenceDate.getFullYear() + 1);

        ({ dateString: $lastStatisticsEndDate$ } = advanceDateDays(referenceDate, -1));
        break;
      }
      case StatisticsRangeTemplate.ALL: {
        // 「全部」= 从 2000-01-01 到今天。选一个显著早于任何真实数据的起点，
        // 让过滤器实际上不筛掉任何东西。用户 IDB 里有更早的数据可以走
        // 自定义范围。
        $lastStatisticsStartDate$ = '2000-01-01';
        $lastStatisticsEndDate$ = getDateString(referenceDate);
        break;
      }
      default:
        break;
    }
  }
</script>

<StatisticsHeader currentBookId={$currentBookId$} bind:showStatisticsSettings />

<!-- min-h, not h: with a fixed height the tabs overflow this box, and the
     overflow's last margin is not scrollable, so the final card sat cut off
     against the window's bottom edge. -->
<div class="flex min-h-full pt-10">
  <SubNavSidebar items={tabs} bind:active={$lastStatisticsTab$} />
  <div class="{pxScreen} flex min-w-0 flex-1 flex-col pt-6 pb-8 xl:pt-4">
    <StatisticsContent />
  </div>
</div>

{#if showStatisticsSettings}
  <div
    class="writing-horizontal-tb fixed top-0 left-0 z-[60] flex h-full w-full max-w-xl flex-col justify-between border-r border-current/10"
    style="color:var(--font-color);background:var(--background-color);"
    in:fly|local={{ x: -100, duration: 100, easing: quintInOut }}
    use:clickOutside={() => {
      if (!$statisticsActionInProgress$) {
        showStatisticsSettings = false;
      }
    }}
  >
    <StatisticsSettings
      on:statisticsDateChange={handleSelectedStatisticsDateChange}
      on:close={() => (showStatisticsSettings = false)}
    />
  </div>
{/if}
