/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { BookCardProps } from '$lib/components/book-card/book-card-props';
import { asBookCardId, type BookCardId } from '$lib/data/book-id';
import {
  currentDbVersion,
  type BooksDbBookData,
  type BooksDbBookmarkData,
  type BooksDbStatistic,
  type BooksDbReadingGoal,
  type BooksDbAudioBook,
  type BooksDbSubtitleData,
  type BooksDbHighlight
} from '$lib/data/database/books-db/versions/books-db';
import type { Section } from '$lib/data/database/books-db/versions/v4/books-db-v4';
import { storageRootName } from '$lib/data/env';
import { MergeMode } from '$lib/data/merge-mode';
import { InternalStorageSources, type StorageKey } from '$lib/data/storage/storage-types';
import { exporterVersion } from '$lib/functions/replication/replicator';
import { throwIfAborted } from '$lib/functions/replication/replication-error';
import { ReplicationSaveBehavior } from '$lib/functions/replication/replication-options';
import {
  replicationProgress$,
  type ReplicationContext,
  type ReplicationDeleteResult
} from '$lib/functions/replication/replication-progress';
import pLimit from 'p-limit';
import {
  BlobReader,
  BlobWriter,
  TextReader,
  TextWriter,
  ZipReader,
  ZipWriter,
  type Entry
} from '@zip.js/zip.js';

export enum FilePrefix {
  AUDIO_BOOK = 'audioBook_',
  SUBTITLE = 'subtitles_',
  HIGHLIGHT = 'highlights_'
}

export interface ExternalFile {
  id: string;
  name: string;
}

export abstract class BaseStorageHandler {
  abstract updateSettings(
    window: Window,
    isForBrowser: boolean,
    saveBehavior: string,
    statisticsMergeMode: MergeMode,
    readingGoalsMergeMode: MergeMode,
    cacheStorageData: boolean,
    askForStorageUnlock: boolean,
    storageSourceName: string
  ): void;

  abstract getBookList(): Promise<BookCardProps[]>;

  abstract clearData(clearAll?: boolean): void;

  abstract prepareBookForReading(): Promise<number>;

  abstract updateLastRead(book: BooksDbBookData): Promise<void>;

  abstract getFilenameForRecentCheck(fileIdentifier: string): Promise<string | undefined>;

  abstract isBookPresentAndUpToDate(referenceFilename: string | undefined): Promise<boolean>;

  abstract isProgressPresentAndUpToDate(referenceFilename: string | undefined): Promise<boolean>;

  abstract areStatisticsPresentAndUpToDate(referenceFilename: string | undefined): Promise<boolean>;

  abstract areReadingGoalsPresentAndUpToDate(
    referenceFilename: string | undefined
  ): Promise<boolean>;

  abstract isAudioBookPresentAndUpToDate(referenceFilename: string | undefined): Promise<boolean>;

  abstract isSubtitleDataPresentAndUpToDate(
    referenceFilename: string | undefined
  ): Promise<boolean>;

  abstract areHighlightsPresentAndUpToDate(
    referenceFilename: string | undefined
  ): Promise<boolean>;

  abstract getBook(
    onProgress?: (done: number, total: number) => void
  ): Promise<Omit<BooksDbBookData, 'id'> | File | undefined>;

  abstract getProgress(): Promise<BooksDbBookmarkData | File | undefined>;

  abstract getStatistics(): Promise<{
    statistics: BooksDbStatistic[] | undefined;
    lastStatisticModified: number;
  }>;

  abstract getCover(): Promise<Blob | undefined>;

  abstract getReadingGoals(): Promise<{
    readingGoals: BooksDbReadingGoal[] | undefined;
    lastGoalModified: number;
  }>;

  abstract getAudioBook(): Promise<BooksDbAudioBook | File | undefined>;

  abstract getSubtitleData(): Promise<BooksDbSubtitleData | File | undefined>;

  abstract getHighlightData(): Promise<{
    highlights: BooksDbHighlight[] | undefined;
    lastHighlightModified: number;
  }>;

  /** Returns the id the library card for this book carries — see book-id.ts.
   * NOT necessarily the IDB row id: external file storage has no IDB row and
   * derives the id from the title. Left as a plain `number` because branding
   * it drags every handler, the factory and the reader route along for no
   * extra safety; the single consumer tags it with `asBookCardId`. */
  abstract saveBook(
    data: Omit<BooksDbBookData, 'id'> | File,
    skipTimestampFallback?: boolean,
    removeStorageContext?: boolean
  ): Promise<number>;

