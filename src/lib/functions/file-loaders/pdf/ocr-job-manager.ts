/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, AutoBook Authors
 * All rights reserved.
 *
 * Module-level singleton state for the running OCR job. Lives outside any
 * Svelte component's lifetime so navigating away from the book that's
 * being OCR'd doesn't kill the job — you can drop a 900-page scan into
 * the queue, leave to read another book, and come back later to apply
 * the result.
 *
 * Only one job runs at a time. The Tesseract worker is heavyweight
 * (lang model in memory) and queueing N concurrent jobs would just
 * thrash. If the user starts a second job, the previous one must be
 * aborted first.
 */

import { get, writable, type Readable } from 'svelte/store';
import {
  cacheStorageData$,
  database,
  pdfOcrSkippedBookIds$,
  readingGoalsMergeMode$,
  replicationSaveBehavior$,
  statisticsMergeMode$
} from '$lib/data/store';
import type { BooksDbBookData } from '$lib/data/database/books-db/versions/books-db';
import { InternalStorageSources, StorageKey } from '$lib/data/storage/storage-types';
import { getStorageHandler } from '$lib/data/storage/storage-handler-factory';
import { mergeOcrResult, runOcr, type OcrProgress } from './pdf-ocr-runner';
import { disposeOcrWorker, type OcrLanguage, type OcrModelProfile } from './pdf-ocr';
import { clearOcrCheckpoint, loadOcrCheckpoint, saveOcrCheckpointPage } from './ocr-checkpoint';
import { readerLayout } from '$lib/functions/rebase-sections';
import { movePos, type SectionLayout } from '$lib/functions/move-pos';
import { isTauri } from '$lib/data/env';
export type { OcrLanguage, OcrModelProfile };

/**
 * Push the updated bookData (with new OCR-injected elementHtml + blobs) to
 * the external storage source the book was imported from. Without this, the
 * OCR result lives only in IDB; on next reload `saveExternalLastRead` would
 * still find the stale pre-OCR copy on disk (current versions guard against
 * the clobber, but other devices opening the same book see the unchanged
 * scan). Best-effort — failures are logged, never surfaced to the user, so
 * the local-IDB save still counts as success.
 *
 * Currently only handles Tauri FS — the most common desktop case. Dropbox
 * et al. will get the same treatment in a follow-up; for now the export
 * flow remains the fallback.
 */
async function pushOcrResultToExternalStorage(updated: BooksDbBookData): Promise<void> {
  const source = updated.storageSource;
  if (!source) return;
  if (source !== InternalStorageSources.INTERNAL_TAURI_FS) {
    console.info(`[ocr] not auto-pushing to ${source} (Tauri FS only for now)`);
    return;
  }
  try {
    const handler = getStorageHandler(
      window,
      StorageKey.TAURI_FS,
      source,
      true,
      cacheStorageData$.getValue(),
      replicationSaveBehavior$.getValue(),
      statisticsMergeMode$.getValue(),
      readingGoalsMergeMode$.getValue()
    );
    handler.startContext({
      id: updated.id,
      title: updated.title,
      imagePath: updated.coverImage
    });
    // saveBook signature accepts Omit<BooksDbBookData, 'id'> | File; strip
    // the id since file-name on FS is derived from title + metadata, not id.
    const { id: _id, ...dataWithoutId } = updated;
    await handler.saveBook(dataWithoutId, true);
    console.info('[ocr] synced OCR result to Tauri FS');
  } catch (err) {
    console.warn('[ocr] failed to sync OCR result to external storage', err);
  }
}

function markBookOcrComplete(bookId: number) {
  // Belt-and-suspenders alongside the sentinel inserted by runOcr: once a
  // book finishes OCR (regardless of result quality, or whether the user
  // pressed "应用并刷新"), add it to the per-book skip list so the
  // "detected scanned PDF" banner doesn't re-prompt on later opens. Covers
  // edge cases where every page yielded empty text and the sentinel was
  // somehow not picked up by isScannedPdf.
  const raw = pdfOcrSkippedBookIds$.value || '';
  const ids = new Set(raw.split(',').filter(Boolean).map(Number));
  if (!ids.has(bookId)) {
    ids.add(bookId);
    pdfOcrSkippedBookIds$.next(Array.from(ids).join(','));
  }
}

/**
 * Carry the saved reading position across the basis change (see movePos).
 * Without this a book reopened after OCR went back to page 1 or so: its
 * bookmark said "page image 37", which now reads as character 37.
 */
