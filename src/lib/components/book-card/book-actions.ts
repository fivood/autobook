import type { BookCardId } from '$lib/data/book-id';

/** What the library can do to a set of books. One object, so the right-click
 *  menu and the selection bar cannot drift apart. */
export interface BookActions {
  open: (ids: BookCardId[]) => unknown;
  startSelecting: (ids: BookCardId[]) => unknown;
  rename: (ids: BookCardId[]) => unknown;
  addToFolder: (ids: BookCardId[], folderId: number) => unknown;
  exportText: (ids: BookCardId[]) => unknown;
  exportBooks: (ids: BookCardId[]) => unknown;
  showStatistics: (ids: BookCardId[]) => unknown;
  deleteStatistics: (ids: BookCardId[]) => unknown;
  toggleArchive: (ids: BookCardId[]) => unknown;
  removeFromFolder: (ids: BookCardId[]) => unknown;
  deleteBooks: (ids: BookCardId[]) => unknown;
}
