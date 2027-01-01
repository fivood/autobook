/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 *
 * Storage handler backed by the local filesystem via the Tauri fs plugin.
 * Mirrors the on-disk layout of FilesystemStorageHandler so the data is
 * cross-compatible, but uses path strings instead of FileSystemDirectoryHandle.
 */

import type {
  BooksDbAudioBook,
  BooksDbBookData,
  BooksDbBookmarkData,
  BooksDbReadingGoal,
  BooksDbStatistic,
  BooksDbSubtitleData,
  BooksDbHighlight
} from '$lib/data/database/books-db/versions/books-db';

import { database, fsRoot$ } from '$lib/data/store';
import { mergeReadingGoals, readingGoalSortFunction } from '$lib/data/reading-goal';
import { mergeStatistics, updateStatisticToStore } from '$lib/functions/statistic-util';
import { BaseStorageHandler, FilePrefix } from '$lib/data/storage/handler/base-handler';
import type { BookCardProps } from '$lib/components/book-card/book-card-props';
import { MergeMode } from '$lib/data/merge-mode';
import { ReplicationSaveBehavior } from '$lib/functions/replication/replication-options';
import { InternalStorageSources, StorageKey } from '$lib/data/storage/storage-types';
import { getStorageHandler } from '$lib/data/storage/storage-handler-factory';
import { handleErrorDuringReplication } from '$lib/functions/replication/error-handler';
import pLimit from 'p-limit';
import { replicationProgress$ } from '$lib/functions/replication/replication-progress';
import { throwIfAborted } from '$lib/functions/replication/replication-error';
import { staleSiblings } from '$lib/data/storage/stale-siblings';

import {
  BaseDirectory,
  exists,
  mkdir,
  open,
  readDir,
  readFile,
  remove,
  writeFile
} from '@tauri-apps/plugin-fs';

const DEFAULT_ROOT_DIR = 'AutoBook';

interface FileEntry {
  name: string;
  /** path relative to `baseDir`, or absolute when `baseDir` is undefined */
  path: string;
}

interface RootConfig {
  rootDir: string;
  /** undefined = absolute path mode (custom fsRoot); Document = default AutoBook folder. */
  baseDir: BaseDirectory | undefined;
}

/**
 * Resolve current root. Empty fsRoot$ = default Documents/AutoBook via
 * BaseDirectory.Document. Non-empty = absolute path, baseDir omitted.
 */
function currentRoot(): RootConfig {
  const configured = fsRoot$.getValue().trim();
  if (configured) {
    return { rootDir: configured, baseDir: undefined };
  }
  return { rootDir: DEFAULT_ROOT_DIR, baseDir: BaseDirectory.Document };
}

function joinPath(...parts: string[]): string {
  return parts.filter(Boolean).join('/');
}

function fileFromBytes(bytes: Uint8Array, name: string, mimeType = ''): File {
  // The re-wrap looks redundant and is a second copy, but it is also what
  // normalises Uint8Array<ArrayBufferLike> into the ArrayBuffer-backed view
  // BlobPart wants. Only small files come through here — covers, progress,
  // statistics; the book itself streams via readFileAsBlob.
  return new File([new Uint8Array(bytes)], name, mimeType ? { type: mimeType } : undefined);
}

/** 8 MB: big enough that the IPC round-trips don't dominate, small enough that
 *  the JS heap never notices. */
const READ_CHUNK_BYTES = 8 * 1024 * 1024;

/** Same reasoning as READ_CHUNK_BYTES, except the write cost turns out to be
 *  purely per byte — 8 MB and 32 MB chunks time identically — so this is just
 *  the largest slice worth holding in the heap. */
const WRITE_CHUNK_BYTES = 8 * 1024 * 1024;

/**
 * Write a Blob without ever holding it whole, one appended chunk at a time.
 *
 * `writeFile` also accepts a ReadableStream, which looks like the obvious way
 * to do this and is 21x slower: it forwards every chunk through
 * `FileHandle.write`, which passes the bytes *inside* an args object, so the
 * IPC layer JSON-serialises them — `{"0":12,"1":255,...}`, about five bytes
 * sent per byte written. Measured on a 152 MB comic: 61 s streamed against
 * 2.9 s here, and chunk size makes no difference to the streamed figure
 * because the cost is per byte, not per call. A top-level Uint8Array takes the
 * raw path instead, so every append is one flat write.
 */
