/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, AutoBook Authors
 * All rights reserved.
 *
 * In-memory copy of the `bookIdentity` store, and the names books are shown
 * under. Same shape as library-archive.ts.
 *
 * Anything that looks a book up uses its title; anything that draws one goes
 * through `shownTitle$` / `bookFormatSuffix$`.
 */

import { BehaviorSubject, map } from 'rxjs';
import type {
  BooksDbBookData,
  BooksDbBookIdentity
} from '$lib/data/database/books-db/versions/books-db';
import { logger } from '$lib/data/logger';
import { database } from '$lib/data/store';
import { cardSourceFormat, detectSourceFormat } from '$lib/functions/book-format';
import { textPrint } from '$lib/functions/book-print';

export const bookIdentities$ = new BehaviorSubject<ReadonlyMap<string, BooksDbBookIdentity>>(
  new Map()
);

/** Title → name to show. */
export const shownTitle$ = bookIdentities$.pipe(map(() => shownTitleNow));

/**
 * Title → "EPUB", or '' when the format is unknown or the name already ends in
 * it. For the statistics, where an EPUB and a MOBI of one book are two rows.
 */
export const bookFormatSuffix$ = bookIdentities$.pipe(map(() => bookFormatNow));

export function shownTitleNow(title: string): string {
  return bookIdentities$.getValue().get(title)?.displayTitle || title;
}

function bookFormatNow(title: string): string {
  const entry = bookIdentities$.getValue().get(title);
  const format = entry?.format || detectSourceFormat(title);
  if (format === 'other' || detectSourceFormat(entry?.displayTitle || title) === format) return '';
  return format.toUpperCase();
}

/** For a title somebody typed: they type the name they see. */
export function ownTitleNow(typed: string): string {
  const identities = bookIdentities$.getValue();
  if (identities.has(typed)) return typed;
  return [...identities.values()].find((row) => row.displayTitle === typed)?.title || typed;
}

/** Name and format as plain text, where a component can't go. */
export function bookLabelNow(title: string): string {
  return [shownTitleNow(title), bookFormatNow(title)].filter(Boolean).join(' · ');
}

export async function refreshBookIdentities() {
  const db = await database.db;
  const rows = await db.getAll('bookIdentity');
  bookIdentities$.next(new Map(rows.map((row) => [row.title, row])));
}

/**
 * Merge into the title's row. Prints add up while they overlap, since the same
 * words can come from several files; with nothing in common it is a new book
 * under an old title, and the old prints no longer describe it.
 */
export async function saveBookIdentity(entry: Partial<BooksDbBookIdentity> & { title: string }) {
  const db = await database.db;
  const tx = db.transaction('bookIdentity', 'readwrite');
  const old = await tx.store.get(entry.title);
  const oldPrints = old?.prints || [];
  const prints = entry.prints || oldPrints;
  await tx.store.put({
    ...old,
    ...entry,
    prints: prints.some((print) => oldPrints.includes(print))
      ? [...new Set([...oldPrints, ...prints])]
      : prints
  });
  await tx.done;
  await refreshBookIdentities();
}

/** '' goes back to the original title. */
export async function renameBook(title: string, displayTitle: string) {
  const name = displayTitle.trim();
  await saveBookIdentity({ title, displayTitle: name === title ? undefined : name || undefined });
}

/**
 * Take a book's prints from its stored text, unless it has some. A PDF or an
 * edited note gets an empty row, meaning "nothing to go by".
 */
export async function recordPrints(
  book: Pick<BooksDbBookData, 'title' | 'elementHtml' | 'originalFormat' | 'sourceTextOriginal'>
) {
  // A row without a format was made by renaming the book.
  if (bookIdentities$.getValue().get(book.title)?.format) return;
  const format = cardSourceFormat(book);
  const print = book.sourceTextOriginal ? undefined : await textPrint(book.elementHtml, format);
  await saveBookIdentity({ title: book.title, format, prints: print ? [print] : [] });
}

/**
 * Prints for the books this database holds the text of. Folder-library books
 * are not among them, and unpacking a whole library is slow: those get theirs
 * when they are opened, or when an import runs into their title.
 */
async function fillMissingPrints() {
  const db = await database.db;
  await refreshBookIdentities();
  const identities = bookIdentities$.getValue();
  const titles = new Map<string, number>();
  // Keys only: the rows hold whole books.
  let cursor = await db.transaction('data').store.index('title').openKeyCursor();
  while (cursor) {
    const title = cursor.key as string;
    if (!identities.get(title)?.format) titles.set(title, cursor.primaryKey);
    cursor = await cursor.continue();
  }
  for (const id of titles.values()) {
    const book = await db.get('data', id);
    // A folder-library book's row is a placeholder: its text is on disk.
    if (book?.elementHtml) await recordPrints(book);
  }
}

let filling: Promise<void> | undefined;

/** Never rejects: without prints an import works the way it always did. */
export function ensurePrints(): Promise<void> {
  filling ??= fillMissingPrints()
    .catch((error) => logger.warn(`book prints: ${error?.message || error}`))
    .finally(() => (filling = undefined));
  return filling;
}
