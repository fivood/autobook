<script lang="ts">
  import { bookLabelNow } from '$lib/data/book-identity';
  import { bookmarkProgress } from '$lib/functions/bookmark-progress';
  import { onKeyUpStatisticsTab } from '../../../routes/b/on-keydown-reader';
  import { faSpinner } from '@fortawesome/free-solid-svg-icons';
  import ConfirmDialog from '$lib/components/confirm-dialog.svelte';
  import MessageDialog from '$lib/components/message-dialog.svelte';
  import StatisticsAuthors from '$lib/components/statistics/statistics-authors/statistics-authors.svelte';
  import StatisticsBooks from '$lib/components/statistics/statistics-books/statistics-books.svelte';
  import StatisticsMain from '$lib/components/statistics/statistics-main/statistics-main.svelte';
  import StatisticsPeriodChip from '$lib/components/statistics/statistics-period-chip/statistics-period-chip.svelte';
  import StatisticsSessions from '$lib/components/statistics/statistics-sessions/statistics-sessions.svelte';
  import StatisticsSummary from '$lib/components/statistics/statistics-summary/statistics-summary-new.svelte';
  import StatisticsManualEntryDialog from '$lib/components/statistics/statistics-manual-entry-dialog.svelte';
  import StatisticsHighlights from '$lib/components/statistics/statistics-highlights/statistics-highlights.svelte';
  import StatisticsYear from '$lib/components/statistics/statistics-year/statistics-year.svelte';
  import StatisticsShareDialog from '$lib/components/statistics/statistics-year/share-dialog.svelte';
  import { computeYearSummary } from '$lib/components/statistics/statistics-year/year-summary';
  import type {
    StatisticsDeleteRequest,
    StatisticsEditRequest
  } from '$lib/components/statistics/statistics-summary/statistics-summary';
  import StatisticsTitleFilter from '$lib/components/statistics/statistics-title-filter.svelte';
  import {
    type BookStatistic,
    type ManualStatisticEntry,
    StatisticsTab,
    statisticsRangeTemplates,
    statisticsTitleFilterEnabled$,
    statisticsTitleFilterIsOpen$,
    type StatisticsTitleFilterItem,
    preFilteredTitlesForStatistics$,
    statisticsDataAggregrationModes,
    exportStatisticsData$,
    exportYearReport$,
    openManualStatisticsEntry$,
    statisticsActionInProgress$,
    deleteStatisticsData$,
    setStatisticsDatesToAllTime$,
    StatisticsRangeTemplate
  } from '$lib/components/statistics/statistics-types';
  import type { BooksDbStatistic } from '$lib/data/database/books-db/versions/books-db';
  import { dialogManager } from '$lib/data/dialog-manager';
  import { logger } from '$lib/data/logger';
  import { getDateRangeLabel } from '$lib/data/reading-goal';
  import { getStorageHandler } from '$lib/data/storage/storage-handler-factory';
  import { StorageDataType, StorageKey } from '$lib/data/storage/storage-types';
  import {
    confirmStatisticsDeletion$,
    database,
    lastPrimaryReadingDataAggregationMode$,
    lastStatisticsEndDate$,
    lastStatisticsRangeTemplate$,
    lastStatisticsStartDate$,
    lastStatisticsTab$,
    skipKeyDownListener$,
    startDayHoursForTracker$,
    statisticsTabKeybindMap$
  } from '$lib/data/store';
  import { reduceToEmptyString } from '$lib/functions/rxjs/reduce-to-empty-string';
  import { secondsToMinutes } from '$lib/functions/statistic-util';
  import { clickOutside } from '$lib/functions/use-click-outside';
  import { tImmediate } from '$lib/i18n';
  import pLimit from 'p-limit';
  import { tap } from 'rxjs';
  import { onDestroy, onMount, tick } from 'svelte';
  import Fa from 'svelte-fa';
  import { quintInOut } from 'svelte/easing';
  import { fly } from 'svelte/transition';

  const exportStatisticsDataHandler$ = exportStatisticsData$.pipe(
    tap(async (exportAllData) => {
      try {
        const statisticsDataToExport = new Map<string, BooksDbStatistic[]>();

        for (let index = 0; index < statisticsData.length; index += 1) {
          const {
            title,
            dateKey,
            charactersRead,
            readingTime,
            minReadingSpeed,
            altMinReadingSpeed,
            lastReadingSpeed,
            maxReadingSpeed,
            lastStatisticModified,
            completedBook,
            completedData
          } = statisticsData[index];

          if (
            exportAllData ||
            (statisticsTitleFilters.get(title) &&
              dateKey >= $lastStatisticsStartDate$ &&
              dateKey <= $lastStatisticsEndDate$)
          ) {
            const entries = statisticsDataToExport.get(title) || [];

            entries.push({
              title,
              dateKey,
              charactersRead,
              readingTime,
              minReadingSpeed,
              altMinReadingSpeed,
              lastReadingSpeed,
              maxReadingSpeed,
              lastStatisticModified,
              completedBook,
              completedData
            });

            statisticsDataToExport.set(title, entries);
          }
        }

        const entriesToExport = [...statisticsDataToExport.entries()];
        const backupHandler = getStorageHandler(window, StorageKey.BACKUP);
        const exportLimiter = pLimit(1);
        const exportTasks: Promise<void>[] = [];

        backupHandler.clearData();

        entriesToExport.forEach(([titleToExport, dataToExport]) =>
          exportTasks.push(
            exportLimiter(async () => {
              try {
                const lastStatisticsModified = await database.getLastModifiedForType(
                  titleToExport,
                  StorageDataType.STATISTICS
                );

                if (dataToExport.length) {
                  backupHandler.startContext({ id: 0, title: titleToExport, imagePath: '' });

                  await backupHandler.saveStatistics(dataToExport, lastStatisticsModified);
                }
              } catch (error) {
                exportLimiter.clearQueue();

                throw error;
              }
            })
          )
        );

        if (entriesToExport.length) {
          exportTasks.push(
            exportLimiter(async () => backupHandler.createExportZip(document, false))
          );
        }

        await Promise.all(exportTasks).finally(() => backupHandler.clearData());
      } catch ({ message }: any) {
        logger.error(`Failed to Export Data: ${message}`);
      } finally {
        $statisticsActionInProgress$ = false;
      }
    }),
    reduceToEmptyString()
  );

  const deleteStatisticsDataHandler$ = deleteStatisticsData$.pipe(
    tap(async (deleteAllData) => {
      const dataList = deleteAllData ? statisticsData : statisticsForSelection;
      const request: StatisticsDeleteRequest = {
        startDate: deleteAllData ? '' : $lastStatisticsStartDate$,
        endDate: deleteAllData ? '' : $lastStatisticsEndDate$,
        titlesToCheck: new Set<string>(),
        takeAsIs: true
      };

      for (let index = 0, { length } = dataList; index < length; index += 1) {
        request.titlesToCheck.add(dataList[index].title);
      }

      handleDeleteRequest(
        new CustomEvent<StatisticsDeleteRequest>('delete', { detail: request })
      ).finally(() => {
        tick().then(() => dialogManager.dialogs$.next([{ component: '<div/>' }]));
      });
    }),
    reduceToEmptyString()
  );

  const setStatisticsDatesToAllTimeHandler$ = setStatisticsDatesToAllTime$.pipe(
    tap(() => {
      if (!statisticsTitleFilters.size) {
        return;
      }

      let startDate = '';

      for (let index = 0, { length } = statisticsData; index < length; index += 1) {
        const statistic = statisticsData[index];

        if (statisticsTitleFilters.get(statistic.title)) {
          startDate = statistic.dateKey;
          break;
        }
      }

      if (!startDate) {
        return;
      }

      for (let index = statisticsData.length - 1; index >= 0; index -= 1) {
        const statistic = statisticsData[index];

        if (statisticsTitleFilters.get(statistic.title)) {
          $lastStatisticsStartDate$ = startDate;
          $lastStatisticsEndDate$ = statistic.dateKey;
          $lastStatisticsRangeTemplate$ = StatisticsRangeTemplate.CUSTOM;
          break;
        }
      }
    }),
    reduceToEmptyString()
  );

  const exportYearReportHandler$ = exportYearReport$.pipe(
    tap(async () => {
      $statisticsActionInProgress$ = true;
      try {
        const { aggregateHighlightStats } = await import('$lib/functions/highlight-stats');
        const { computeYearSummary } = await import(
          '$lib/components/statistics/statistics-year/year-summary'
        );
        const { buildYearReportMarkdown } = await import('$lib/functions/year-report');
        const { computeAuthorsList } = await import('$lib/components/statistics/books-summary');
        const { resolvePeriod } = await import('$lib/components/statistics/statistics-period');

        const [highlights, sessions] = await Promise.all([
          database.getAllHighlights(),
          database.getAllSessions()
        ]);

        // The books/authors tabs load this lazily; an export can happen
        // without ever visiting them, so make sure it's there first.
        await ensureBookMetaLoaded();
        const authorPeriod = resolvePeriod(
          $lastStatisticsStartDate$,
          $lastStatisticsEndDate$,
          $startDayHoursForTracker$
        );

        const scopedStatistics = statisticsData.filter(
          (s) =>
            s.dateKey >= $lastStatisticsStartDate$ &&
            s.dateKey <= $lastStatisticsEndDate$ &&
            (!statisticsTitleFilters.size || statisticsTitleFilters.get(s.title))
        );

        const highlightSummary = aggregateHighlightStats(highlights, {
          startDate: $lastStatisticsStartDate$,
          endDate: $lastStatisticsEndDate$,
          startDayHoursForTracker: $startDayHoursForTracker$,
          titleFilter: statisticsTitleFilters
        });

        // Pick the year that contains the range start. Multi-year ranges get
        // the start year's picture; users who want the other year just export
        // twice with a shifted range.
        const yearRaw = Number(($lastStatisticsStartDate$ || '').slice(0, 4));
        const year = Number.isFinite(yearRaw) && yearRaw > 0 ? yearRaw : new Date().getFullYear();
        const yearSummary = computeYearSummary({
          year,
          startDayHours: $startDayHoursForTracker$,
          statistics: statisticsData,
          sessions
        });

        const md = buildYearReportMarkdown({
          label: statisticsDateRangeLabel,
          startDate: $lastStatisticsStartDate$,
          endDate: $lastStatisticsEndDate$,
          statistics: scopedStatistics,
          highlights: highlightSummary,
          authors: authorPeriod
            ? computeAuthorsList({
                period: authorPeriod,
                statistics: statisticsData,
                manualBooks,
                bookMetadata,
                dataMetas,
                titleFilter: statisticsTitleFilters
              })
            : [],
          year: yearSummary
        });

        const safeLabel = statisticsDateRangeLabel.replace(/[^\w一-鿿-]+/g, '-');
        const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `autobook-report-${safeLabel || 'range'}.md`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch (error: any) {
        dialogManager.dialogs$.next([
          {
            component: MessageDialog,
            props: {
              title: tImmediate('common.error'),
              message: tImmediate('stats.exportFailed', { detail: String(error?.message ?? error) })
            }
          }
        ]);
      } finally {
        $statisticsActionInProgress$ = false;
      }
    }),
    reduceToEmptyString()
  );

  const manualEntryHandler$ = openManualStatisticsEntry$.pipe(
    tap(async () => {
      const existingKeys: string[] = [];
      for (let index = 0, { length } = statisticsData; index < length; index += 1) {
        const s = statisticsData[index];
        existingKeys.push(`${s.title}__${s.dateKey}`);
      }

      // Extracted so both "添加" (final close) and "保存并继续" can share
      // the same upsert + local table refresh + title-filter update.
      const applyEntry = async (entry: ManualStatisticEntry) => {
        const { statistic } = await database.upsertManualStatistic(entry);
        const nextRow: BookStatistic = {
          ...statistic,
          id: `${statistic.title}_${statistic.dateKey}`,
          averageReadingTime: statistic.readingTime,
          averageWeightedReadingTime: statistic.readingTime,
          averageCharactersRead: statistic.charactersRead,
          averageWeightedCharactersRead: statistic.charactersRead,
          averageReadingSpeed: statistic.lastReadingSpeed,
          averageWeightedReadingSpeed: statistic.lastReadingSpeed
        };
        const existingIndex = statisticsData.findIndex(
          (s) => s.title === statistic.title && s.dateKey === statistic.dateKey
        );
        if (existingIndex >= 0) {
          statisticsData[existingIndex] = nextRow;
        } else {
          statisticsData = [...statisticsData, nextRow].sort((a, b) =>
            a.dateKey > b.dateKey ? 1 : -1
          );
        }
        if (!statisticsTitleFilters.has(statistic.title)) {
          statisticsTitleFilters.set(statistic.title, true);
          statisticsTitleFilters = statisticsTitleFilters;
        }
        // Also refresh existingKeys so the conflict banner stays
        // accurate across successive "保存并继续" clicks.
        const dupKey = `${statistic.title}__${statistic.dateKey}`;
        if (!existingKeys.includes(dupKey)) existingKeys.push(dupKey);
        updateStatisticsData();
      };

      const result = await new Promise<ManualStatisticEntry | undefined>((resolver) => {
        dialogManager.dialogs$.next([
          {
            component: StatisticsManualEntryDialog,
            props: {
              existingTitles: existingKeys,
              startDayHoursForTracker: $startDayHoursForTracker$,
              resolver,
              onSaveAndContinue: applyEntry
            },
            disableCloseOnClick: true,
            zIndex: '70'
          }
        ]);
      });

      if (!result) return;

      $statisticsActionInProgress$ = true;

      try {
        await applyEntry(result);
      } catch (error: any) {
        dialogManager.dialogs$.next([
          {
            component: MessageDialog,
            props: {
              title: tImmediate('common.error'),
              message: tImmediate('stats.addFailed', { detail: String(error?.message ?? error) })
            }
          }
        ]);
      } finally {
        $statisticsActionInProgress$ = false;
      }
    }),
    reduceToEmptyString()
  );

  let isLoading = true;
  let statisticsTitleFilters = new Map<string, boolean>();
  let titlesInStatisticsDateRange = new Set<string>();
  let statisticsData: BookStatistic[] = [];
  let statisticsForSelection: BookStatistic[] = [];
  // Sessions load lazily the first time a session-aware tab (main tab
  // from 1.19.0, year tab pre-existing) is opened. Kept as a snapshot;
  // gets stale if the user reads mid-session but that's fine — the
  // panel is re-entered on every open so a fresh load happens then.
  let sessions: import('$lib/data/database/books-db/versions/books-db').BooksDbSession[] = [];
  let sessionsLoaded = false;
  let sessionsLoading = false;

  async function ensureSessionsLoaded() {
    if (sessionsLoaded || sessionsLoading) return;
    sessionsLoading = true;
    try {
      sessions = await database.getAllSessions();
      sessionsLoaded = true;
    } finally {
      sessionsLoading = false;
    }
  }

  $: if (
    ($lastStatisticsTab$ === StatisticsTab.MAIN ||
      $lastStatisticsTab$ === StatisticsTab.SESSIONS ||
      $lastStatisticsTab$ === StatisticsTab.YEAR) &&
    !sessionsLoaded
  ) {
    ensureSessionsLoaded();
  }

  // The year view picks its own year and ignores the period + title filter,
  // like the exported year report does: "2026" is the whole of 2026 or it is
  // not a year summary.
  let selectedYear = new Date().getFullYear();

  $: availableYears = [
    ...new Set(statisticsData.map((statistic) => Number(statistic.dateKey.slice(0, 4))))
  ]
    .filter((year) => year > 0)
    .sort((a, b) => b - a);

  $: if (availableYears.length && !availableYears.includes(selectedYear)) {
    selectedYear = availableYears[0];
  }

  $: yearSummary =
    $lastStatisticsTab$ === StatisticsTab.YEAR
      ? computeYearSummary({
          year: selectedYear,
          startDayHours: $startDayHoursForTracker$,
          statistics: statisticsData,
          sessions,
          languageByTitle
        })
      : null;

  // manualBooks + data metadata for the BOOKS / AUTHORS explorer tabs
  // (Phase C, 1.20.4). Same lazy pattern as sessions — cheap in-memory
  // snapshot, refreshed on next panel entry.
  let manualBooks: import('$lib/data/database/books-db/versions/books-db').BooksDbManualBook[] = [];
  let dataMetas: import('$lib/components/statistics/books-summary').BookMeta[] = [];
  let bookMetadata: import('$lib/data/database/books-db/versions/books-db').BooksDbBookMetadata[] =
    [];
  let bookMetaLoaded = false;
  let bookMetaLoading = false;

  async function ensureBookMetaLoaded() {
    if (bookMetaLoaded || bookMetaLoading) return;
    bookMetaLoading = true;
    try {
      const db = await database.db;
      const [mBooks, imported, data, bookmarks] = await Promise.all([
        database.getAllManualBooks(),
        database.getAllBookMetadata(),
        db.getAll('data'),
        db.getAll('bookmark')
      ]);
      const bookmarkById = new Map(bookmarks.map((bookmark) => [bookmark.dataId, bookmark]));
      manualBooks = mBooks;
      bookMetadata = imported;
      dataMetas = data.map((d) => {
        const bookmark = bookmarkById.get(d.id);
        return {
          title: d.title,
          characters: d.characters || 0,
          language: d.language,
          progress: bookmark && bookmarkProgress(bookmark, d.characters || 0),
          bookmarkedAt: bookmark?.lastBookmarkModified
        };
      });
      bookMetaLoaded = true;
    } finally {
      bookMetaLoading = false;
    }
  }

  $: if (
    ($lastStatisticsTab$ === StatisticsTab.BOOKS ||
      $lastStatisticsTab$ === StatisticsTab.AUTHORS ||
      $lastStatisticsTab$ === StatisticsTab.YEAR) &&
    !bookMetaLoaded
  ) {
    ensureBookMetaLoaded();
  }

  // Imported metadata wins over the book row: it comes from the file's own
  // `dc:language`, while the row's value can be the importer's guess.
  $: languageByTitle = new Map<string, string>([
    ...dataMetas.map((meta) => [meta.title, meta.language || ''] as [string, string]),
    ...bookMetadata.map((meta) => [meta.title, meta.language || ''] as [string, string])
  ]);

  function openShare() {
    dialogManager.dialogs$.next([
      {
        component: StatisticsShareDialog,
        props: { year: selectedYear, statistics: statisticsData, sessions, dataMetas, manualBooks }
      }
    ]);
  }

  let yearHighlights: import('$lib/functions/highlight-stats').HighlightStatsSummary | null = null;

  $: if ($lastStatisticsTab$ === StatisticsTab.YEAR) {
    loadYearHighlights(selectedYear);
  }

  async function loadYearHighlights(year: number) {
    try {
      const { aggregateHighlightStats } = await import('$lib/functions/highlight-stats');
      yearHighlights = aggregateHighlightStats(await database.getAllHighlights(), {
        startDate: `${year}-01-01`,
        endDate: `${year}-12-31`,
        startDayHoursForTracker: $startDayHoursForTracker$
      });
    } catch (error: any) {
      // The rest of the year view doesn't depend on highlights, so a failure
      // here degrades that one module instead of blanking the page.
      yearHighlights = null;
      logger.error(`failed to load highlights for ${year}: ${error.message}`);
    }
  }

  /**
   * The snapshot above is loaded once per panel entry, so a write made from
   * inside the panel (auto-tagging) has to invalidate it explicitly —
   * otherwise the applied tags don't show until the panel is reopened.
   */
  async function reloadBookMeta() {
    bookMetaLoaded = false;
    await ensureBookMetaLoaded();
  }

  $: statisticsDateRangeLabel = getDateRangeLabel(
    $lastStatisticsStartDate$,
    $lastStatisticsEndDate$
  );

  $: if (
    statisticsData &&
    $lastPrimaryReadingDataAggregationMode$ &&
    $lastStatisticsStartDate$ &&
    $lastStatisticsEndDate$
  ) {
    updateStatisticsData();
  }

  onMount(init);

  onDestroy(() => dialogManager.dialogs$.next([]));

  function onKeyUp(ev: KeyboardEvent) {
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

    const result = onKeyUpStatisticsTab(
      ev,
      statisticsTabKeybindMap$.getValue(),
      toggleStatisticsRangeTemplate,
      toggleStatisticsDataAggregationMode
    );

    if (!result) return;

    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }

    ev.preventDefault();
  }

  async function handleDeleteRequest({
    detail: { startDate, endDate, titlesToCheck, takeAsIs }
  }: CustomEvent<StatisticsDeleteRequest>) {
    let titlesToDelete = new Set<string>();

    $statisticsActionInProgress$ = true;

    if (takeAsIs) {
      titlesToDelete = titlesToCheck;
    } else {
      for (let index = 0, { length } = statisticsForSelection; index < length; index += 1) {
        const statistic = statisticsForSelection[index];

        if (
          statistic.dateKey >= startDate &&
          statistic.dateKey <= endDate &&
          (!titlesToCheck.size || titlesToCheck.has(statistic.title))
        ) {
          titlesToDelete.add(statistic.title);
        }
      }
    }

    if (!titlesToDelete.size) {
      $statisticsActionInProgress$ = false;
      return;
    }


    let wasCanceled = false;

    if ($confirmStatisticsDeletion$) {
      wasCanceled = await new Promise((resolver) => {
        dialogManager.dialogs$.next([
          {
            component: ConfirmDialog,
            props: {
              dialogHeader: tImmediate('stats.delete.header'),
              dialogMessage: [
                tImmediate(startDate ? 'stats.delete.confirmRange' : 'stats.delete.confirm', {
                  n: titlesToDelete.size,
                  range: startDate ? getDateRangeLabel(startDate, endDate) : ''
                }),
                tImmediate('stats.delete.syncHint'),
                `${tImmediate('stats.delete.titles', { n: titlesToDelete.size })}\n${[
                  ...titlesToDelete
                ]
                  .map(bookLabelNow)
                  .join('\n\n')}`
              ].join('\n\n'),
              contentStyles: 'white-space: pre-line;max-height: 20rem;overflow: auto;',
              resolver
            },
            disableCloseOnClick: true,
            zIndex: '70'
          }
        ]);
      });
    }

    if (wasCanceled) {
      $statisticsActionInProgress$ = false;
      return;
    }

    const error = await database
      .deleteStatisticEntries([...titlesToDelete], false, startDate, endDate)
      .catch(({ message }) => message);

    if (error) {
      await new Promise((resolver) => {
        dialogManager.dialogs$.next([
          {
            component: ConfirmDialog,
            props: {
              dialogHeader: tImmediate('stats.delete.header'),
              dialogMessage: tImmediate('stats.delete.failed', { detail: String(error) }),
              showCancel: false,
              resolver
            },
            disableCloseOnClick: true,
            zIndex: '70'
          }
        ]);
      });
      $statisticsActionInProgress$ = false;
    } else {
      const filterMap = new Map<string, boolean>();
      const notDeletedMap = new Map<string, boolean>();

      statisticsData = statisticsData.filter((statistic) => {
        if (titlesToDelete.has(statistic.title)) {
          const returnValue = startDate
            ? !(statistic.dateKey >= startDate && statistic.dateKey <= endDate)
            : false;

          if (returnValue || !filterMap.get(statistic.title)) {
            filterMap.set(statistic.title, returnValue);
          }

          return returnValue;
        }

        if (statistic.readingTime) {
          notDeletedMap.set(statistic.title, statisticsTitleFilters.get(statistic.title) || false);
        }

        return true;
      });

      // deleteStatisticEntries dropped the same sessions from IDB.
      sessions = sessions.filter(
        (session) =>
          !titlesToDelete.has(session.title) ||
          (!!startDate && (session.dateKey < startDate || session.dateKey > endDate))
      );

      const preFilteredTitlesForStatistics = [...$preFilteredTitlesForStatistics$];

      for (let index = 0, { length } = preFilteredTitlesForStatistics; index < length; index += 1) {
        const preFilteredTitleForStatistics = preFilteredTitlesForStatistics[index];

        if (
          filterMap.has(preFilteredTitleForStatistics) &&
          !filterMap.get(preFilteredTitleForStatistics)
        ) {
          statisticsTitleFilters.delete(preFilteredTitleForStatistics);
          $preFilteredTitlesForStatistics$.delete(preFilteredTitleForStatistics);
        }
      }

      if ($preFilteredTitlesForStatistics$.size) {
        statisticsTitleFilters = statisticsTitleFilters;
        $preFilteredTitlesForStatistics$ = $preFilteredTitlesForStatistics$;
      } else {
        const filteredEntries = [...filterMap.entries()];
        const titleFilters = [...notDeletedMap.entries()];
        const newStatisticsTitleFilterData = new Map<string, boolean>();

        for (let index = 0, { length } = filteredEntries; index < length; index += 1) {
          const [title, hasData] = filteredEntries[index];

          if (hasData) {
            newStatisticsTitleFilterData.set(title, true);
          }
        }

        for (let index = 0, { length } = titleFilters; index < length; index += 1) {
          const [title, isDisplayed] = titleFilters[index];

          newStatisticsTitleFilterData.set(title, isDisplayed);
        }

        statisticsTitleFilters = newStatisticsTitleFilterData;
      }

      updateStatisticsData();
      $statisticsActionInProgress$ = false;
    }
  }

  async function handleEditRequest({
    detail: { dateKey, title, newReadingTime, newCharactersRead, resetMinMaxValues }
  }: CustomEvent<StatisticsEditRequest>) {
    $statisticsActionInProgress$ = true;

    const statisticIndex = statisticsData.findIndex(
      (statistic) => statistic.dateKey === dateKey && statistic.title === title
    );
    const statistic = statisticsData[statisticIndex];
    const newStatistic: BookStatistic = {
      ...statistic,
      readingTime: newReadingTime,
      averageReadingTime: newReadingTime,
      averageWeightedReadingTime: newReadingTime,
      charactersRead: newCharactersRead,
      averageCharactersRead: newCharactersRead,
      averageWeightedCharactersRead: newCharactersRead,
      lastReadingSpeed: newReadingTime ? Math.ceil((3600 * newCharactersRead) / newReadingTime) : 0,
      lastStatisticModified: Date.now()
    };

    newStatistic.averageReadingSpeed = newStatistic.lastReadingSpeed;
    newStatistic.averageWeightedReadingSpeed = newStatistic.lastReadingSpeed;
    newStatistic.minReadingSpeed =
      newStatistic.minReadingSpeed && !resetMinMaxValues
        ? Math.min(newStatistic.minReadingSpeed, newStatistic.lastReadingSpeed)
        : newStatistic.lastReadingSpeed;
    newStatistic.maxReadingSpeed = resetMinMaxValues
      ? newStatistic.lastReadingSpeed
      : Math.max(newStatistic.maxReadingSpeed, newStatistic.lastReadingSpeed);

    if (newCharactersRead || resetMinMaxValues) {
      newStatistic.altMinReadingSpeed =
        newStatistic.altMinReadingSpeed && !resetMinMaxValues
          ? Math.min(newStatistic.altMinReadingSpeed, newStatistic.lastReadingSpeed)
          : newStatistic.lastReadingSpeed;
    }

    const wasCanceled = await new Promise((resolver) => {
      dialogManager.dialogs$.next([
        {
          component: ConfirmDialog,
          props: {
            dialogHeader: tImmediate('stats.update.header'),
            dialogMessage: tImmediate('stats.update.confirm', {
              title,
              date: dateKey,
              time0: secondsToMinutes(statistic.readingTime),
              time1: secondsToMinutes(newReadingTime),
              chars0: statistic.charactersRead,
              chars1: newCharactersRead,
              speed0: statistic.lastReadingSpeed,
              speed1: newStatistic.lastReadingSpeed,
              min0: statistic.minReadingSpeed,
              min1: newStatistic.minReadingSpeed,
              altMin0: statistic.altMinReadingSpeed,
              altMin1: newStatistic.altMinReadingSpeed,
              max0: statistic.maxReadingSpeed,
              max1: newStatistic.maxReadingSpeed
            }),
            contentStyles: 'white-space: pre-line;max-height: 20rem;overflow: auto;',
            resolver
          },
          disableCloseOnClick: true,
          zIndex: '70'
        }
      ]);
    });

    if (wasCanceled) {
      $statisticsActionInProgress$ = false;
      return;
    }

    try {
      await database.updateStatistic(newStatistic);

      statisticsData[statisticIndex] = { ...statistic, ...newStatistic };
      updateStatisticsData();
    } catch ({ message }: any) {
      dialogManager.dialogs$.next([
        {
          component: MessageDialog,
          props: {
            title: tImmediate('common.error'),
            message: tImmediate('stats.update.failed', { detail: message })
          }
        }
      ]);
    } finally {
      $statisticsActionInProgress$ = false;
    }
  }

  function updateTitleFilter({
    detail: newStatisticsTitleFilters
  }: CustomEvent<StatisticsTitleFilterItem[]>) {
    const newStatisticsTitleFilterData = new Map<string, boolean>();

    for (let index = 0, { length } = newStatisticsTitleFilters; index < length; index += 1) {
      const newStatisticsTitleFilter = newStatisticsTitleFilters[index];

      newStatisticsTitleFilterData.set(
        newStatisticsTitleFilter.title,
        newStatisticsTitleFilter.isSelected
      );
    }

    statisticsTitleFilters = newStatisticsTitleFilterData;

    updateStatisticsData();
  }

  function clearPrefilter() {
    const newStatisticsTitleFilterData = new Map<string, boolean>();

    for (let index = 0, { length } = statisticsData; index < length; index += 1) {
      const statistic = statisticsData[index];

      if (statistic.readingTime) {
        newStatisticsTitleFilterData.set(statistic.title, true);
      }
    }

    statisticsTitleFilters = newStatisticsTitleFilterData;
    $preFilteredTitlesForStatistics$ = new Set();

    updateStatisticsData();
  }

  function toggleStatisticsRangeTemplate() {
    let nextIndex =
      statisticsRangeTemplates.findIndex(
        (statisticsRangeTemplate) => $lastStatisticsRangeTemplate$ === statisticsRangeTemplate
      ) + 1;

    if (nextIndex >= statisticsRangeTemplates.length - 1) {
      nextIndex = 0;
    }

    $lastStatisticsRangeTemplate$ = statisticsRangeTemplates[nextIndex];
  }

  function toggleStatisticsDataAggregationMode() {
    let nextIndex =
      statisticsDataAggregrationModes.findIndex(
        (mode) => $lastPrimaryReadingDataAggregationMode$ === mode
      ) + 1;

    if (nextIndex > statisticsDataAggregrationModes.length - 1) {
      nextIndex = 0;
    }

    $lastPrimaryReadingDataAggregationMode$ = statisticsDataAggregrationModes[nextIndex];
  }

  async function init() {
    try {
      const db = await database.db;
      const hasPrefilteredTitlesForStatistics = !!$preFilteredTitlesForStatistics$.size;

      statisticsData = (await db.getAllFromIndex('statistic', 'dateKey')).map(
        (statistic) => {
          if (
            statistic.readingTime &&
            (!hasPrefilteredTitlesForStatistics ||
              $preFilteredTitlesForStatistics$.has(statistic.title))
          ) {
            statisticsTitleFilters.set(statistic.title, true);
          }

          return {
            ...statistic,
            ...{
              id: `${statistic.title}_${statistic.dateKey}`,
              averageReadingTime: statistic.readingTime,
              averageWeightedReadingTime: statistic.readingTime,
              averageCharactersRead: statistic.charactersRead,
              averageWeightedCharactersRead: statistic.charactersRead,
              averageReadingSpeed: statistic.lastReadingSpeed,
              averageWeightedReadingSpeed: statistic.lastReadingSpeed
            }
          };
        }
      );
    } catch ({ message }: any) {
      dialogManager.dialogs$.next([
        {
          component: MessageDialog,
          props: {
            title: tImmediate('common.error'),
            message: tImmediate('stats.loadError', { detail: message })
          }
        }
      ]);
    } finally {
      isLoading = false;
      $statisticsTitleFilterEnabled$ = true;
    }
  }

  function updateStatisticsData() {
    const newTitleFilterForStatisticsSet = new Set<string>();

    statisticsForSelection = statisticsData.filter((statistic) =>
      filterStatisticsForSelection(statistic, newTitleFilterForStatisticsSet)
    );
    titlesInStatisticsDateRange = newTitleFilterForStatisticsSet;
  }

  function filterStatisticsForSelection(
    statistic: BookStatistic,
    newTitleFilterForStatisticsSet: Set<string>
  ) {
    const isInDateRange =
      statistic.readingTime &&
      statistic.dateKey >= $lastStatisticsStartDate$ &&
      statistic.dateKey <= $lastStatisticsEndDate$;

    if (isInDateRange) {
      newTitleFilterForStatisticsSet.add(statistic.title);
    }

    return isInDateRange && statisticsTitleFilters.get(statistic.title);
  }