  abstract saveProgress(data: BooksDbBookmarkData | File): Promise<void>;

  abstract saveStatistics(data: BooksDbStatistic[], lastStatisticModified: number): Promise<void>;

  abstract saveCover(data: Blob | undefined): Promise<void>;

  abstract saveReadingGoals(data: BooksDbReadingGoal[], lastGoalModified: number): Promise<void>;

  abstract saveAudioBook(data: BooksDbAudioBook | File): Promise<void>;

  abstract saveSubtitleData(data: BooksDbSubtitleData | File): Promise<void>;

  abstract saveHighlightData(
    data: BooksDbHighlight[] | File,
    lastHighlightModified: number
  ): Promise<void>;

  abstract deleteBookData(
    booksToDelete: string[],
    cancelSignal: AbortSignal
  ): Promise<ReplicationDeleteResult>;

  static rootName = storageRootName;

  static readingGoalsFilePrefix = 'ttu-user-goals_';

  storageType: StorageKey;

  protected window: Window;

  protected storageSourceName: string = InternalStorageSources.INTERNAL_DEFAULT;

  protected isForBrowser = false;

  protected cacheStorageData = false;

  protected saveBehavior = ReplicationSaveBehavior.NewOnly;

  protected statisticsMergeMode = MergeMode.MERGE;

  protected readingGoalsMergeMode = MergeMode.MERGE;

  protected askForStorageUnlock = true;

  protected currentContext: ReplicationContext = { title: '' };

  protected cancelSignal: AbortSignal | undefined;

  protected currentLastProgressValue = 0;

  protected currentProgressBase = 0;

  protected sanitizedTitle = '';

  protected dataListFetched = false;

  protected rootFileListFetched = false;

  protected titleToBookCard = new Map<string, BookCardProps>();

  protected rootFiles = new Map<string, ExternalFile>();

  protected validRootFiles = [BaseStorageHandler.readingGoalsFilePrefix];

  constructor(window: Window, storageType: StorageKey) {
    this.window = window;
    this.storageType = storageType;
  }

  static getBookCharacters(characterAmount: number, sections: Section[]) {
    if (characterAmount) {
      return characterAmount;
    }

    const lastSection = [...sections]
      .reverse()
      .find((section) => section.startCharacter !== undefined && section.characters !== undefined);

    let characters = 0;

    if (lastSection?.startCharacter && lastSection.characters) {
      characters = lastSection.startCharacter + lastSection.characters;
    }

    return characters;
  }

  static reportProgress(progressToAdd = 1) {
    replicationProgress$.next({ progressToAdd });
  }

  static completeStep() {
    replicationProgress$.next({ completeStep: true });
  }

  isCacheDisabled() {
    return !this.cacheStorageData;
  }

  getCurrentStorageSource() {
    return this.storageSourceName;
  }

  startContext(context: ReplicationContext, cancelSignal?: AbortSignal) {
    this.currentContext = context;
    this.cancelSignal = cancelSignal;
    this.currentLastProgressValue = 0;
    this.currentProgressBase = 0;
    this.sanitizedTitle = BaseStorageHandler.sanitizeForFilename(this.currentContext.title);
  }

  static getStatisticsMetadata(filename: string) {
    const parts = filename.split('_').map((part) => part.replace(/\.json$/, ''));

    return {
      exporterVersion: +parts[1],
      dbVersion: +parts[2],
      lastStatisticModified: +parts[3],
      charactersRead: +parts[4],
      readingTime: +parts[5],
      minReadingSpeed: +parts[6],
      altMinReadingSpeed: +parts[7],
      lastReadingSpeed: +parts[8],
      maxReadingSpeed: +parts[9],
      averageReadingTime: +parts[10],
      averageWeightedRedingTime: +parts[11],
      averageCharactersRead: +parts[12],
      averageWeightedCharatersRead: +parts[13],
      averageReadingSpeed: +parts[14],
      averageWeightedReadingSpeed: +parts[15],
      finishDate: parts[16] || 'na'
    };
  }

