/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { asBookCardId, type BookCardId } from '$lib/data/book-id';
import { BackupStorageHandler } from '$lib/data/storage/handler/backup-handler';
import { BaseStorageHandler, FilePrefix } from '$lib/data/storage/handler/base-handler';
import { storage } from '$lib/data/window/navigator/storage';
import { StorageDataType, StorageKey } from '$lib/data/storage/storage-types';
import { database, requestPersistentStorage$ } from '$lib/data/store';
import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js';
import { sniffFormat, sniffZipKind } from '$lib/functions/file-loaders/utils/sniff-format';

// dev-only console toggle: window.__forceNativeMobi(true) forces the built-in
// MOBI parser, bypassing Calibre. Lazy-loads the MOBI module so the parser
// (and its dep tree) stays off the /manage bundle for users who never touch it.
if (typeof window !== 'undefined') {
  (window as any).__forceNativeMobi = async (val = true) => {
    const { setForceNativeParser } = await import('$lib/functions/file-loaders/mobi/load-mobi');
    setForceNativeParser(val);
    console.info(val ? '已切换到内置 MOBI 解析器' : '已恢复 Calibre 优先模式');
  };
}

import type { LoadData } from '$lib/functions/file-loaders/types';

// Every format loader below is imported per-branch so the /manage entry
// bundle isn't dragged into loading pdfjs / hljs / katex / marked /
// libarchive / mobi-parser upfront. Only the format the user actually
// imports pays the code-split cost.
const loadEpub = () => import('$lib/functions/file-loaders/epub/load-epub').then((m) => m.default);
const loadTxt = () => import('$lib/functions/file-loaders/txt/load-txt').then((m) => m.default);
const loadMd = () => import('$lib/functions/file-loaders/md/load-md').then((m) => m.default);
const loadMobi = () =>
  import('$lib/functions/file-loaders/mobi/load-mobi').then((m) => m.default);
const loadPdf = () => import('$lib/functions/file-loaders/pdf/load-pdf').then((m) => m.default);
const loadCbz = () => import('$lib/functions/file-loaders/cbz/load-cbz').then((m) => m.default);
const loadCbr = () => import('$lib/functions/file-loaders/cbr/load-cbr').then((m) => m.default);
const loadHtmlz = () =>
  import('$lib/functions/file-loaders/htmlz/load-htmlz').then((m) => m.default);
import { detectSourceFormat } from '$lib/functions/book-format';
import { filePrint, planImport, textPrint } from '$lib/functions/book-print';
import {
  bookIdentities$,
  ensurePrints,
  recordPrints,
  saveBookIdentity
} from '$lib/data/book-identity';
import { logger } from '$lib/data/logger';
import { tImmediate } from '$lib/i18n';
import { handleErrorDuringReplication } from '$lib/functions/replication/error-handler';
import { throwIfAborted } from '$lib/functions/replication/replication-error';
import {
  replicationProgress$,
  type ReplicationContext
} from '$lib/functions/replication/replication-progress';
import pLimit from 'p-limit';

export const exporterVersion = 1;

export interface ImportedBook {
  file: File;
  /** Whatever id this storage source gives the library card — the IDB row id
   * under browser storage, `stableIdFromTitle` under external file storage. */
  id: BookCardId;
  /** Title it was saved under, which can differ from the file's own. */
  title: string;
}

/**
 * A folder-library book that was never opened since prints exist has none, and
 * without them an import under its title replaces it. So read that one book.
 */
async function recordShelfPrints(
  handler: BaseStorageHandler,
  title: string,
  originalFormat: string | undefined
) {
  if (bookIdentities$.getValue().get(title)?.format) return;
  handler.startContext({ title, imagePath: '' });
  let book = await handler.getBook();
  if (book instanceof File) {
    const zip = new ZipReader(new BlobReader(book));
    const entry = (await zip.getEntries()).find((e) => e.filename === 'staticdata.json');
    const text = entry && !entry.directory && (await entry.getData?.(new TextWriter()));
    book = text && { ...JSON.parse(text), originalFormat };
  }
  if (book && !(book instanceof File)) await recordPrints({ ...book, title });
}