async function rebaseBookmark(bookId: number, from: SectionLayout, to: SectionLayout) {
  const bm = await database.getBookmark(bookId);
  if (bm?.exploredCharCount == null) return;
  // A scroll offset is only trusted when it still lands on exploredCharCount;
  // dropped so restore goes by the moved character count alone.
  const { scrollX: _x, scrollY: _y, ...rest } = bm;
  const explored = movePos(bm.exploredCharCount, from, to);
  await database.putBookmark({
    ...rest,
    exploredCharCount: explored,
    progress: to.total ? explored / to.total : 0,
    ...(bm.manualExploredCharCount != null && {
      manualExploredCharCount: movePos(bm.manualExploredCharCount, from, to)
    }),
    lastBookmarkModified: Date.now()
  });
}

/** A finished whole-book OCR the user has not looked at yet. */
export interface OcrDoneNotice {
  bookId: number;
  bookTitle: string;
  totalPages: number;
  failedPages: number;
  /** Section layouts before and after, to keep an open reader on its page. */
  from?: SectionLayout;
  to?: SectionLayout;
  /** The open reader already reloaded onto the text: never do it twice. */
  switched?: boolean;
}

const DONE_KEY = 'autobook-ocr-done';

function readDoneNotice(): OcrDoneNotice | null {
  try {
    return JSON.parse(sessionStorage.getItem(DONE_KEY) || 'null');
  } catch {
    // A garbled entry only loses the notice; the book itself is already saved.
    return null;
  }
}

/**
 * Stays until the user dismisses it or leaves the book it is about. Kept in
 * sessionStorage because the open reader reloads to pick up the text, and
 * the notice has to be there when it comes back.
 */
export const ocrDoneNotice$ = writable<OcrDoneNotice | null>(
  typeof sessionStorage === 'undefined' ? null : readDoneNotice()
);
ocrDoneNotice$.subscribe((v) => {
  if (typeof sessionStorage === 'undefined') return;
  if (v) sessionStorage.setItem(DONE_KEY, JSON.stringify(v));
  else sessionStorage.removeItem(DONE_KEY);
});

/** Flash the taskbar button: the run takes minutes and the user has usually switched away. */
async function askForAttention() {
  if (!isTauri() || document.hasFocus()) return;
  const { getCurrentWindow, UserAttentionType } = await import('@tauri-apps/api/window');
  await getCurrentWindow().requestUserAttention(UserAttentionType.Informational);
}

export type OcrJobStatus = 'running' | 'finished' | 'errored';

export interface OcrJobState {
  /** Pages that produced no text layer. `finished` with this equal to
   *  `totalPages` means the run achieved nothing and nothing was saved. */
  failedPages?: number;
  /** Pages the run walked, for the banner to compare against. */
  totalPages?: number;
  /** Reason for the first failed page, for the banner to quote. */
  firstFailure?: string;
  bookId: number;
  bookTitle: string;
  lang: OcrLanguage;
  profile: OcrModelProfile;
  status: OcrJobStatus;
  progress: OcrProgress;
  /** Set when status is 'errored'; user-friendly message. */
  error?: string;
  startedAt: number;
}

let abortCtrl: AbortController | undefined;
const _store = writable<OcrJobState | null>(null);

export const ocrJob$: Readable<OcrJobState | null> = _store;

export function isOcrJobRunning(): boolean {
  return !!abortCtrl;
}

/**
 * Start a new OCR job. If one is already running this is a no-op (caller
 * should abort first). Doesn't return the job promise — fire-and-forget;
 * subscribe to `ocrJob$` to observe progress.
 */