  static getStatisticsFileName(statistics: BooksDbStatistic[], lastStatisticModified: number) {
    let readingTime = 0;
    let charactersRead = 0;
    let minReadingSpeed = 0;
    let altMinReadingSpeed = 0;
    let maxReadingSpeed = 0;
    let weightedSum = 0;
    let validReadingDays = 0;
    let finishDate = 'na';

    for (let index = 0, { length } = statistics; index < length; index += 1) {
      const statistic = statistics[index];

      readingTime += statistic.readingTime;
      charactersRead += statistic.charactersRead;
      minReadingSpeed = minReadingSpeed
        ? Math.min(minReadingSpeed, statistic.minReadingSpeed)
        : statistic.minReadingSpeed;
      altMinReadingSpeed = altMinReadingSpeed
        ? Math.min(altMinReadingSpeed, statistic.altMinReadingSpeed)
        : statistic.altMinReadingSpeed;
      maxReadingSpeed = Math.max(maxReadingSpeed, statistic.lastReadingSpeed);
      weightedSum += statistic.readingTime * statistic.charactersRead;

      if (statistic.readingTime) {
        validReadingDays += 1;
      }

      if (statistic.completedData) {
        if (finishDate === 'na') {
          finishDate = statistic.dateKey;
        } else {
          finishDate =
            statistic.completedData.dateKey > finishDate
              ? statistic.completedData.dateKey
              : finishDate;
        }
      }
    }

    const averageReadingTime = validReadingDays ? Math.ceil(readingTime / validReadingDays) : 0;
    const averageWeightedReadingTime = charactersRead ? Math.ceil(weightedSum / charactersRead) : 0;
    const averageCharactersRead = validReadingDays
      ? Math.ceil(charactersRead / validReadingDays)
      : 0;
    const averageWeightedCharactersRead = readingTime ? Math.ceil(weightedSum / readingTime) : 0;
    const lastReadingSpeed = readingTime ? Math.ceil((3600 * charactersRead) / readingTime) : 0;
    const averageReadingSpeed = averageReadingTime
      ? Math.ceil((3600 * averageCharactersRead) / averageReadingTime)
      : 0;
    const averageWeightedReadingSpeed = averageWeightedReadingTime
      ? Math.ceil((3600 * averageWeightedCharactersRead) / averageWeightedReadingTime)
      : 0;

    return `statistics_${exporterVersion}_${currentDbVersion}_${lastStatisticModified}_${charactersRead}_${readingTime}_${minReadingSpeed}_${altMinReadingSpeed}_${lastReadingSpeed}_${maxReadingSpeed}_${averageReadingTime}_${averageWeightedReadingTime}_${averageCharactersRead}_${averageWeightedCharactersRead}_${averageReadingSpeed}_${averageWeightedReadingSpeed}_${finishDate}.json`;
  }

  static getReadingGoalsFileName(lastGoalModified: number) {
    return `${BaseStorageHandler.readingGoalsFilePrefix}${exporterVersion}_${currentDbVersion}_${lastGoalModified}.json`;
  }

  static getImageMimeTypeFromExtension(value: string) {
    const extension = value.split('.').pop()?.toLowerCase() || '';

    switch (extension) {
      case 'svg':
        return `image/svg+xml`;
      case 'png':
      case 'gif':
      case 'bmp':
      case 'webp':
        return `image/${extension}`;
      default:
        return 'image/jpeg';
    }
  }

  protected static checkIsPresentAndUpToDate<T>(
    functionToCall: (_: string) => any,
    keyToCheck: keyof T,
    referenceFilename: string,
    name?: string
  ) {
    let isPresentAndUpToDate = false;

    if (name) {
      const lastModifiedValue = functionToCall(referenceFilename)[keyToCheck];
      const existingLastModifiedValue = functionToCall(name)[keyToCheck];

      isPresentAndUpToDate = !!(
        existingLastModifiedValue &&
        lastModifiedValue &&
        existingLastModifiedValue >= lastModifiedValue
      );
    }

    BaseStorageHandler.completeStep();

    return isPresentAndUpToDate;
  }

  protected addBookCard(title: string, dataToAdd: Record<string, any>) {
    const bookCard: BookCardProps = {
      ...(this.titleToBookCard.get(title) || {
        id: BaseStorageHandler.stableIdFromTitle(title),
        title,
        imagePath: '',
        characters: 0,
        lastBookModified: 0,
        lastBookOpen: 0,
        progress: 0,
        lastBookmarkModified: 0,
        isPlaceholder: false
      }),
      ...dataToAdd
    };

    this.titleToBookCard.set(title, bookCard);
  }