async function writeBlobChunked(
  path: string,
  blob: Blob,
  baseDir?: BaseDirectory,
  progressBase = 0
) {
  const chunks = Math.max(1, Math.ceil(blob.size / WRITE_CHUNK_BYTES));
  const progressPerChunk = progressBase / chunks;
  let offset = 0;

  // Runs at least once: a zero-length blob still has to truncate whatever is
  // already at that path.
  do {
    const end = Math.min(offset + WRITE_CHUNK_BYTES, blob.size);
    const chunk = new Uint8Array(await blob.slice(offset, end).arrayBuffer());

    await writeFile(path, chunk, { baseDir, append: offset > 0 });
    offset = end;

    // Reported per chunk rather than once at the end: writing a 150 MB comic
    // is seconds of wall clock during which the import bar would otherwise sit
    // at whatever the zip step left it at.
    if (progressPerChunk) BaseStorageHandler.reportProgress(progressPerChunk);
  } while (offset < blob.size);
}

/**
 * Read a file into a Blob without ever holding it whole.
 *
 * `readFile()` hands back one contiguous Uint8Array across the IPC bridge. For
 * a 991 MB / 185-page comic that is a ~1 GB allocation — and opening such a
 * book took the WebView renderer down with it, which the reader sees as the
 * window turning black (the Tauri host survives, so there is no crash dialog
 * and no error anywhere).
 *
 * Chunks are appended to a Blob instead. Blob parts live in the browser's own
 * blob storage, which is disk-backed once it grows, so the JS heap never holds
 * more than one chunk no matter how large the book is.
 */
async function readFileAsBlob(
  path: string,
  baseDir: BaseDirectory | undefined,
  mimeType = ''
): Promise<Blob> {
  const handle = await open(path, baseDir === undefined ? { read: true } : { read: true, baseDir });
  const options = mimeType ? { type: mimeType } : undefined;

  try {
    let blob = new Blob([], options);
    const buffer = new Uint8Array(READ_CHUNK_BYTES);

    for (;;) {
      const read = await handle.read(buffer);
      if (read === null || read === 0) break;
      // Concatenating onto a Blob references the existing parts rather than
      // copying their bytes, so this stays cheap across hundreds of chunks.
      blob = new Blob([blob, buffer.slice(0, read)], options);
    }

    return blob;
  } finally {
    await handle.close();
  }
}

export class TauriFsStorageHandler extends BaseStorageHandler {
  private rootReady = false;

  private titleToFiles = new Map<string, FileEntry[]>();

  private rootFileEntries = new Map<string, FileEntry>();

  private rootDir = DEFAULT_ROOT_DIR;

  private baseDir: BaseDirectory | undefined = BaseDirectory.Document;

  private lastFsRoot = '';

  updateSettings(
    window: Window,
    isForBrowser: boolean,
    saveBehavior: ReplicationSaveBehavior,
    statisticsMergeMode: MergeMode,
    readingGoalsMergeMode: MergeMode,
    cacheStorageData: boolean,
    askForStorageUnlock: boolean,
    _storageSourceName: string
  ) {
    this.window = window;
    this.isForBrowser = isForBrowser;
    this.saveBehavior = saveBehavior;
    this.statisticsMergeMode = statisticsMergeMode;
    this.readingGoalsMergeMode = readingGoalsMergeMode;
    this.cacheStorageData = cacheStorageData;
    this.askForStorageUnlock = askForStorageUnlock;
    this.storageSourceName = InternalStorageSources.INTERNAL_TAURI_FS;

    // Re-read the configured root. If it changed since last call (user picked a
    // new folder), drop any cached listings so we don't serve stale data.
    const current = fsRoot$.getValue().trim();
    if (current !== this.lastFsRoot) {
      this.lastFsRoot = current;
      this.clearData(true);
    }
    const resolved = currentRoot();
    this.rootDir = resolved.rootDir;
    this.baseDir = resolved.baseDir;
  }

  clearData(clearAll = true) {
    this.titleToFiles.clear();
    this.rootFileEntries.clear();
    this.rootFiles.clear();
    this.rootFileListFetched = false;
    if (clearAll) {
      this.titleToBookCard.clear();
      this.dataListFetched = false;
      this.rootReady = false;
    }
  }