</script>

{$exportStatisticsDataHandler$ ?? ''}
{$deleteStatisticsDataHandler$ ?? ''}
{$setStatisticsDatesToAllTimeHandler$ ?? ''}
{$manualEntryHandler$ ?? ''}
{$exportYearReportHandler$ ?? ''}
<svelte:window on:keyup={onKeyUp} />
{#if isLoading}
  <div class="flex fixed items-center justify-center inset-0 h-full w-full text-7xl">
    <Fa icon={faSpinner} spin />
  </div>
{:else}
  <!-- The year view picks its own year; period chips there did nothing. -->
  {#if $lastStatisticsTab$ !== StatisticsTab.YEAR}
    <StatisticsPeriodChip />
  {/if}
  {#if $lastStatisticsTab$ === StatisticsTab.MAIN}
    <StatisticsMain
      statistics={statisticsData}
      {sessions}
      startDate={$lastStatisticsStartDate$}
      endDate={$lastStatisticsEndDate$}
      startDayHours={$startDayHoursForTracker$}
      titleFilter={statisticsTitleFilters}
      {statisticsDateRangeLabel}
    />
  {/if}
  {#if $lastStatisticsTab$ === StatisticsTab.BOOKS}
    <StatisticsBooks
      statistics={statisticsData}
      {manualBooks}
      {bookMetadata}
      {dataMetas}
      startDate={$lastStatisticsStartDate$}
      endDate={$lastStatisticsEndDate$}
      startDayHours={$startDayHoursForTracker$}
      titleFilter={statisticsTitleFilters}
      {statisticsDateRangeLabel}
      on:metaChanged={reloadBookMeta}
      on:delete={handleDeleteRequest}
    />
  {/if}
  {#if $lastStatisticsTab$ === StatisticsTab.AUTHORS}
    <StatisticsAuthors
      statistics={statisticsData}
      {manualBooks}
      {bookMetadata}
      {dataMetas}
      startDate={$lastStatisticsStartDate$}
      endDate={$lastStatisticsEndDate$}
      startDayHours={$startDayHoursForTracker$}
      titleFilter={statisticsTitleFilters}
      {statisticsDateRangeLabel}
    />
  {/if}
  {#if $lastStatisticsTab$ === StatisticsTab.SESSIONS}
    <StatisticsSessions
      statistics={statisticsData}
      {sessions}
      startDate={$lastStatisticsStartDate$}
      endDate={$lastStatisticsEndDate$}
      startDayHours={$startDayHoursForTracker$}
      titleFilter={statisticsTitleFilters}
      {statisticsDateRangeLabel}
    />
  {/if}
  {#if $lastStatisticsTab$ === StatisticsTab.SUMMARY}
    <StatisticsSummary
      statistics={statisticsData}
      startDate={$lastStatisticsStartDate$}
      endDate={$lastStatisticsEndDate$}
      startDayHours={$startDayHoursForTracker$}
      titleFilter={statisticsTitleFilters}
      {statisticsDateRangeLabel}
      on:delete={handleDeleteRequest}
      on:edit={handleEditRequest}
    />
  {/if}
  {#if $lastStatisticsTab$ === StatisticsTab.YEAR}
    <StatisticsYear
      summary={yearSummary}
      highlights={yearHighlights}
      years={availableYears}
      bind:year={selectedYear}
      on:share={openShare}
    />
  {/if}
  {#if $lastStatisticsTab$ === StatisticsTab.HIGHLIGHTS}
    <StatisticsHighlights
      startDate={$lastStatisticsStartDate$}
      endDate={$lastStatisticsEndDate$}
      {statisticsDateRangeLabel}
      titleFilter={statisticsTitleFilters}
    />
  {/if}
{/if}
{#if $statisticsTitleFilterIsOpen$}
  <div
    class="writing-horizontal-tb fixed top-0 left-0 z-[60] flex h-full w-full max-w-xl flex-col justify-between border-r border-current/10"
    style="color:var(--font-color);background:var(--background-color);"
    in:fly|local={{ x: -100, duration: 100, easing: quintInOut }}
    use:clickOutside={() => ($statisticsTitleFilterIsOpen$ = false)}
  >
    <StatisticsTitleFilter
      {statisticsTitleFilters}
      {titlesInStatisticsDateRange}
      on:applyFilter={updateTitleFilter}
      on:clearPrefilter={clearPrefilter}
      on:close={() => ($statisticsTitleFilterIsOpen$ = false)}
    />
  </div>
{/if}
{#if $statisticsActionInProgress$}
  <div class="tap-highlight-transparent fixed inset-0 bg-black/[.2] z-[70]" />
  <div class="flex fixed items-center justify-center inset-0 h-full w-full text-7xl">
    <Fa icon={faSpinner} spin />
  </div>
{/if}