  protected async zipBookData(bookdata: Omit<BooksDbBookData, 'id'>, progressBase = 1) {
    const zipWriter = new ZipWriter(new BlobWriter('application/zip'));
    const blobsToZip = [];
    const blobEntries = [...Object.entries(bookdata.blobs)];
    const staticDataToZip: Array<
      Exclude<
        keyof Omit<BooksDbBookData, 'id'>,
        | 'blobs'
        | 'hasThumb'
        | 'coverImage'
        | 'characters'
        | 'lastBookModified'
        | 'lastBookOpen'
        | 'storageSource'
      >
    > = [
      'title',
      'language',
      'styleSheet',
      'elementHtml',
      'htmlBackup',
      'sourceText',
      'sourceTextOriginal',
      'sections'
    ];
    const staticData: Record<string, string | Section[] | undefined> = {};
    const limiter = pLimit(1);
    const cover = bookdata.coverImage;
    const isBlobCover = cover instanceof Blob;
    const filesInScope = blobEntries.length + staticDataToZip.length + (isBlobCover ? 1 : 0);
    const progressPerStep = progressBase / filesInScope;

    for (let index = 0, { length } = blobEntries; index < length; index += 1) {
      blobsToZip.push(
        limiter(async () => {
          const [name, blob] = blobEntries[index];

          await this.addDataToZip(`blobs/${name}`, blob, zipWriter, progressPerStep).catch(
            (error) => {
              limiter.clearQueue();
              throw error;
            }
          );
        })
      );
    }

    await Promise.all(blobsToZip);

    if (isBlobCover) {
      await this.addDataToZip(
        `cover.${await BaseStorageHandler.determineImageExtension(cover)}`,
        cover,
        zipWriter,
        progressPerStep
      );
    }

    for (let index = 0, { length } = staticDataToZip; index < length; index += 1) {
      throwIfAborted(this.cancelSignal);

      const dataProperty = staticDataToZip[index];

      staticData[dataProperty] = bookdata[dataProperty];
    }

    if (Object.keys(staticData).length) {
      await this.addDataToZip(
        'staticdata.json',
        JSON.stringify(staticData),
        zipWriter,
        progressPerStep
      );
    }

    const finalZip = await zipWriter.close();

    return finalZip;
  }

  protected async addDataToZip(
    name: string,
    data: string | Blob,
    writer: ZipWriter<Blob> | undefined,
    progressBase = 1
  ) {
    throwIfAborted(this.cancelSignal);

    const zipWriter = writer || new ZipWriter(new BlobWriter('application/zip'));

    this.currentLastProgressValue = 0;
    this.currentProgressBase = progressBase;

    if (data instanceof Blob) {
      await zipWriter.add(name, new BlobReader(data), {
        // Everything reaching here as a Blob is already-compressed media —
        // page images and covers. Deflating them buys ~nothing and costs
        // everything: a 991 MB / 185-page CBR spent 70 seconds in deflate and
        // then took the WebView renderer down with it, which the reader sees
        // as the window going black (the Tauri host survives, so there is not
        // even a crash dialog). Stored, the same book zips in 9.6 seconds with
        // the JS heap flat at ~59 MB. Existing archives are unaffected: a zip
        // reader does not care which method each entry used.
        level: 0,
        onprogress: (...args) => this.reportFunction(...args)
      });
    } else if (data) {
      await zipWriter.add(name, new TextReader(data), {
        onprogress: (...args) => this.reportFunction(...args)
      });
    }

    return zipWriter;
  }

  protected reportFunction(progress: number, total: number) {
    if (this.currentProgressBase) {
      const newProgress = progress / total;
      const progressDelta = newProgress - this.currentLastProgressValue;

      this.currentLastProgressValue = newProgress;

      BaseStorageHandler.reportProgress(progressDelta * this.currentProgressBase);
    }
  }