  async getBookList() {
    if (!this.dataListFetched) {
      database.listLoading$.next(true);

      try {
        await this.ensureRoot();
        const entries = await readDir(this.rootDir, { baseDir: this.baseDir });
        const directories = entries
          .filter((e) => e.isDirectory)
          .map((e) => e.name as string);

        await this.setTitleData(directories);
        this.dataListFetched = true;
      } catch (err) {
        // Rethrow like the browser handler does — dataList$ turns this into a
        // dialog naming the reason. Swallowing it here logged to a console
        // nobody sees and then showed an EMPTY LIBRARY: an unplugged drive, a
        // renamed folder or a lost fs-scope grant all rendered as "your books
        // are gone". Setting dataListFetched on the failure path also meant it
        // never retried, so plugging the drive back in did not help.
        this.clearData();
        // Name the folder. The plugin's own text is accurate but arrives as
        // e.g. 「forbidden path: Z:..., maybe it is not allowed on the scope
        // for `allow-exists` permission in your capability file」, which tells
        // a user with an unplugged drive nothing about what to do.
        const reason = err instanceof Error ? err.message : String(err);
        throw new Error(
          `无法读取书库文件夹「${this.rootDir}」：${reason}\n\n` +
            '如果书库放在移动硬盘或网络位置，请确认它已连接；也可以在 设置 → 数据 里重新选择书库文件夹。'
        );
      }
    }
    return [...this.titleToBookCard.values()];
  }

  async prepareBookForReading(): Promise<number> {
    const book = await database.getDataByTitle(this.currentContext.title);
    let idToReturn = 0;
    let data: Omit<BooksDbBookData, 'id'> | undefined = book;

    if (!data || !data.elementHtml) {
      const { file } = await this.getExternalFile('bookdata_');
      data = file
        ? data || {
            title: this.currentContext.title,
            styleSheet: '',
            elementHtml: '',
            blobs: {},
            coverImage: '',
            hasThumb: true,
            characters: 0,
            sections: [],
            lastBookModified: 0,
            lastBookOpen: 0,
            storageSource: undefined
          }
        : undefined;
    }

    if (!data) {
      throw new Error('未找到本地或外部书籍数据');
    }

    if (data.storageSource !== this.storageSourceName) {
      data.storageSource = this.storageSourceName;
      idToReturn = await getStorageHandler(
        this.window,
        StorageKey.BROWSER,
        undefined,
        true,
        this.cacheStorageData,
        ReplicationSaveBehavior.Overwrite
      ).saveBook(data, true, false);
    } else if (book?.id) {
      idToReturn = book.id;
    }

    return idToReturn;
  }

  async updateLastRead(book: BooksDbBookData) {
    const { file, files, dirPath } = await this.getExternalFile('bookdata_');
    if (!file) return;

    const bytes = await readFile(file.path, { baseDir: this.baseDir });
    const oldFilename = file.name;
    const filename = BaseStorageHandler.getBookFileName(book);
    const { characters, lastBookModified, lastBookOpen } =
      BaseStorageHandler.getBookMetadata(filename);

    await this.writeFileTo(dirPath, filename, bytes, files, file);
    if (oldFilename !== filename) {
      // writeFileTo removes old; nothing to do
    }

    this.addBookCard(this.currentContext.title, { characters, lastBookModified, lastBookOpen });
  }

  async getFilenameForRecentCheck(fileIdentifier: string) {
    if (this.saveBehavior === ReplicationSaveBehavior.Overwrite) {
      BaseStorageHandler.reportProgress();
      return undefined;
    }
    const { file } = this.validRootFiles.includes(fileIdentifier)
      ? await this.getRootFile(fileIdentifier)
      : await this.getExternalFile(fileIdentifier, 1);
    return file?.name;
  }

  async isBookPresentAndUpToDate(referenceFilename: string | undefined) {
    if (!referenceFilename) {
      BaseStorageHandler.reportProgress();
      return false;
    }
    const { file } = await this.getExternalFile('bookdata_', 1);
    if (!file) return false;
    const { lastBookModified, lastBookOpen } =
      BaseStorageHandler.getBookMetadata(referenceFilename);
    const { lastBookModified: existingBookModified, lastBookOpen: existingBookOpen } =
      BaseStorageHandler.getBookMetadata(file.name);
    return !!(
      existingBookModified &&
      lastBookModified &&
      existingBookModified >= lastBookModified &&
      (existingBookOpen || 0) >= (lastBookOpen || 0)
    );
  }

  async isProgressPresentAndUpToDate(referenceFilename: string | undefined) {
    if (!referenceFilename) {
      BaseStorageHandler.reportProgress();
      return false;
    }
    const { file } = await this.getExternalFile('progress_', 1);
    return BaseStorageHandler.checkIsPresentAndUpToDate(
      BaseStorageHandler.getProgressMetadata,
      'lastBookmarkModified',
      referenceFilename,
      file?.name
    );
  }

