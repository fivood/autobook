import type { BooksDbBookmarkData } from '$lib/data/database/books-db/versions/books-db';

/**
 * How far into the book its bookmark is, 0–1, or undefined when it can't say.
 * Three cases observed in IDB across versions:
 *   1. New (≥1.5): bookmark.progress is a 0–1 number
 *   2. Legacy: bookmark.progress is a "45%" string
 *   3. Very old: no progress field at all — only exploredCharCount.
 *      Without the fallback, finished books from old versions keep showing 0%.
 */
export function bookmarkProgress(
  bookmark: Pick<BooksDbBookmarkData, 'progress' | 'exploredCharCount'>,
  bookCharCount: number
): number | undefined {
  let raw: number | undefined;
  if (bookmark.progress != null) {
    raw =
      typeof bookmark.progress === 'string'
        ? +bookmark.progress.slice(0, -1) / 100
        : bookmark.progress;
  } else if (bookmark.exploredCharCount && bookCharCount > 0) {
    raw = bookmark.exploredCharCount / bookCharCount;
  }
  if (raw == null || Number.isNaN(raw)) return undefined;
  return Math.max(0, Math.min(1, raw));
}