  protected async readFromZip(
    writer: BlobWriter,
    errorForNoRead: string,
    retrievedData: Entry,
    progressBase: number
  ): Promise<Blob>;
  protected async readFromZip(
    writer: TextWriter,
    errorForNoRead: string,
    retrievedData: Entry,
    progressBase: number
  ): Promise<string>;
  protected async readFromZip(
    writer: BlobWriter | TextWriter,
    errorForNoRead: string,
    retrievedData: Entry,
    progressBase = 1
  ) {
    this.currentLastProgressValue = 0;
    this.currentProgressBase = progressBase;

    const zipData =
      writer instanceof BlobWriter
        ? await retrievedData.getData?.(writer, {
            onprogress: (...args) => this.reportFunction(...args)
          })
        : await retrievedData.getData?.(writer, {
            onprogress: (...args) => this.reportFunction(...args)
          });

    if (!zipData) {
      throw new Error(errorForNoRead);
    }

    return zipData;
  }

  protected async extractBookData(
    book: Blob,
    filename: string,
    progressBase = 1,
    onProgress?: (done: number, total: number) => void
  ) {
    const bookreader = new ZipReader(new BlobReader(book));
    const bookDataEntries = await bookreader.getEntries();

    if (!bookDataEntries.length) {
      BaseStorageHandler.reportProgress(progressBase);

      return undefined;
    }

    const bookObject: Omit<BooksDbBookData, 'id'> = {
      title: '',
      styleSheet: '',
      elementHtml: '',
      blobs: {} as Record<string, Blob>,
      coverImage: '',
      hasThumb: true,
      characters: 0,
      sections: [],
      lastBookModified: 0,
      lastBookOpen: 0
    };

    const bookObjectTransforms = [];
    const limiter = pLimit(1);
    const progressPerStep = progressBase / bookDataEntries.length;

    for (let index = 0, { length } = bookDataEntries; index < length; index += 1) {
      bookObjectTransforms.push(
        limiter(async () => {
          try {
            throwIfAborted(this.cancelSignal);

            const entry = bookDataEntries[index];

            if (entry.filename === 'staticdata.json') {
              const staticData = JSON.parse(
                await this.readFromZip(
                  new TextWriter(),
                  '无法读取静态数据',
                  entry,
                  progressPerStep
                )
              ) as Omit<
                BooksDbBookData,
                | 'id'
                | 'blobs'
                | 'hasThumb'
                | 'coverImage'
                | 'lastBookModified'
                | 'lastBookOpen'
                | 'storageSource'
              >;

              if (!staticData.elementHtml) {
                throw new Error(`Invalid bookdata - empty element html`);
              }

              const { characters, lastBookModified, lastBookOpen, originalFormat } =
                BaseStorageHandler.getBookMetadata(filename);

              // The file name is the only place it is kept, and saving the book
              // again (every open does) names the file after this object.
              if (originalFormat) {
                bookObject.originalFormat = originalFormat;
              }
              bookObject.title = staticData.title;
              bookObject.elementHtml = staticData.elementHtml;
              bookObject.styleSheet = staticData.styleSheet || '';
              bookObject.sections = staticData.sections || [];
              bookObject.characters = BaseStorageHandler.getBookCharacters(
                characters || 0,
                bookObject.sections
              );
              bookObject.lastBookModified = lastBookModified;
              bookObject.lastBookOpen = lastBookOpen;

              // Absent from books written before this field was persisted;
              // the reader falls back to guessing from the text.
              if (staticData.language) {
                bookObject.language = staticData.language;
              }
              if (staticData.htmlBackup) {
                bookObject.htmlBackup = staticData.htmlBackup;
              }
              if (typeof staticData.sourceText === 'string') {
                bookObject.sourceText = staticData.sourceText;
              }
              if (typeof staticData.sourceTextOriginal === 'string') {
                bookObject.sourceTextOriginal = staticData.sourceTextOriginal;
              }
            } else if (entry.filename.startsWith('blobs/')) {
              const imagePath = entry.filename.replace('blobs/', '');
              const existingBlobEntries = bookObject.blobs || {};

              existingBlobEntries[imagePath] = await this.readFromZip(
                new BlobWriter(BaseStorageHandler.getImageMimeTypeFromExtension(imagePath)),
                '无法读取 blob 数据',
                entry,
                progressPerStep
              );
              bookObject.blobs = existingBlobEntries;
            } else if (entry.filename.startsWith('cover.')) {
              bookObject.coverImage = await this.readFromZip(
                new BlobWriter(BaseStorageHandler.getImageMimeTypeFromExtension(entry.filename)),
                '无法读取封面数据',
                entry,
                progressPerStep
              );
            }

            // Surface per-entry progress so the reader can show how far the
            // storage pull is (big-book bookdata zips hold hundreds of page
            // blobs; without this the progress bar sits at "storage-pull 10%"
            // for tens of seconds looking frozen).
            onProgress?.(index + 1, bookDataEntries.length);
          } catch (error) {
            limiter.clearQueue();
            throw error;
          }
        })
      );
    }

    await Promise.all(bookObjectTransforms);

    return bookObject;
  }