  async areStatisticsPresentAndUpToDate(referenceFilename: string | undefined) {
    if (!referenceFilename) {
      BaseStorageHandler.reportProgress();
      return false;
    }
    const { file } = await this.getExternalFile('statistics_', 1);
    return BaseStorageHandler.checkIsPresentAndUpToDate(
      BaseStorageHandler.getStatisticsMetadata,
      'lastStatisticModified',
      referenceFilename,
      file?.name
    );
  }

  async areReadingGoalsPresentAndUpToDate(referenceFilename: string | undefined) {
    if (!referenceFilename) {
      BaseStorageHandler.reportProgress();
      return false;
    }
    const { file } = await this.getRootFile(BaseStorageHandler.readingGoalsFilePrefix);
    return BaseStorageHandler.checkIsPresentAndUpToDate(
      BaseStorageHandler.getReadingGoalsMetadata,
      'lastGoalModified',
      referenceFilename,
      file?.name
    );
  }

  async isAudioBookPresentAndUpToDate(referenceFilename: string | undefined) {
    if (!referenceFilename) {
      BaseStorageHandler.reportProgress();
      return false;
    }
    const { file } = await this.getExternalFile(FilePrefix.AUDIO_BOOK, 1);
    return BaseStorageHandler.checkIsPresentAndUpToDate<BooksDbAudioBook>(
      BaseStorageHandler.getAudioBookMetadata,
      'lastAudioBookModified',
      referenceFilename,
      file?.name
    );
  }

  async isSubtitleDataPresentAndUpToDate(referenceFilename: string | undefined) {
    if (!referenceFilename) {
      BaseStorageHandler.reportProgress();
      return false;
    }
    const { file } = await this.getExternalFile(FilePrefix.SUBTITLE, 1);
    return BaseStorageHandler.checkIsPresentAndUpToDate<BooksDbSubtitleData>(
      BaseStorageHandler.getSubtitleDataMetadata,
      'lastSubtitleDataModified',
      referenceFilename,
      file?.name
    );
  }

  async areHighlightsPresentAndUpToDate(referenceFilename: string | undefined) {
    if (!referenceFilename) {
      BaseStorageHandler.reportProgress();
      return false;
    }
    const { file } = await this.getExternalFile(FilePrefix.HIGHLIGHT, 1);
    return BaseStorageHandler.checkIsPresentAndUpToDate(
      BaseStorageHandler.getHighlightsMetadata,
      'lastHighlightModified',
      referenceFilename,
      file?.name
    );
  }

  async getBook(onProgress?: (done: number, total: number) => void) {
    const { file } = await this.getExternalFile('bookdata_', this.isForBrowser ? 0.4 : 0.8);
    if (!file) return undefined;
    // Streamed: this is the one read that can be gigabytes (a comic archive
    // holds every page image), and materialising it whole is what black-screened
    // the reader. Everything else here is small enough for readFile.
    const bookBlob = await readFileAsBlob(file.path, this.baseDir);
    const bookFile = new File([bookBlob], file.name);
    return this.isForBrowser
      ? this.extractBookData(bookFile, bookFile.name, 0.6, onProgress)
      : bookFile;
  }

  async getProgress() {
    const { file } = await this.getExternalFile('progress_', this.isForBrowser ? 0.6 : 0.8);
    if (!file) return undefined;
    const bytes = await readFile(file.path, { baseDir: this.baseDir });
    if (this.isForBrowser) {
      const text = new TextDecoder().decode(bytes);
      BaseStorageHandler.reportProgress(0.4);
      return JSON.parse(text);
    }
    return fileFromBytes(bytes, file.name);
  }

  async getStatistics() {
    const { file } = await this.getExternalFile('statistics_', 0.6);
    if (!file) return { statistics: undefined, lastStatisticModified: 0 };
    const bytes = await readFile(file.path, { baseDir: this.baseDir });
    const statistics = JSON.parse(new TextDecoder().decode(bytes));
    BaseStorageHandler.reportProgress(0.4);
    return {
      statistics,
      lastStatisticModified: BaseStorageHandler.getStatisticsMetadata(file.name)
        .lastStatisticModified
    };
  }

  async getCover() {
    if (this.currentContext.imagePath instanceof Blob) {
      BaseStorageHandler.reportProgress();
      return this.currentContext.imagePath;
    }
    const { file } = await this.getExternalFile('cover_', 0.8);
    if (!file) return undefined;
    const bytes = await readFile(file.path, { baseDir: this.baseDir });
    return new Blob([new Uint8Array(bytes)], {
      type: BaseStorageHandler.getImageMimeTypeFromExtension(file.name)
    });
  }

