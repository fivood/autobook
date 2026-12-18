import { openDB, type IDBPDatabase } from 'idb';
import type { OcrLanguage, OcrModelProfile } from './ocr-options';

/** One page a whole-book run finished: what it needs to rebuild the page shell. */
export interface OcrCheckpointPage {
  /** The page image's byte size, so a different file under the same title never resumes. */
  size: number;
  w: number;
  h: number;
  spans: string;
}

interface Row extends OcrCheckpointPage {
  lang: OcrLanguage;
  profile: OcrModelProfile;
}

/*
 * Pages a whole-book OCR has finished, so an interrupted run resumes instead
 * of starting over. A run takes 30-90 minutes and used to save only at the
 * end: tray 退出, a crash or any reload lost all of it.
 *
 * Kept beside the book rather than written into it page by page: until the
 * run ends, an open reader keeps saving its position in image pages, and only
 * the end of the run moves that position onto the text (rebaseBookmark). A
 * book half turned into text would reopen at the wrong place. Keyed by title,
 * the one id the library's delete has for every storage source.
 */
let opened: Promise<IDBPDatabase> | undefined;
const db = () =>
  (opened ??= openDB('autobook-ocr-checkpoint', 1, { upgrade: (d) => d.createObjectStore('page') }));
const pagesOf = (title: string) => IDBKeyRange.bound([title, -Infinity], [title, Infinity]);

/** The pages done for this title in this language and model, by page number. */
export async function loadOcrCheckpoint(
  title: string,
  lang: OcrLanguage,
  profile: OcrModelProfile
): Promise<Map<number, OcrCheckpointPage>> {
  const done = new Map<number, OcrCheckpointPage>();
  let cursor = await (await db()).transaction('page').store.openCursor(pagesOf(title));
  for (; cursor; cursor = await cursor.continue()) {
    const row = cursor.value as Row;
    if (row.lang === lang && row.profile === profile) done.set((cursor.key as [string, number])[1], row);
  }
  return done;
}

export async function saveOcrCheckpointPage(
  title: string,
  pageNum: number,
  lang: OcrLanguage,
  profile: OcrModelProfile,
  page: OcrCheckpointPage
): Promise<void> {
  const row: Row = { ...page, lang, profile };
  await (await db()).put('page', row, [title, pageNum]);
}

export async function clearOcrCheckpoint(titles: string[]): Promise<void> {
  const tx = (await db()).transaction('page', 'readwrite');
  await Promise.all([...titles.map((t) => tx.store.delete(pagesOf(t))), tx.done]);
}