  protected async extractAsJSON(entry: Entry, errorMessage: string, progressBase = 0.9) {
    if (!entry) {
      return undefined;
    }

    const jsonData = JSON.parse(
      await this.readFromZip(new TextWriter(), errorMessage, entry, progressBase)
    );

    return jsonData;
  }

  protected setRootFile(filename: string, file: ExternalFile) {
    for (let index = 0, { length } = this.validRootFiles; index < length; index += 1) {
      const validRootFile = this.validRootFiles[index];

      if (filename.startsWith(validRootFile)) {
        this.rootFiles.set(validRootFile, file);
      }
    }
  }

  protected static getDummyId() {
    return Math.floor(Date.now() * Math.random());
  }

  /** The one place library-card ids are minted. Returns the branded type so a
   * card id can't drift into a slot that wants the IDB `data.id`. */
  protected static stableIdFromTitle(title: string): BookCardId {
    let hash = 0x811c9dc5;
    for (let i = 0; i < title.length; i++) {
      hash ^= title.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return asBookCardId((hash >>> 0) || 1);
  }

  protected static sanitizeForFilename(title: string) {
    return title
      .replace(/[ ]$/, '~ttu-spc~')
      .replace(/[.]$/, '~ttu-dend~')
      .replace(/\*/g, '~ttu-star~')
      .replace(/[/?<>\\:*|%"]/g, (match) => encodeURIComponent(match));
  }

  protected static desanitizeFilename(title: string) {
    return decodeURIComponent(title)
      .replaceAll('~ttu-star~', '*')
      .replaceAll('~ttu-dend~', '.')
      .replaceAll('~ttu-spc~', ' ');
  }

  protected static getBookFileName(
    book: Omit<BooksDbBookData, 'id'> | File,
    existingFilename?: string
  ) {
    if (book instanceof File) {
      return book.name;
    }

    // 1.20.3: encode originalFormat as an optional 7th trailing segment
    // (bookdata_v_v_chars_mod_open_FORMAT.zip). Files written before this
    // change simply lack the segment; getBookMetadata treats parts[6] as
    // optional so back-compat holds.
    const fmt = book.originalFormat ? `_${book.originalFormat}` : '';

    if (existingFilename) {
      const {
        characters,
        lastBookModified,
        lastBookOpen,
        originalFormat: existingFmt
      } = BaseStorageHandler.getBookMetadata(existingFilename);
      // Keep existing on-disk format tag if the incoming book doesn't
      // carry one (e.g. saveBook called after reading a legacy book).
      const preservedFmt = book.originalFormat
        ? `_${book.originalFormat}`
        : existingFmt
        ? `_${existingFmt}`
        : '';

      return `bookdata_${exporterVersion}_${currentDbVersion}_${
        characters ||
        BaseStorageHandler.getBookCharacters(book.characters || 0, book.sections || [])
      }_${book.lastBookModified || lastBookModified || 0}_${
        book.lastBookOpen || lastBookOpen || 0
      }${preservedFmt}.zip`;
    }

    return `bookdata_${exporterVersion}_${currentDbVersion}_${BaseStorageHandler.getBookCharacters(
      book.characters || 0,
      book.sections || []
    )}_${book.lastBookModified || 0}_${book.lastBookOpen || 0}${fmt}.zip`;
  }

  protected static getProgressFileName(progress: BooksDbBookmarkData | File) {
    return progress instanceof File
      ? progress.name
      : `progress_${exporterVersion}_${currentDbVersion}_${progress.lastBookmarkModified || 0}_${
          progress.progress || 0
        }.json`;
  }

  protected static getAudioBookFileName(audioBook: BooksDbAudioBook | File) {
    return audioBook instanceof File
      ? audioBook.name
      : `${FilePrefix.AUDIO_BOOK}${exporterVersion}_${currentDbVersion}_${audioBook.lastAudioBookModified}_${audioBook.playbackPosition}.json`;
  }

  protected static getSubtitleDataFileName(data: BooksDbSubtitleData | File) {
    return data instanceof File
      ? data.name
      : `${FilePrefix.SUBTITLE}${exporterVersion}_${currentDbVersion}_${data.lastSubtitleDataModified}_${data.subtitleData.subtitles.length}.json`;
  }

  protected static getHighlightsFileName(
    data: BooksDbHighlight[] | File,
    lastHighlightModified: number
  ) {
    return data instanceof File
      ? data.name
      : `${FilePrefix.HIGHLIGHT}${exporterVersion}_${currentDbVersion}_${lastHighlightModified}_${data.length}.json`;
  }

  protected static async getCoverFileName(cover: Blob) {
    const type = (await BaseStorageHandler.determineImageExtension(cover)) || 'jpeg';

    return `cover_${exporterVersion}_${currentDbVersion}.${type}`;
  }

  protected static getBookMetadata(filename: string) {
    const parts = filename.split('_').map((part) => part.replace(/\.zip$/, ''));

    // parts[6] is the optional originalFormat segment (added 1.20.3).
    // Old bookdata files have length 6; we return undefined so the
    // caller falls back to title-based detection.
    const rawFmt = parts[6];
    const originalFormat =
      rawFmt && /^[a-z0-9]{2,10}$/i.test(rawFmt) ? rawFmt.toLowerCase() : undefined;

    return {
      exporterVersion: +parts[1],
      dbVersion: +parts[2],
      characters: +parts[3],
      lastBookModified: +parts[4],
      lastBookOpen: +parts[5],
      originalFormat
    };
  }

  protected static getProgressMetadata(filename: string) {
    const parts = filename.split('_').map((part) => part.replace(/\.json$/, ''));

    return {
      exporterVersion: +parts[1],
      dbVersion: +parts[2],
      lastBookmarkModified: +parts[3],
      progress: +parts[4]
    };
  }

  protected static getReadingGoalsMetadata(filename: string) {
    const parts = filename.split('_').map((part) => part.replace(/\.json$/, ''));

    return {
      exporterVersion: +parts[1],
      dbVersion: +parts[2],
      lastGoalModified: +parts[3]
    };
  }

  protected static getAudioBookMetadata(filename: string) {
    const parts = filename.split('_').map((part) => part.replace(/\.json$/, ''));

    return {
      exporterVersion: +parts[1],
      dbVersion: +parts[2],
      lastAudioBookModified: +parts[3],
      playbackPosition: +parts[4]
    };
  }

  protected static getSubtitleDataMetadata(filename: string) {
    const parts = filename.split('_').map((part) => part.replace(/\.json$/, ''));

    return {
      exporterVersion: +parts[1],
      dbVersion: +parts[2],
      lastSubtitleDataModified: +parts[3],
      subtitleCount: +parts[4]
    };
  }

  protected static getHighlightsMetadata(filename: string) {
    const parts = filename.split('_').map((part) => part.replace(/\.json$/, ''));

    return {
      exporterVersion: +parts[1],
      dbVersion: +parts[2],
      lastHighlightModified: +parts[3],
      highlightCount: +parts[4]
    };
  }

  private static async determineImageExtension(cover: Blob) {
    if (cover.type) {
      return cover.type.replace('image/', '') || 'jpeg';
    }

    let buffer: Uint8Array;

    try {
      if (typeof cover.arrayBuffer === 'function') {
        buffer = new Uint8Array(await cover.arrayBuffer());
      } else {
        buffer = await this.readBufferForBlob(cover);
      }

      const magicBytes = buffer.slice(0, 4);

      let hexSignature = '';

      for (let index = 0, { length } = magicBytes; index < length; index += 1) {
        hexSignature += magicBytes[index].toString(16);
      }

      switch (true) {
        case /^89504e47/.test(hexSignature):
          return 'png';
        case /^47494638/.test(hexSignature):
          return 'gif';
        case /^424d/.test(hexSignature):
          return 'bmp';
        case /^52494646/.test(hexSignature):
          return 'webp';
        default:
          return 'jpeg';
      }
    } catch (_error) {
      return 'jpeg';
    }
  }

  private static readBufferForBlob(blob: Blob): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();

      reader.addEventListener('load', () => {
        resolve(new Uint8Array(reader.result as ArrayBuffer));
      });

      reader.addEventListener('error', () => {
        reject(new Error(`Error reading Blob`));
      });

      reader.readAsArrayBuffer(blob);
    });
  }
}