  async getReadingGoals() {
    const { file } = await this.getRootFile(BaseStorageHandler.readingGoalsFilePrefix, 0.6);
    if (!file) return { readingGoals: undefined, lastGoalModified: 0 };
    const bytes = await readFile(file.path, { baseDir: this.baseDir });
    const readingGoals = JSON.parse(new TextDecoder().decode(bytes));
    BaseStorageHandler.reportProgress(0.4);
    return {
      readingGoals,
      lastGoalModified: BaseStorageHandler.getReadingGoalsMetadata(file.name).lastGoalModified
    };
  }

  async getAudioBook() {
    const { file } = await this.getExternalFile(
      FilePrefix.AUDIO_BOOK,
      this.isForBrowser ? 0.6 : 0.8
    );
    if (!file) return undefined;
    const bytes = await readFile(file.path, { baseDir: this.baseDir });
    if (this.isForBrowser) {
      const audioBook = JSON.parse(new TextDecoder().decode(bytes));
      BaseStorageHandler.reportProgress(0.4);
      return audioBook;
    }
    return fileFromBytes(bytes, file.name);
  }

  async getSubtitleData() {
    const { file } = await this.getExternalFile(FilePrefix.SUBTITLE, this.isForBrowser ? 0.6 : 0.8);
    if (!file) return undefined;
    const bytes = await readFile(file.path, { baseDir: this.baseDir });
    if (this.isForBrowser) {
      const subtitleData = JSON.parse(new TextDecoder().decode(bytes));
      BaseStorageHandler.reportProgress(0.4);
      return subtitleData;
    }
    return fileFromBytes(bytes, file.name);
  }

  async getHighlightData() {
    const { file } = await this.getExternalFile(FilePrefix.HIGHLIGHT, 0.6);
    if (!file) return { highlights: undefined, lastHighlightModified: 0 };
    const bytes = await readFile(file.path, { baseDir: this.baseDir });
    const highlights = JSON.parse(new TextDecoder().decode(bytes));
    BaseStorageHandler.reportProgress(0.4);
    return {
      highlights,
      lastHighlightModified: BaseStorageHandler.getHighlightsMetadata(file.name).lastHighlightModified
    };
  }

  async saveBook(data: Omit<BooksDbBookData, 'id'> | File, skipTimestampFallback = true) {
    const isFile = data instanceof File;
    const { file, files, dirPath } = await this.getExternalFile('bookdata_', 0.2);
    const filename = BaseStorageHandler.getBookFileName(
      data,
      file && skipTimestampFallback ? '' : file?.name
    );
    const { characters, lastBookModified, lastBookOpen, originalFormat } =
      BaseStorageHandler.getBookMetadata(filename);

    if (file && this.saveBehavior === ReplicationSaveBehavior.NewOnly) {
      const { lastBookModified: existingBookModified, lastBookOpen: existingBookOpen } =
        BaseStorageHandler.getBookMetadata(file.name);
      if (
        existingBookModified &&
        lastBookModified &&
        existingBookModified >= lastBookModified &&
        (existingBookOpen || 0) >= (lastBookOpen || 0)
      ) {
        return BaseStorageHandler.stableIdFromTitle(this.currentContext.title);
      }
    }

    // Handed over as a Blob, never materialised. `new Uint8Array(await
    // blob.arrayBuffer())` asks for one contiguous allocation the size of the
    // whole book: a 991 MB / 185-page comic took the WebView renderer down
    // right here, and because the Tauri host process survives, the reader just
    // sees the window turn black with no error. writeBlobChunked writes it in
    // slices.
    let bookBytes: Blob;
    if (isFile) {
      bookBytes = data;
      BaseStorageHandler.reportProgress(0.2);
    } else {
      bookBytes = await this.zipBookData(data, 0.4);
    }

    await this.writeFileTo(dirPath, filename, bookBytes, files, file, isFile ? 0.6 : 0.4);
    this.addBookCard(this.currentContext.title, {
      characters,
      lastBookModified,
      lastBookOpen,
      ...(originalFormat ? { originalFormat } : {})
    });
    // Must be the same id `addBookCard` gives the library card — anything
    // keyed on the returned id (folder assignments) has to line up with what
    // the grid shows. Books live as files here, so there is no IDB row and no
    // autoincrement id to hand back; this used to return a constant 0, which
    // was harmless only because the single caller discarded it.
    return BaseStorageHandler.stableIdFromTitle(this.currentContext.title);
  }