export function startOcrJob(
  book: BooksDbBookData,
  lang: OcrLanguage,
  profile: OcrModelProfile
): boolean {
  if (abortCtrl) return false;
  abortCtrl = new AbortController();
  const signal = abortCtrl.signal;
  _store.set({
    bookId: book.id,
    bookTitle: book.title,
    lang,
    profile,
    status: 'running',
    progress: { page: 0, total: 0, text: '' },
    startedAt: Date.now()
  });

  (async () => {
    try {
      const done = await loadOcrCheckpoint(book.title, lang, profile).catch((err) => {
        console.warn('[ocr] could not read the pages an earlier run finished', err);
        return new Map();
      });
      const { book: updated, failedPages, totalPages, firstFailure } = await runOcr(
        book,
        lang,
        profile,
        (p) => {
          _store.update((s) => (s ? { ...s, progress: p } : s));
        },
        signal,
        {
          done,
          save: (pageNum, page) =>
            saveOcrCheckpointPage(book.title, pageNum, lang, profile, page).catch((err) =>
              // Only resuming is lost: an interruption would redo this page.
              console.warn(`[ocr] could not save page ${pageNum} for resuming`, err)
            )
        }
      );
      // Nothing recognised at all: do not persist. runOcr still returns html
      // with the sentinel `<p class="pdf-ocr-text" hidden>` prepended, and that
      // sentinel is what stops isScannedPdf flagging the book — so writing it
      // silences the banner just as surely as the skip list does. Keeping the
      // book out of the skip list (below) was only half the job; this is the
      // other half. Saving would also bump lastBookModified and set a bogus
      // character count for a text layer that does not exist.
      if (totalPages > 0 && failedPages >= totalPages) {
        _store.update((s) =>
          s ? { ...s, status: 'finished', failedPages, totalPages, firstFailure } : s
        );
        return;
      }

      const db = await database.db;
      // Re-read before writing, like every other writer of this row does.
      // `updated` spreads the book snapshot taken when the job started, and a
      // whole-book OCR runs for minutes with the banner on screen the whole
      // time — the banner writes ocrLang, single-page re-OCR writes
      // elementHtml. Putting the snapshot back reverted whatever the user did
      // meanwhile. Only the fields this run actually produced are taken from
      // it; everything else comes from the current row.
      const fresh = await db.get('data', book.id);
      // Deleted while the run went on: saving would bring the whole book back,
      // page images and all from the snapshot, and onto disk for a folder
      // library. abortOcrJobForTitles stops a run at delete time; this covers
      // a delete that lands during the last page.
      if (!fresh) {
        _store.set(null);
        return;
      }
      const merged = mergeOcrResult(fresh, updated);
      await db.put('data', merged);
      await clearOcrCheckpoint([book.title]).catch((err) =>
        console.warn('[ocr] could not clear the finished run\'s saved pages', err)
      );
      // Only retire the "scanned PDF" banner when something actually came out.
      // A run where every page failed used to land here all the same, and the
      // skip list then made sure the banner never offered a retry again — the
      // book was stuck textless with no route back from the UI.
      if (failedPages < totalPages) {
        markBookOcrComplete(book.id);
      }
      const from = readerLayout(book.elementHtml, book.sections);
      const to = readerLayout(merged.elementHtml, merged.sections);
      if (from && to) {
        await rebaseBookmark(book.id, from, to).catch((err) =>
          console.warn('[ocr] could not move the bookmark onto the text', err)
        );
      }
      // Awaited: an open reader reloads the moment the notice lands, and for
      // a folder-library book that reload reads this very zip.
      await pushOcrResultToExternalStorage(merged);
      ocrDoneNotice$.set({
        bookId: book.id,
        bookTitle: book.title,
        totalPages,
        failedPages,
        from,
        to
      });
      _store.set(null);
      askForAttention().catch(() => {
        // Only the taskbar flash is lost; the notice is already up.
      });
    } catch (err: any) {
      // 中止 is the user's call, not a failure: back to the plain banner and
      // its 开始, instead of 「OCR 失败 · 已中止」 with a 重试.
      if (err?.name === 'AbortError') _store.set(null);
      else _store.update((s) => (s ? { ...s, status: 'errored', error: err?.message || String(err) } : s));
    } finally {
      abortCtrl = undefined;
      // Whole-book OCR is the heavyweight path: PaddleOCR keeps the det/rec
      // models plus the ORT WASM heap resident for the rest of the session
      // otherwise. Re-init afterwards measured ~1.3s (models stay in the HTTP
      // cache, so nothing re-downloads). Single-page OCR deliberately does
      // NOT dispose — paying that on every right-click isn't worth it.
      disposeOcrWorker().catch(() => {});
    }
  })();

  return true;
}

export function abortOcrJob() {
  abortCtrl?.abort();
}

/** For the library's delete: no point OCR'ing a book that's gone, or keeping its pages to resume. */
export function abortOcrJobForTitles(titles: string[]) {
  const job = get(_store);
  if (job?.status === 'running' && titles.includes(job.bookTitle)) abortCtrl?.abort();
  clearOcrCheckpoint(titles).catch((err) =>
    console.warn('[ocr] could not clear a deleted book\'s saved pages', err)
  );
}

/** Clear the visible job state — used after the user has reloaded the
 * book and applied the result, or just dismissed an error. Does NOT
 * abort an in-flight job; call abortOcrJob() first for that. */
export function clearOcrJob() {
  _store.set(null);
}