/** A file whose book is already in the library under another title. */
export interface DuplicateBook {
  file: File;
  title: string;
}

export async function importData(
  document: Document,
  targetHandler: BaseStorageHandler,
  files: File[],
  cancelSignal: AbortSignal,
  fileCountData?: Record<string, number>,
  skipTitles?: ReadonlySet<string>,
  /** Don't look for the same content under other titles. */
  keepCopies = false
) {
  // Paired with the source File so the caller can map an import back to the
  // folder it came from. `dataIds` was collected here and never read.
  const imported: ImportedBook[] = [];
  /** Files left out because the library already has the book. */
  const skipped: File[] = [];
  const duplicates: DuplicateBook[] = [];
  const tasks: Promise<void>[] = [];
  const lastBookModified = new Date().getTime();
  const progressBase = 3; // load -> save -> cover;
  const maxProgress = progressBase * files.length;
  const limiter = pLimit(1);

  /**
   * One entry per file that failed. This used to be a single string that each
   * failure overwrote, so importing a folder where several books fail reported
   * only the last one — the others were invisible until you retried and hit
   * them one at a time. Cancels never land here: handleErrorDuringReplication
   * rethrows AbortError.
   */
  const failures: string[] = [];
  /** Beyond this the dialog stops being readable; the count still tells the
   *  full story. */
  const MAX_REPORTED_FAILURES = 10;

  replicationProgress$.next({ progressBase, maxProgress });

  await persistStorage(targetHandler.storageType);

  if (targetHandler.isCacheDisabled()) {
    targetHandler.clearData(false);
  }

  let newFileData = 0;

  // Reading the shelf here can start the library's loading state; the
  // dataListChanged$ after the last file ends it.
  await ensurePrints();

  files.forEach((file) =>
    tasks.push(
      limiter(async () => {
        let currentTitle = file.name;

        if (fileCountData && Object.prototype.hasOwnProperty.call(fileCountData, currentTitle)) {
          checkCancelAndProgress(cancelSignal, true, true);
          checkCancelAndProgress(cancelSignal, true, true);
          checkCancelAndProgress(cancelSignal, true, true);

          return;
        }

        try {
          throwIfAborted(cancelSignal);

          let bookContent: LoadData;
          // Loaders that know their page count fill the load step as they go,
          // so a long comic/scanned-PDF import shows a moving bar and a live
          // ETA instead of sitting at 0% with `~ ??:??:??` for a minute. The
          // step's budget is one progress unit; the last page is left to
          // completeStep() below, which ceil-corrects whatever rounding left
          // over. Formats without a page count keep the old single jump.
          let loaderReportedPages = false;
          const reportPageProgress = (page: number, total: number) => {
            loaderReportedPages = true;

            if (page < total) {
              BaseStorageHandler.reportProgress(1 / total);
            }
          };

          // Step 1: try by extension (fast path, covers 99% of cases).
          // Step 2: if the extension didn't match anything, sniff the magic
          // bytes so renamed/extensionless files still load correctly.
          if (file.name.endsWith('.epub')) {
            bookContent = await (await loadEpub())(file, document, lastBookModified);
          } else if (file.name.endsWith('.txt')) {
            bookContent = await (await loadTxt())(file, lastBookModified);
          } else if (/\.(md|markdown)$/i.test(file.name)) {
            bookContent = await (await loadMd())(file, lastBookModified);
          } else if (/\.(mobi|azw3?)$/i.test(file.name)) {
            bookContent = await (await loadMobi())(file, lastBookModified);
          } else if (/\.pdf$/i.test(file.name)) {
            bookContent = await (await loadPdf())(
              file,
              lastBookModified,
              reportPageProgress,
              cancelSignal
            );
          } else if (/\.cbz$/i.test(file.name)) {
            bookContent = await (await loadCbz())(file, lastBookModified, reportPageProgress);
          } else if (/\.(cbr|cb7|cbt)$/i.test(file.name)) {
            bookContent = await (await loadCbr())(file, lastBookModified, reportPageProgress);
          } else if (/\.htmlz$/i.test(file.name)) {
            bookContent = await (await loadHtmlz())(file, document, lastBookModified);
          } else {
            const sniffed = await sniffFormat(file);
            if (sniffed === 'pdf') {
              bookContent = await (await loadPdf())(
                file,
                lastBookModified,
                reportPageProgress,
                cancelSignal
              );
            } else if (sniffed === 'mobi') {
              bookContent = await (await loadMobi())(file, lastBookModified);
            } else if (sniffed === 'zip') {
              const kind = await sniffZipKind(file);
              if (kind === 'cbz') {
                bookContent = await (await loadCbz())(file, lastBookModified, reportPageProgress);
              } else if (kind === 'htmlz') {
                bookContent = await (await loadHtmlz())(file, document, lastBookModified);
              } else {
                // EPUB or fallback to EPUB (most common ZIP-based ebook)
                bookContent = await (await loadEpub())(file, document, lastBookModified);
              }
            } else {
              // Last resort: try EPUB (it'll error out cleanly if not actually one)
              bookContent = await (await loadEpub())(file, document, lastBookModified);
            }
          }

          if (fileCountData) {
            fileCountData[currentTitle] = bookContent.characters;
            checkCancelAndProgress(cancelSignal, true, true);
            checkCancelAndProgress(cancelSignal, true, true);
            checkCancelAndProgress(cancelSignal, true, true);

            newFileData += 1;

            return;
          }

          checkCancelAndProgress(cancelSignal, true, !loaderReportedPages);

          // 1.20.2: remember the source format so the hover popover +
          // card corner chip can display it even after loaders strip the
          // extension from the title (EPUB/MOBI extract clean titles
          // from EXTH; only TXT/MD/CBZ tend to keep the extension).
          // detectSourceFormat (not the filter's cbz group) so a CBR keeps its CBR
          // badge instead of being lumped under CBZ.
          bookContent.originalFormat = detectSourceFormat(file.name);

          currentTitle = bookContent.title;

          // Only the Kindle import asks for this: the same book comes back
          // there as an epub under a different file name.
          if (skipTitles?.has(bookContent.title.trim())) {
            skipped.push(file);
            checkCancelAndProgress(cancelSignal, true, true);
            checkCancelAndProgress(cancelSignal, true, true);
            return;
          }

          // Saving under a title the library already has does not add a second
          // card: it replaces that book's text, and every bookmark and highlight
          // into it then points at different words. planImport picks the title.
          const words = await textPrint(bookContent.elementHtml, bookContent.originalFormat);
          const prints = [await filePrint(file), ...(words ? [words] : [])];
          const shelf = new Map(
            (await targetHandler.getBookList()).map((card) => [card.title, card.originalFormat])
          );
          // Without words of its own there is nothing to compare, and a comic
          // is a gigabyte to read. A copy too damaged to read is no obstacle:
          // importing over it is the repair.
          if (words && shelf.has(bookContent.title)) {
            await recordShelfPrints(
              targetHandler,
              bookContent.title,
              shelf.get(bookContent.title)
            ).catch(() => {});
          }
          const plan = planImport(
            { title: bookContent.title, prints, format: bookContent.originalFormat },
            [...bookIdentities$.getValue().values()].filter(
              (entry) => !keepCopies || entry.title === bookContent.title
            ),
            shelf
          );

          if (plan.action === 'skip') {
            skipped.push(file);
            duplicates.push({ file, title: plan.title });
            checkCancelAndProgress(cancelSignal, true, true);
            checkCancelAndProgress(cancelSignal, true, true);
            return;
          }
          bookContent.title = plan.title;

          // Side channel off the loader — must not reach saveBook, which
          // persists whatever it is handed (IDB row for browser storage, a
          // JSON file on disk for tauri-fs).
          const extractedMetadata = bookContent._extractedMetadata;
          delete bookContent._extractedMetadata;

          targetHandler.startContext(
            { title: bookContent.title, imagePath: bookContent.coverImage || '' },
            cancelSignal
          );

          // saveBook hands back the library-card id for whichever storage
          // source this handler is; tagging it here is the one audited
          // crossing between the raw number and the branded space.
          imported.push({
            file,
            id: asBookCardId(await targetHandler.saveBook(bookContent, false)),
            title: bookContent.title
          });

          await saveBookIdentity({
            title: bookContent.title,
            prints,
            format: bookContent.originalFormat,
            ...(plan.displayTitle ? { displayTitle: plan.displayTitle } : {})
          });

          if (extractedMetadata) {
            try {
              await database.putBookMetadata({ title: bookContent.title, ...extractedMetadata });
            } catch (error: any) {
              // The book itself imported fine; losing its author line is not
              // worth failing the import over, and the user can fill it in by
              // hand. Warn so it still shows up in the log report.
              logger.warn(`bookMetadata write failed for ${bookContent.title}: ${error?.message}`);
            }
          }

          checkCancelAndProgress(cancelSignal, false);

          if (bookContent.coverImage) {
            await targetHandler.saveCover(bookContent.coverImage);
          }

          database.dataListChanged$.next(targetHandler);

          checkCancelAndProgress(cancelSignal, true, !bookContent.coverImage);
        } catch (error: any) {
          failures.push(
            handleErrorDuringReplication(
              error,
              tImmediate('manager.importFailedItem', { name: currentTitle }),
              [limiter]
            )
          );
        }
      })
    )
  );

  await Promise.all(tasks).catch(() => {});

  if (duplicates.length) database.dataListChanged$.next(targetHandler);

  if (fileCountData && newFileData) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify(fileCountData)], { type: 'application/json' })
    );
    a.rel = 'noopener';
    a.download = 'characters';

    setTimeout(() => {
      URL.revokeObjectURL(a.href);
    }, 1e4);

    setTimeout(() => {
      a.click();
    });
  }

  const shown = failures.slice(0, MAX_REPORTED_FAILURES);
  if (failures.length > shown.length) {
    shown.push(tImmediate('manager.importFailedMore', { n: failures.length - shown.length }));
  }

  return { error: shown.join('\n'), imported, skipped, duplicates };
}