  async saveProgress(data: BooksDbBookmarkData | File) {
    const filename = BaseStorageHandler.getProgressFileName(data);
    const { lastBookmarkModified, progress } = BaseStorageHandler.getProgressMetadata(filename);
    const { file, files, dirPath } = await this.getExternalFile('progress_');

    const bytes =
      data instanceof File
        ? new Uint8Array(await data.arrayBuffer())
        : new TextEncoder().encode(JSON.stringify(data));

    await this.writeFileTo(dirPath, filename, bytes, files, file, 0.6);
    this.addBookCard(this.currentContext.title, { lastBookmarkModified, progress });
  }

  async saveStatistics(statistics: BooksDbStatistic[], lastStatisticModified: number) {
    const isMerge = this.statisticsMergeMode === MergeMode.MERGE;
    const { file, files, dirPath } = await this.getExternalFile('statistics_');

    let statisticsToStore: BooksDbStatistic[] = statistics;
    let newStatisticModified = lastStatisticModified;

    if (isMerge) {
      let existingData: BooksDbStatistic[] = [];
      if (file) {
        const bytes = await readFile(file.path, { baseDir: this.baseDir });
        existingData = JSON.parse(new TextDecoder().decode(bytes));
      }
      statisticsToStore = mergeStatistics(
        statistics,
        existingData,
        this.saveBehavior === ReplicationSaveBehavior.NewOnly
      );
    }

    ({ statisticsToStore, newStatisticModified } = updateStatisticToStore(
      statisticsToStore,
      newStatisticModified
    ));

    const filename = BaseStorageHandler.getStatisticsFileName(
      statisticsToStore,
      newStatisticModified
    );
    await this.writeFileTo(
      dirPath,
      filename,
      new TextEncoder().encode(JSON.stringify(statisticsToStore)),
      files,
      file,
      0.6
    );
    this.addBookCard(this.currentContext.title, {});
  }

  async saveCover(data: Blob | undefined) {
    if (!data) {
      BaseStorageHandler.reportProgress();
      return;
    }
    const { file, files, dirPath } = await this.getExternalFile('cover_');
    if (!file) {
      const filename = await BaseStorageHandler.getCoverFileName(data);
      const bytes = new Uint8Array(await data.arrayBuffer());
      await this.writeFileTo(dirPath, filename, bytes, files, undefined, 0.6);
    }
    if (this.titleToBookCard.has(this.currentContext.title)) {
      this.addBookCard(this.currentContext.title, { imagePath: data });
    }
  }

  async saveReadingGoals(readingGoals: BooksDbReadingGoal[], lastGoalModified: number) {
    const isMerge = this.readingGoalsMergeMode === MergeMode.MERGE;
    const { file } = await this.getRootFile(BaseStorageHandler.readingGoalsFilePrefix, 0.4);

    let readingGoalsToStore: BooksDbReadingGoal[] = readingGoals;
    let newReadingGoalModified = lastGoalModified;

    if (isMerge) {
      let existingData: BooksDbReadingGoal[] = [];
      if (file) {
        const bytes = await readFile(file.path, { baseDir: this.baseDir });
        existingData = JSON.parse(new TextDecoder().decode(bytes));
      }
      ({ readingGoalsToStore, newReadingGoalModified } = mergeReadingGoals(
        readingGoals,
        existingData,
        this.saveBehavior === ReplicationSaveBehavior.NewOnly,
        lastGoalModified
      ));
    }

    readingGoalsToStore.sort(readingGoalSortFunction);
    const filename = BaseStorageHandler.getReadingGoalsFileName(newReadingGoalModified);
    await this.writeFileTo(
      this.rootDir,
      filename,
      new TextEncoder().encode(JSON.stringify(readingGoalsToStore)),
      [],
      file,
      0.6,
      BaseStorageHandler.readingGoalsFilePrefix
    );
  }

  async saveAudioBook(data: BooksDbAudioBook | File) {
    const filename = BaseStorageHandler.getAudioBookFileName(data);
    const { file, files, dirPath } = await this.getExternalFile(FilePrefix.AUDIO_BOOK);
    const bytes =
      data instanceof File
        ? new Uint8Array(await data.arrayBuffer())
        : new TextEncoder().encode(JSON.stringify(data));
    await this.writeFileTo(dirPath, filename, bytes, files, file, 0.6);
  }

