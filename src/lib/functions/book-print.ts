/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, AutoBook Authors
 * All rights reserved.
 *
 * Telling books apart by what is in them.
 *
 * Every store keys on the title, so a title is a book's internal name for
 * good. On its own that got two things wrong: a renamed file came in as a
 * second book with none of the first one's history, and an unrelated book with
 * the same title replaced the first one's text under its bookmarks and
 * highlights. Prints taken at import settle both, by choosing the title the
 * import is saved under.
 *
 * Free of app imports so the node tests can load it.
 */

export interface BookPrints {
  title: string;
  /** `file:…` and `text:…` prints; any one in common means the same book. */
  prints: string[];
  /** `detectSourceFormat` value; 'other' or absent when unknown. */
  format?: string;
}

/** Their HTML is page images and page labels, and two different scans with the
 * same number of pages have the same labels. */
const PAGE_FORMATS = new Set(['pdf', 'cbz', 'cbr', 'cb7', 'cbt']);

/** Below this an e-book's text is a title page or image captions. */
const MIN_TEXT = 200;

/** Bytes hashed from each end of a big file. */
const EDGE = 4 * 1024 * 1024;

async function sha256(data: BufferSource): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(digest.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * ponytail: only the size and both ends of files over 8 MB, so a 1 GB comic
 * isn't read into memory twice. A ZIP lists every entry's checksum at its end
 * and a PDF its object table, so an edit in the middle still shows.
 */
export async function filePrint(file: Blob): Promise<string> {
  const part =
    file.size <= EDGE * 2 ? file : new Blob([file.slice(0, EDGE), file.slice(file.size - EDGE)]);
  return `file:${file.size}:${await sha256(await part.arrayBuffer())}`;
}

/**
 * Print of the words alone, so a new cover or author line from Calibre leaves
 * it unchanged. The format is part of it: an EPUB and a MOBI of one book are
 * two books here, each with its own reading record.
 */
export async function textPrint(html: string, format: string): Promise<string | undefined> {
  if (PAGE_FORMATS.has(format)) return undefined;
  const text = html.replace(/<[^>]*>/g, '').replace(/\s+/g, '');
  if (!text || (text.length < MIN_TEXT && format !== 'txt' && format !== 'md')) return undefined;
  return `text:${format}:${await sha256(new TextEncoder().encode(text))}`;
}

/** Format-blind form of a print of a book whose format was lost: disk books
 * dropped theirs on first open up to 1.65.2. */
const words = (print: string) => print.replace(/^text:[^:]*:/, 'text:other:');

const known = (format: string | undefined) => (format && format !== 'other' ? format : '');

const BOOK_EXTENSION = /\.(?:epub|mobi|azw3?|kfx|pdf|cb[zr7t]|txt|text|md|markdown|htmlz)$/i;

/** `书.txt` + ` (2)` → `书 (2).txt`: the format is still read off old titles. */
function withSuffix(title: string, suffix: string) {
  const extension = BOOK_EXTENSION.exec(title)?.[0] || '';
  return `${title.slice(0, title.length - extension.length)} (${suffix})${extension}`;
}

export type ImportPlan =
  /** Already on the shelf under another title; importing would add a copy. */
  | { action: 'skip'; title: string }
  /** `displayTitle`: what to show when `title` had to be made unique. */
  | { action: 'save'; title: string; displayTitle?: string };

/** `shelf`: titles in the library being imported into, with their formats. */
export function planImport(
  book: BookPrints,
  identities: readonly BookPrints[],
  shelf: ReadonlyMap<string, string | undefined>
): ImportPlan {
  const { title } = book;
  const prints = new Set(book.prints);
  const anyFormat = new Set(book.prints.map(words));
  const matches = identities.filter((entry) =>
    entry.prints.some((print) => prints.has(print) || (!known(entry.format) && anyFormat.has(print)))
  );
  const same =
    matches.find((entry) => entry.title === title) ||
    matches.find((entry) => shelf.has(entry.title)) ||
    matches[0];
  if (same) {
    return same.title !== title && shelf.has(same.title)
      ? { action: 'skip', title: same.title }
      : { action: 'save', title: same.title };
  }
  if (!shelf.has(title)) return { action: 'save', title };

  const existing = identities.find((entry) => entry.title === title);
  const oldFormat = known(existing?.format) || known(shelf.get(title));
  const newFormat = known(book.format);
  const formatsDiffer = !!oldFormat && !!newFormat && oldFormat !== newFormat;
  // Nothing to compare with the one on the shelf (an old PDF, or a book from
  // disk never opened here): importing over it is how a book gets refreshed.
  const comparable = existing?.prints.length && (oldFormat || !PAGE_FORMATS.has(newFormat));
  if (!comparable && !formatsDiffer) return { action: 'save', title };

  const taken = (candidate: string) =>
    shelf.has(candidate) || identities.some((entry) => entry.title === candidate);
  if (formatsDiffer) {
    const candidate = withSuffix(title, newFormat.toUpperCase());
    if (!taken(candidate)) return { action: 'save', title: candidate, displayTitle: title };
  }
  let n = 2;
  while (taken(withSuffix(title, String(n)))) n += 1;
  return { action: 'save', title: withSuffix(title, String(n)) };
}

/**
 * Suggested display title for a messy one. Only ever a suggestion in the
 * rename dialog, so it can afford to be keen. Falls back to the title when
 * nothing would be left.
 */
export function suggestTitle(title: string): string {
  const cleaned = title
    .replace(BOOK_EXTENSION, '')
    .replace(/_/g, ' ')
    .replace(/[[【][^\]】]*[\]】]/g, ' ')
    // Site names: (z-lib.org), （www.example.com）, - Anna’s Archive
    .replace(
      /[(（][^)）]*(?:z-?lib|libgen|anna.?s archive|\.(?:com|org|net|cn|me|cc|sk|io)\b)[^)）]*[)）]/gi,
      ' '
    )
    .replace(/\s+-+\s*(?:z-?lib\S*|libgen\S*|anna.?s archive)\s*$/i, ' ')
    .replace(/(?:https?:\/\/|www\.)\S+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[-–—\s]+|[-–—\s]+$/g, '')
    // 《书名》作者：某某 → 书名
    .replace(/^《([^》]+)》.*$/, '$1');
  return cleaned || title;
}
