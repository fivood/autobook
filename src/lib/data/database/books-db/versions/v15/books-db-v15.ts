import type { DBSchema } from 'idb';
import type BooksDbV14 from '$lib/data/database/books-db/versions/v14/books-db-v14';

/**
 * What a book is (its prints) and what the reader calls it. Keyed by title
 * like `statistic` and `archived`, and like them it outlives the book: a
 * deleted book that is imported again under another file name finds its
 * history through this row, and the statistics keep the name it was given.
 *
 * `title` stays the internal key everywhere. `displayTitle` is only what gets
 * drawn, which is why renaming never has to move any other record.
 */
export interface BooksDbV15BookIdentity {
  title: string;
  /** See functions/book-print.ts. Empty when there was nothing to go by. */
  prints: string[];
  format?: string;
  displayTitle?: string;
}

export default interface BooksDbV15 extends DBSchema {
  data: BooksDbV14['data'];
  bookmark: BooksDbV14['bookmark'];
  lastItem: BooksDbV14['lastItem'];
  storageSource: BooksDbV14['storageSource'];
  statistic: BooksDbV14['statistic'];
  readingGoal: BooksDbV14['readingGoal'];
  lastModified: BooksDbV14['lastModified'];
  audioBook: BooksDbV14['audioBook'];
  subtitle: BooksDbV14['subtitle'];
  handle: BooksDbV14['handle'];
  folder: BooksDbV14['folder'];
  bookFolder: BooksDbV14['bookFolder'];
  highlight: BooksDbV14['highlight'];
  highlightFolder: BooksDbV14['highlightFolder'];
  session: BooksDbV14['session'];
  manualBook: BooksDbV14['manualBook'];
  bookMetadata: BooksDbV14['bookMetadata'];
  archived: BooksDbV14['archived'];
  bookIdentity: {
    key: string;
    value: BooksDbV15BookIdentity;
  };
}