  async saveSubtitleData(data: BooksDbSubtitleData | File) {
    const filename = BaseStorageHandler.getSubtitleDataFileName(data);
    const { file, files, dirPath } = await this.getExternalFile(FilePrefix.SUBTITLE);
    const bytes =
      data instanceof File
        ? new Uint8Array(await data.arrayBuffer())
        : new TextEncoder().encode(JSON.stringify(data));
    await this.writeFileTo(dirPath, filename, bytes, files, file, 0.6);
  }

  async saveHighlightData(data: BooksDbHighlight[] | File, lastHighlightModified: number) {
    const filename = BaseStorageHandler.getHighlightsFileName(data, lastHighlightModified);
    const { file, files, dirPath } = await this.getExternalFile(FilePrefix.HIGHLIGHT);
    const bytes =
      data instanceof File
        ? new Uint8Array(await data.arrayBuffer())
        : new TextEncoder().encode(JSON.stringify(data));
    await this.writeFileTo(dirPath, filename, bytes, files, file, 0.6);
  }

  async deleteBookData(booksToDelete: string[], cancelSignal: AbortSignal) {
    await this.ensureRoot();
    const deleted: number[] = [];
    const deletionLimiter = pLimit(1);
    const deleteTasks: Promise<void>[] = [];
    let error = '';

    replicationProgress$.next({ progressBase: 1, maxProgress: booksToDelete.length });

    booksToDelete.forEach((bookToDelete) =>
      deleteTasks.push(
        deletionLimiter(async () => {
          try {
            throwIfAborted(cancelSignal);
            const sanitized = BaseStorageHandler.sanitizeForFilename(bookToDelete);
            const bookDir = joinPath(this.rootDir, sanitized);
            await remove(bookDir, { baseDir: this.baseDir, recursive: true });

            const deletedId = this.titleToBookCard.get(bookToDelete)?.id;
            if (deletedId) deleted.push(deletedId);

            this.titleToFiles.delete(bookToDelete);
            this.titleToBookCard.delete(bookToDelete);
            database.dataListChanged$.next(this);
            BaseStorageHandler.reportProgress();
          } catch (err) {
            error = handleErrorDuringReplication(err, `Error deleting ${bookToDelete}: `, [
              deletionLimiter
            ]);
          }
        })
      )
    );

    await Promise.all(deleteTasks).catch(() => {});
    return { error, deleted };
  }

  // --- helpers ---

  private async ensureRoot(): Promise<void> {
    if (this.rootReady) return;
    const present = await exists(this.rootDir, { baseDir: this.baseDir });
    if (!present) {
      await mkdir(this.rootDir, { baseDir: this.baseDir, recursive: true });
    }
    this.rootReady = true;
  }

  private async setTitleData(directoryNames: string[]) {
    const listLimiter = pLimit(1);
    const tasks: Promise<void>[] = [];

    directoryNames.forEach((dirName) =>
      tasks.push(
        listLimiter(async () => {
          try {
            const bookDirPath = joinPath(this.rootDir, dirName);
            const entries = await readDir(bookDirPath, { baseDir: this.baseDir });
            const files: FileEntry[] = entries
              .filter((e) => e.isFile)
              .map((e) => ({ name: e.name as string, path: joinPath(bookDirPath, e.name as string) }));

            if (!files.length) return;

            const title = BaseStorageHandler.desanitizeFilename(dirName);
            const bookCard: BookCardProps = {
              id: BaseStorageHandler.stableIdFromTitle(title),
              title,
              imagePath: '',
              characters: 0,
              lastBookModified: 0,
              lastBookOpen: 0,
              progress: 0,
              lastBookmarkModified: 0,
              isPlaceholder: false
            };

            for (const file of files) {
              if (file.name.startsWith('bookdata_')) {
                const m = BaseStorageHandler.getBookMetadata(file.name);
                bookCard.characters = m.characters;
                bookCard.lastBookModified = m.lastBookModified;
                bookCard.lastBookOpen = m.lastBookOpen;
                if (m.originalFormat) bookCard.originalFormat = m.originalFormat;
              } else if (file.name.startsWith('progress_')) {
                const m = BaseStorageHandler.getProgressMetadata(file.name);
                bookCard.lastBookmarkModified = m.lastBookmarkModified;
                bookCard.progress = m.progress;
              } else if (file.name.startsWith('cover_')) {
                const bytes = await readFile(file.path, { baseDir: this.baseDir });
                bookCard.imagePath = new Blob([new Uint8Array(bytes)], {
                  type: BaseStorageHandler.getImageMimeTypeFromExtension(file.name)
                });
              }
            }

            this.titleToFiles.set(bookCard.title, files);
            this.titleToBookCard.set(bookCard.title, bookCard);
          } catch (err) {
            listLimiter.clearQueue();
            throw err;
          }
        })
      )
    );

    await Promise.all(tasks).catch((err) => {
      this.clearData();
      throw err;
    });
  }