export async function importBackup(
  sourceHandler: BackupStorageHandler,
  targetHandler: BaseStorageHandler,
  file: File,
  cancelSignal: AbortSignal
) {
  return replicateData(
    sourceHandler,
    targetHandler,
    true,
    await sourceHandler.setBackupZip(file),
    [
      StorageDataType.DATA,
      StorageDataType.PROGRESS,
      StorageDataType.STATISTICS,
      StorageDataType.READING_GOALS,
      StorageDataType.AUDIOBOOK,
      StorageDataType.SUBTITLE,
      StorageDataType.HIGHLIGHT
    ],
    cancelSignal
  );
}

export async function replicateData(
  sourceHandler: BaseStorageHandler,
  targetHandler: BaseStorageHandler,
  refreshDataList: boolean,
  contexts: ReplicationContext[],
  dataToReplicate: StorageDataType[],
  cancelSignal?: AbortSignal
) {
  const bookOperationsLength = dataToReplicate.filter(
    (entry) => entry !== StorageDataType.READING_GOALS
  ).length;
  const otherOperationsLength = dataToReplicate.length - bookOperationsLength;
  // recent check -> source retrieval -> target storage per data type + retrieve and store cover
  const progressBaseForBookOperations = bookOperationsLength ? bookOperationsLength * 4 + 2 : 0;
  const progressBaseForOtherOperations = otherOperationsLength * 4;
  const maxProgress =
    progressBaseForBookOperations * contexts.length + progressBaseForOtherOperations;
  const processBookData = dataToReplicate.includes(StorageDataType.DATA);
  const processProgressData = dataToReplicate.includes(StorageDataType.PROGRESS);
  const processStatistics = dataToReplicate.includes(StorageDataType.STATISTICS);
  const processReadingGoals = dataToReplicate.includes(StorageDataType.READING_GOALS);
  const processAudioBook = dataToReplicate.includes(StorageDataType.AUDIOBOOK);
  const processSubtitleData = dataToReplicate.includes(StorageDataType.SUBTITLE);
  const processHighlights = dataToReplicate.includes(StorageDataType.HIGHLIGHT);
  const replicationLimiter = pLimit(1);
  const replicationTasks: Promise<void>[] = [];

  let errorMessage = '';
  let processed = 0;

  replicationProgress$.next({ maxProgress });

  await persistStorage(targetHandler.storageType).catch(() => {});

  [sourceHandler, targetHandler].forEach((handler) => {
    if (handler.isCacheDisabled()) {
      handler.clearData(false);
    }
  });

  contexts.forEach((context) =>
    replicationTasks.push(
      replicationLimiter(async () => {
        try {
          throwIfAborted(cancelSignal);

          let dataProcessed = false;

          sourceHandler.startContext(context, cancelSignal);
          targetHandler.startContext(context, cancelSignal);

          if (processBookData) {
            if (
              await targetHandler.isBookPresentAndUpToDate(
                await sourceHandler.getFilenameForRecentCheck('bookdata_')
              )
            ) {
              checkCancelAndProgress(cancelSignal, true, true);
              checkCancelAndProgress(cancelSignal, true, true);
            } else {
              const bookData = await sourceHandler.getBook();

              checkCancelAndProgress(cancelSignal);

              if (bookData) {
                await targetHandler.saveBook(bookData);
                dataProcessed = true;
              }

              checkCancelAndProgress(cancelSignal, bookOperationsLength === 1, !bookData);
            }
          }

          if (processProgressData) {
            if (
              await targetHandler.isProgressPresentAndUpToDate(
                await sourceHandler.getFilenameForRecentCheck('progress_')
              )
            ) {
              checkCancelAndProgress(cancelSignal, !dataProcessed, true);
              checkCancelAndProgress(cancelSignal, !dataProcessed, true);
            } else {
              const progressData = await sourceHandler.getProgress();

              checkCancelAndProgress(cancelSignal, !dataProcessed);

              if (progressData) {
                await targetHandler.saveProgress(progressData);

                dataProcessed = true;
              }

              checkCancelAndProgress(cancelSignal, !dataProcessed, !progressData);
            }
          }

          if (processStatistics) {
            if (
              await targetHandler.areStatisticsPresentAndUpToDate(
                await sourceHandler.getFilenameForRecentCheck('statistics_')
              )
            ) {
              checkCancelAndProgress(cancelSignal, !dataProcessed, true);
              checkCancelAndProgress(cancelSignal, !dataProcessed, true);
            } else {
              const { statistics, lastStatisticModified } = await sourceHandler.getStatistics();

              checkCancelAndProgress(cancelSignal, !dataProcessed);

              if (statistics) {
                await targetHandler.saveStatistics(statistics, lastStatisticModified);

                dataProcessed = true;
              }

              checkCancelAndProgress(cancelSignal, !dataProcessed, !statistics);
            }
          }

          if (processAudioBook) {
            if (
              await targetHandler.isAudioBookPresentAndUpToDate(
                await sourceHandler.getFilenameForRecentCheck(FilePrefix.AUDIO_BOOK)
              )
            ) {
              checkCancelAndProgress(cancelSignal, !dataProcessed, true);
              checkCancelAndProgress(cancelSignal, !dataProcessed, true);
            } else {
              const audioBook = await sourceHandler.getAudioBook();

              checkCancelAndProgress(cancelSignal, !dataProcessed);

              if (audioBook) {
                await targetHandler.saveAudioBook(audioBook);

                dataProcessed = true;
              }

              checkCancelAndProgress(cancelSignal, !dataProcessed, !audioBook);
            }
          }

          if (processSubtitleData) {
            if (
              await targetHandler.isSubtitleDataPresentAndUpToDate(
                await sourceHandler.getFilenameForRecentCheck(FilePrefix.SUBTITLE)
              )
            ) {
              checkCancelAndProgress(cancelSignal, !dataProcessed, true);
              checkCancelAndProgress(cancelSignal, !dataProcessed, true);
            } else {
              const subtitleData = await sourceHandler.getSubtitleData();

              checkCancelAndProgress(cancelSignal, !dataProcessed);

              if (subtitleData) {
                await targetHandler.saveSubtitleData(subtitleData);

                dataProcessed = true;
              }

              checkCancelAndProgress(cancelSignal, !dataProcessed, !subtitleData);
            }
          }

          if (processHighlights) {
            if (
              await targetHandler.areHighlightsPresentAndUpToDate(
                await sourceHandler.getFilenameForRecentCheck(FilePrefix.HIGHLIGHT)
              )
            ) {
              checkCancelAndProgress(cancelSignal, !dataProcessed, true);
              checkCancelAndProgress(cancelSignal, !dataProcessed, true);
            } else {
              const { highlights, lastHighlightModified } = await sourceHandler.getHighlightData();

              checkCancelAndProgress(cancelSignal, !dataProcessed);

              if (highlights) {
                await targetHandler.saveHighlightData(highlights, lastHighlightModified);

                dataProcessed = true;
              }

              checkCancelAndProgress(cancelSignal, !dataProcessed, !highlights);
            }
          }

          if (dataProcessed) {
            const coverData = await sourceHandler.getCover();

            checkCancelAndProgress(cancelSignal, !coverData);

            await targetHandler.saveCover(coverData);

            checkCancelAndProgress(cancelSignal);

            if (refreshDataList) {
              database.dataListChanged$.next(targetHandler);
            }

            if (targetHandler.storageType === StorageKey.BROWSER && processProgressData) {
              database.bookmarksChanged$.next();
            }
          } else {
            checkCancelAndProgress(cancelSignal, true, true);
            checkCancelAndProgress(cancelSignal, true, true);
          }

          processed += 1;
        } catch (error: any) {
          errorMessage = handleErrorDuringReplication(
            error,
            `Error Processing ${context.title}: `,
            [replicationLimiter],
            progressBaseForBookOperations
          );
        }
      })
    )
  );

  if (processReadingGoals) {
    replicationTasks.push(
      replicationLimiter(async () => {
        try {
          if (
            await targetHandler.areReadingGoalsPresentAndUpToDate(
              await sourceHandler.getFilenameForRecentCheck(
                BaseStorageHandler.readingGoalsFilePrefix
              )
            )
          ) {
            checkCancelAndProgress(cancelSignal, true, true);
            checkCancelAndProgress(cancelSignal, true, true);
          } else {
            const { readingGoals, lastGoalModified } = await sourceHandler.getReadingGoals();

            checkCancelAndProgress(cancelSignal);

            if (readingGoals) {
              await targetHandler.saveReadingGoals(readingGoals, lastGoalModified);
            }

            checkCancelAndProgress(cancelSignal, false, !readingGoals);
          }

          processed += 1;
        } catch (error) {
          errorMessage = handleErrorDuringReplication(
            error,
            `Error Processing Reading Goals: `,
            [replicationLimiter],
            progressBaseForOtherOperations
          );
        }
      })
    );
  }

  await Promise.all(replicationTasks).catch(() => {});

  if (targetHandler instanceof BackupStorageHandler) {
    await targetHandler
      .createExportZip(document, cancelSignal?.aborted || !processed)
      .catch((error) => {
        errorMessage = error.message;
      });
  }

  return errorMessage;
}

async function persistStorage(target: StorageKey) {
  if (target === StorageKey.BROWSER && requestPersistentStorage$.getValue()) {
    try {
      await storage.persist();
    } catch (_) {
      // no-op
    }
  }
}

function checkCancelAndProgress(
  cancelSignal: AbortSignal | undefined,
  allowCancel = true,
  addDefaultProgress = false
) {
  if (allowCancel) {
    throwIfAborted(cancelSignal);
  }

  if (addDefaultProgress) {
    BaseStorageHandler.reportProgress();
  }

  BaseStorageHandler.completeStep();
}