  private async getExternalFile(fileIdentifier: string, progressBase = 0.4) {
    const progressPerStep = progressBase / 2;
    await this.ensureRoot();
    BaseStorageHandler.reportProgress(progressPerStep);

    const files = await this.getExternalFiles();
    const file = files.find((e) => e.name.startsWith(fileIdentifier));
    const dirPath = joinPath(this.rootDir, this.sanitizedTitle);
    BaseStorageHandler.reportProgress(progressPerStep);
    return { file, files, dirPath };
  }

  private async getRootFile(fileIdentifier: string, progressBase = 1) {
    const progressPerStep = progressBase / 2;
    await this.ensureRoot();
    BaseStorageHandler.reportProgress(progressPerStep);
    await this.setRootFiles();
    return { file: this.rootFileEntries.get(fileIdentifier) };
  }

  private async getExternalFiles(): Promise<FileEntry[]> {
    if (
      (!this.cacheStorageData || !this.dataListFetched) &&
      !this.titleToFiles.has(this.currentContext.title)
    ) {
      const bookDirPath = joinPath(this.rootDir, this.sanitizedTitle);
      if (await exists(bookDirPath, { baseDir: this.baseDir })) {
        await this.setTitleData([this.sanitizedTitle]);
      }
    }
    return this.titleToFiles.get(this.currentContext.title) || [];
  }

  private async setRootFiles() {
    if ((!this.cacheStorageData || !this.rootFileListFetched) && !this.rootFiles.size) {
      const entries = await readDir(this.rootDir, { baseDir: this.baseDir });
      const files = entries
        .filter((e) => e.isFile)
        .map((e) => ({ name: e.name as string, path: joinPath(this.rootDir, e.name as string) }));

      for (const f of files) {
        for (const validPrefix of this.validRootFiles) {
          if (f.name.startsWith(validPrefix)) {
            this.rootFileEntries.set(validPrefix, f);
          }
        }
      }
      this.rootFileListFetched = true;
    }
  }

  private async writeFileTo(
    dirPath: string,
    filename: string,
    data: Uint8Array | Blob,
    files: FileEntry[],
    file: FileEntry | undefined,
    progressBase = 0.4,
    rootFilePrefix?: string
  ) {
    const progressPerStep = progressBase / 2;
    const targetDir = rootFilePrefix
      ? this.rootDir
      : (() => {
          // Ensure the per-book directory exists
          return dirPath;
        })();

    if (!rootFilePrefix) {
      const dirExists = await exists(targetDir, { baseDir: this.baseDir });
      if (!dirExists) await mkdir(targetDir, { baseDir: this.baseDir, recursive: true });
    }

    const newPath = joinPath(targetDir, filename);
    if (data instanceof Blob) {
      // Spends this step's budget across the chunks instead of after them.
      await writeBlobChunked(newPath, data, this.baseDir, progressPerStep);
    } else {
      await writeFile(newPath, data, { baseDir: this.baseDir });
      BaseStorageHandler.reportProgress(progressPerStep);
    }

    // Remove every sibling sharing this prefix, not just the one we read at
    // the start. Everything downstream does `files.find(startsWith(prefix))`
    // and takes whatever the directory listing yields first — which for
    // `bookdata_` is not the newest, since the variable-width character count
    // sits ahead of the timestamp. So a single removal that failed earlier
    // (locked by antivirus, a sync client, an open handle) would silently
    // roll the book or its progress back to the older file on the next
    // launch. Sweeping the prefix makes the write self-healing.
    for (const stale of staleSiblings(files, filename, newPath)) {
      try {
        await remove(stale.path, { baseDir: this.baseDir });
      } catch {
        // Best effort: the new file is already written and is the one kept in
        // `titleToFiles`, so this session stays correct either way. The next
        // successful write sweeps whatever is left over.
      }
    }

    const newEntry: FileEntry = { name: filename, path: newPath };

    if (rootFilePrefix) {
      this.rootFileEntries.set(rootFilePrefix, newEntry);
    } else {
      const updated = files.filter((e) => e.name !== (file?.name ?? '') && e.name !== filename);
      updated.push(newEntry);
      this.titleToFiles.set(this.currentContext.title, updated);
    }
    BaseStorageHandler.reportProgress(progressPerStep);
  }
}
