/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { browser } from '$app/environment';
import {
  ReaderImageGalleryAvailableKeybind,
  type ReaderImageGalleryKeybindMap
} from '$lib/components/book-reader/book-reader-image-gallery/book-reader-image-gallery';
import {
  ReadingGoalFrequency,
  TrackerAutoPause,
  TrackerSkipThresholdAction
} from '$lib/components/book-reader/book-reading-tracker/book-reading-tracker';
import {
  StatisticsRangeTemplate,
  StatisticsTab,
  type BookStatistic,
  StatisticsReadingDataAggregationMode
} from '$lib/components/statistics/statistics-types';
import { BlurMode } from '$lib/data/blur-mode';
import type { EngineSample } from '$lib/components/book-reader/finish-estimate';
import type { UserFont } from '$lib/data/fonts';
import { MergeMode } from '$lib/data/merge-mode';
import type { ReadingGoal } from '$lib/data/reading-goal';
import { SortDirection, type SortOption } from '$lib/data/sort-types';
import {
  StatisticsTabAvailableKeybind,
  type StatisticsTabKeybindMap
} from '$lib/data/statistics-tab-keybind';
import {
  InternalStorageSources,
  StorageDataType,
  StorageKey
} from '$lib/data/storage/storage-types';
import {
  AutoReplicationType,
  ReplicationSaveBehavior
} from '$lib/functions/replication/replication-options';
import { writableSubject } from '$lib/functions/svelte/store';
import {
  DEFAULT_CUSTOM_COLORS,
  highlightSlotStyles,
  type HighlightPaletteMode,
  type HighlightSlotStyle
} from '$lib/data/highlight-color';
import type { HighlightSlot } from '$lib/data/database/books-db/versions/books-db';
import { distinctUntilChanged, map, skip } from 'rxjs';
import { BookReaderAvailableKeybind, type BookReaderKeybindMap } from './book-reader-keybind';
import { DatabaseService } from './database/books-db/database.service';
import { createBooksDb } from './database/books-db/factory';
import { FuriganaStyle } from './furigana-style';
import { ImportHTMLFixMode } from './import-html-fix-mode';
import { writableBooleanLocalStorageSubject } from './internal/writable-boolean-local-storage-subject';
import { writableNumberLocalStorageSubject } from './internal/writable-number-local-storage-subject';
import { writableNumberOrNullLocalStorageSubject } from './internal/writable-number-or-null-local-storage-subject';
import {
  writableArrayLocalStorageSubject,
  writableObjectLocalStorageSubject
} from './internal/writable-object-local-storage-subject';
import type { TextMarginMode } from './text-margin-mode';
import type { ThemeOption } from './theme-option';
import type { VerticalTextOrientation } from './vertical-text-orientation';
import { ViewMode } from './view-mode';
import type { WritingMode } from './writing-mode';
import { writableSetLocalStorageSubject } from './internal/writable-set-local-storage-subject';
import { writableStringLocalStorageSubject } from './internal/writable-string-local-storage-subject';
import { writableSecretSubject } from './internal/writable-secret-subject';
import { inferPresetId } from './ai/ai-presets';
import type { OcrModelProfile } from '$lib/functions/file-loaders/pdf/ocr-options';

export const theme$ = writableStringLocalStorageSubject()('theme', 'sage-green-theme');
export const obsidianVaultPath$ = writableStringLocalStorageSubject()('obsidianVaultPath', '');
/** How the four highlight slots are painted. `invert` drops hue entirely so
 *  the slots stay distinguishable to colour-blind readers. */
export const highlightPalette$ = writableStringLocalStorageSubject<HighlightPaletteMode>()(
  'highlightPalette',
  'color'
);
/** Resolved per-slot styles for the active theme + palette. Published by
 *  +layout.svelte, which is the only place that resolves a theme; every swatch
 *  (menu chip, sidebar dot, filter pill, statistics bar) reads it so they can
 *  never drift from what the text actually looks like. */
export const highlightSlotStyles$ = writableSubject<Record<HighlightSlot, HighlightSlotStyle>>(
  highlightSlotStyles({ mode: 'color', darkPage: false })
);
/** Comma-separated hex, slot order. Only read when the palette is 'custom'. */
export const highlightCustomColors$ = writableStringLocalStorageSubject()(
  'highlightCustomColors',
  DEFAULT_CUSTOM_COLORS.join(',')
);
export const aiProvider$ = writableStringLocalStorageSubject()('aiProvider', 'anthropic');
// The model used to default to 'claude-sonnet-4-6', which went stale and was
// still sent after switching to an OpenAI-compatible provider. There is no
// default now; a user who only ever filled in a key was relying on it, so it
// is written down once for them instead of breaking their setup.
if (
  typeof localStorage !== 'undefined' &&
  localStorage.getItem('aiModel') === null &&
  localStorage.getItem('aiApiKey') &&
  (localStorage.getItem('aiProvider') ?? 'anthropic') === 'anthropic'
) {
  localStorage.setItem('aiModel', 'claude-sonnet-4-6');
}
// Setups made before presets existed: recognise which preset they already
// are. Only the preset id is written; provider, base URL, model and key stay
// exactly as they were (and older builds sharing the key slot ignore it).
if (
  typeof localStorage !== 'undefined' &&
  localStorage.getItem('aiPreset') === null &&
  (localStorage.getItem('aiModel') || localStorage.getItem('aiBaseUrl'))
) {
  localStorage.setItem(
    'aiPreset',
    inferPresetId(localStorage.getItem('aiProvider') ?? 'anthropic', localStorage.getItem('aiBaseUrl') ?? '')
  );
}
/** Which entry of AI_PRESETS filled in the cloud fields. '' = not chosen yet. */
export const aiPreset$ = writableStringLocalStorageSubject()('aiPreset', '');
/** The key of the current preset. Others' keys wait in `aiApiKey_<preset>` (ai-setup.ts). */
export const aiApiKey$ = writableSecretSubject('aiApiKey');
export const aiBaseUrl$ = writableStringLocalStorageSubject()('aiBaseUrl', '');
export const aiModel$ = writableStringLocalStorageSubject()('aiModel', '');
// A model name only means something to the provider it was typed for.
aiProvider$.pipe(distinctUntilChanged(), skip(1)).subscribe(() => aiModel$.next(''));
/** Reply length cap for the reader assistant, in tokens. */
export const aiMaxTokens$ = writableNumberLocalStorageSubject()('aiMaxTokens', 4096);
/** Seconds of complete silence before the reader assistant gives up. */
export const aiTimeoutSec$ = writableNumberLocalStorageSubject()('aiTimeoutSec', 180);
/** Qwen-MT (阿里云百炼) translation-specialized draft provider. Separate from
 * the generic LLM config — the draft pass uses it, the review pass stays on
 * the general model. */
export const qwenMtBaseUrl$ = writableStringLocalStorageSubject()('qwenMtBaseUrl', '');
export const qwenMtApiKey$ = writableSecretSubject('qwenMtApiKey');
export const qwenMtModel$ = writableStringLocalStorageSubject()('qwenMtModel', 'qwen-mt-plus');
// Local runtime (Ollama and anything speaking its /api surface). Kept separate
// from the cloud endpoint above so a user can have both configured and let each
// task pick: short interactive work goes local when a model is present, the
// spoiler-safe assistant stays on the cloud model that follows constraints better.
export const aiLocalBaseUrl$ = writableStringLocalStorageSubject()(
  'aiLocalBaseUrl',
  'http://127.0.0.1:11434'
);
/** Empty means "whatever is installed" — resolved to the largest local model. */
export const aiLocalModel$ = writableStringLocalStorageSubject()('aiLocalModel', '');
export const translateDraftSource$ = writableStringLocalStorageSubject()('translateDraftSource', 'local');
export const translateReviewSource$ = writableStringLocalStorageSubject()('translateReviewSource', 'cloud');
export const translateTargetLang$ = writableStringLocalStorageSubject()('translateTargetLang', 'zh-CN');
export const translateLocalModel$ = writableStringLocalStorageSubject()('translateLocalModel', '');
export const translateChunkChars$ = writableStringLocalStorageSubject()('translateChunkChars', '24000');
/** Max segments per translation batch. Smaller batches are steadier on slow
 * local models — a long request is more likely to time out or get truncated
 * mid-output. */
export const translateBatchSegments$ = writableStringLocalStorageSubject()('translateBatchSegments', '3');
/** Approximate source character budget per batch. Together with the segment
 * count this bounds how much context each model call must digest. */
export const translateMaxSourceChars$ = writableStringLocalStorageSubject()('translateMaxSourceChars', '12000');
export const translateOcrLang$ = writableStringLocalStorageSubject()('translateOcrLang', 'japan');
/** Shared PaddleOCR model profile for scanned PDFs and comic OCR. */
export const ocrModelProfile$ = writableStringLocalStorageSubject<OcrModelProfile>()(
  'ocrModelProfile',
  'v6-small'
);
export const translateComicAutoOcr$ = writableBooleanLocalStorageSubject()('translateComicAutoOcr', false);
/** IOPaint (LaMa) sidecar endpoint for complex-background comic inpainting.
 * Empty = disabled; the pipeline falls back to flat-fill bubbles. */
export const translateLamaEndpoint$ = writableStringLocalStorageSubject()('translateLamaEndpoint', '');
/** Contextual gloss beside the offline dictionary. Off until a model is found. */
export const aiGlossEnabled$ = writableBooleanLocalStorageSubject()('aiGlossEnabled', true);
/** Offer LLM post-correction of an OCR'd text layer. */
export const aiOcrCorrectEnabled$ = writableBooleanLocalStorageSubject()(
  'aiOcrCorrectEnabled',
  true
);
/**
 * OCR recognition language. Lives here rather than in the components that read
 * it: pdf-ocr-banner and pdf-page-context-menu each used to build their own
 * subject over this same localStorage key, so they held two independent
 * BehaviorSubjects — changing the language in one left the other's subscribers
 * on the old value until a reload.
 */
export const pdfOcrLang$ = writableStringLocalStorageSubject()('pdfOcrLang', 'ch');
export const dictFolderPath$ = writableStringLocalStorageSubject()('dictFolderPath', '');
export const syncToken$ = writableStringLocalStorageSubject()('syncToken', '');
export const syncDeviceId$ = writableStringLocalStorageSubject()('syncDeviceId', '');
export const syncEnabled$ = writableBooleanLocalStorageSubject()('syncEnabled', false);
export const syncLastAt$ = writableNumberLocalStorageSubject()('syncLastAt', 0);
/** Why the last automatic sync failed, '' when the last one worked.
 *
 * The background loop must not pop dialogs — a bad token would produce one per
 * push, i.e. one every few seconds while reading. But `console.warn` alone
 * meant a desktop user had no way at all to find out sync was dead; the only
 * hint was a "last synced" timestamp that quietly stopped moving. Shown in
 * 设置 → 数据 next to that timestamp, which is where you look when you wonder. */
export const syncLastError$ = writableSubject<string>('');

/** Outcome of the last 笔记目录同步 run, rendered in 设置 → 数据 beside the
 * vault path. That sync only ever runs automatically — `runVaultSync(manual)`
 * has never had a caller passing true — so its whole toast/dialog reporting
 * layer is unreachable and every failure went to logger.warn alone. */
export const vaultSyncLastError$ = writableSubject<string>('');
export const customThemes$ = writableObjectLocalStorageSubject<Record<string, ThemeOption>>()(
  'customThemes',
  {}
);

// Validate theme: if stored value is empty or not in available themes, reset to default
{
  const currentTheme = theme$.getValue();
  const availableThemeIds = new Set([
    'light-theme',
    'ecru-theme',
    'water-theme',
    'seafoam-theme',
    'columbia-theme',
    'dove-theme',
    'gray-theme',
    'dark-theme',
    'black-theme',
    'abyss-theme',
    'espresso-theme',
    'rainforest-theme',
    'sage-green-theme',
    ...Object.keys(customThemes$.getValue())
  ]);
  if (!currentTheme || !availableThemeIds.has(currentTheme)) {
    theme$.next('sage-green-theme');
  }
}
export const multiplier$ = writableNumberLocalStorageSubject()('autoScrollMultiplier', 6);

// Migrate legacy scroll-speed values (used to be 20 = scroll factor; now means chars/sec)
{
  const v = multiplier$.getValue();
  if (v > 30 || v < 1) multiplier$.next(6);
}
/** 章止: both engines stop where a new chapter begins. The only chapter-end
 * switch — the dock pill and settings → 朗读 both write it. */
export const autoScrollStopAtChapter$ = writableBooleanLocalStorageSubject()(
  'autoScrollStopAtChapter',
  false
);
// There used to be a second switch, voice-only, set in settings
// (`ttsAutoAdvanceSection`, 章末自动续读). Either one could stop the voice, so
// the dock could read 连播 while the voice still stopped at every chapter.
// Its Off meant "stop", which is 章止 now.
if (browser) {
  const legacy = localStorage.getItem('ttsAutoAdvanceSection');
  if (legacy !== null) {
    if (legacy === '0') autoScrollStopAtChapter$.next(true);
    localStorage.removeItem('ttsAutoAdvanceSection');
  }
}

/** Absolute paths queued from file-association / CLI launch (desktop only). */
export const pendingLaunchFiles$ = writableSubject<string[]>([]);
/** A Markdown file opened from Explorer, edited in place at /edit rather than imported. */
export const editFilePath$ = writableSubject<string>('');

/** Keep the app window above other windows (desktop only). Remembered across
 * restarts; applied by window-always-on-top.ts. */
export const windowAlwaysOnTop$ = writableBooleanLocalStorageSubject()('windowAlwaysOnTop', false);

/** Tray + window menu request to toggle TTS (emitted by both global shortcut and tray). */
export const ttsToggleRequest$ = writableSubject<number>(0);

/** How both engines pick where play starts — see `resolvePlaybackStart`.
 * 'selection': a selection or caret, else where playback stopped while it is
 * on screen, else the screen. 'resume': the same, but the stop point wins
 * even off screen. A stored 'section-start' (removed: in scroll mode it meant
 * the start of the book) reads as 'selection'. */
export const ttsStartStrategy$ = writableStringLocalStorageSubject()(
  'ttsStartStrategy',
  'selection'
);
export const ttsShortcut$ = writableStringLocalStorageSubject()('ttsShortcut', 'ctrl+alt+p');

export const highlightSidebarOpen$ = writableBooleanLocalStorageSubject()('highlightSidebarOpen', false);

export const ttsEngine$ = writableStringLocalStorageSubject()('ttsEngine', 'web');
export const ttsSapiVoiceId$ = writableStringLocalStorageSubject()('ttsSapiVoiceId', '');
// Microsoft Edge unofficial TTS voice id (like zh-CN-XiaoxiaoNeural).
// Default is the Chinese female neural voice most Chinese-audiobook users
// picked in v1.6.0 field tests before we cut Edge TTS out.
export const ttsEdgeVoiceId$ = writableStringLocalStorageSubject()(
  'ttsEdgeVoiceId',
  'zh-CN-XiaoxiaoNeural'
);
/** Proxy for the Edge TTS WebSocket. Empty = auto (env vars, then the Windows
 * system proxy); `direct` forces a direct connection. tokio-tungstenite reads
 * no proxy config on its own, so without this mainland-China users get
 * `tls handshake eof` while every other engine works. */
export const ttsEdgeProxyUrl$ = writableStringLocalStorageSubject()('ttsEdgeProxyUrl', '');

// User-configurable HTTP TTS
export const ttsCustomEndpoint$ = writableStringLocalStorageSubject()('ttsCustomEndpoint', '');
export const ttsCustomMethod$ = writableStringLocalStorageSubject()('ttsCustomMethod', 'POST');
/** JSON object of {Header: Value}. Stored as a string so users can free-edit. */
export const ttsCustomHeaders$ = writableStringLocalStorageSubject()(
  'ttsCustomHeaders',
  '{\n  "Content-Type": "application/json"\n}'
);
/** Body template; the literal {text} is replaced with the (JSON-escaped) sentence. */
export const ttsCustomBody$ = writableStringLocalStorageSubject()('ttsCustomBody', '');
/** Dot-path to base64 audio in a JSON response (e.g. choices.0.message.audio.data). Empty = raw audio bytes. */
export const ttsCustomAudioPath$ = writableStringLocalStorageSubject()('ttsCustomAudioPath', '');
/** Optional HTTP/SOCKS5 proxy for the TTS request (e.g. http://127.0.0.1:7890). Empty = no proxy. */
export const ttsCustomProxyUrl$ = writableStringLocalStorageSubject()('ttsCustomProxyUrl', '');

export interface TtsCustomPresetState {
  endpoint: string;
  method: string;
  headers: string;
  body: string;
  audioPath: string;
  proxyUrl: string;
}

/** Which named preset is currently active. The five ttsCustom* stores above
 * mirror the active preset's slot so existing readers (auto-reader-custom)
 * don't need to know about the map. */
export const ttsCustomActivePreset$ = writableStringLocalStorageSubject()(
  'ttsCustomActivePreset',
  'manual'
);

/** Per-preset persisted state, so switching between openai/mimo/... doesn't
 * stomp the key the user typed in for the previous one. */
export const ttsCustomPresetStates$ = writableObjectLocalStorageSubject<
  Record<string, TtsCustomPresetState>
>()('ttsCustomPresetStates', {});

/** Where playback last stopped in a book — see `playbackCursor` in /b. Entries
 *  from before it (para / offset / explored, no `index`) are ignored. */
export interface TtsPosition {
  section: number;
  /** extractText() offset into the reader's content. */
  index: number;
  paginated: boolean;
}

export const ttsPositions$ = writableObjectLocalStorageSubject<Record<string, TtsPosition>>()(
  'ttsPositions',
  {}
);

export const readerRate$ = writableNumberLocalStorageSubject()('readerRate', 1);

export const readerVoiceUri$ = writableStringLocalStorageSubject()('readerVoiceUri', '');

/** Remembered voice per engine + book language, keyed `${engine}:${zh|ja|en}`.
 * The single-value stores above (readerVoiceUri$, ttsSapiVoiceId$, ...) stay
 * as the fallback for slots the user never set — see data/tts/voice-by-lang.ts
 * for why language rather than book is the axis. */
export const ttsVoiceByLang$ = writableObjectLocalStorageSubject<Record<string, string>>()(
  'ttsVoiceByLang',
  {}
);
export const lastBookHasImages$ = writableBooleanLocalStorageSubject()(
  'lastBookHasImages',
  false
);
export const fontFamilyGroupOne$ = writableStringLocalStorageSubject()(
  'fontFamilyGroupOne',
  'Noto Sans SC'
);
export const fontFamilyGroupTwo$ = writableStringLocalStorageSubject()(
  'fontFamilyGroupTwo',
  'Noto Sans SC'
);

// One-shot migration: upgrade legacy upstream defaults to Noto Sans SC.
// These JP fonts were removed in our font-slim pass, so without migration the
// browser falls back to system serif (Songti).
{
  const legacyOne = ['Noto Serif JP', 'Noto Sans JP'];
  const legacyTwo = ['Noto Sans JP'];
  if (legacyOne.includes(fontFamilyGroupOne$.getValue())) {
    fontFamilyGroupOne$.next('Noto Sans SC');
  }
  if (legacyTwo.includes(fontFamilyGroupTwo$.getValue())) {
    fontFamilyGroupTwo$.next('Noto Sans SC');
  }
}
export const fontWeight$ = writableNumberOrNullLocalStorageSubject()('fontWeight', null);
/** Also what Ctrl+0 resets to — see functions/reader-zoom.ts. */
export const FONT_SIZE_DEFAULT = 20;
export const fontSize$ = writableNumberLocalStorageSubject()('fontSize', FONT_SIZE_DEFAULT);
export const lineHeight$ = writableNumberLocalStorageSubject()('lineHeight', 1.65);
export const textIndentation$ = writableNumberLocalStorageSubject()('textIndentation', 0);
export const textMarginValue$ = writableNumberLocalStorageSubject()('textMarginValue', 0);
export const hideSpoilerImage$ = writableBooleanLocalStorageSubject()('hideSpoilerImage', true);
export const hideSpoilerImageMode$ = writableStringLocalStorageSubject<BlurMode>()(
  'hideSpoilerImageMode',
  BlurMode.AFTER_TOC
);
export const hideFurigana$ = writableBooleanLocalStorageSubject()('hideFurigana', false);
export const furiganaStyle$ = writableStringLocalStorageSubject<FuriganaStyle>()(
  'furiganaStyle',
  FuriganaStyle.Partial
);
export const writingMode$ = writableStringLocalStorageSubject<WritingMode>()(
  'writingMode',
  'horizontal-tb'
);
export const enableVerticalFontKerning$ = writableBooleanLocalStorageSubject()(
  'enableVerticalFontKerning',
  false
);
export const enableFontVPAL$ = writableBooleanLocalStorageSubject()('enableFontVPAL', false);
export const verticalTextOrientation$ =
  writableStringLocalStorageSubject<VerticalTextOrientation>()('verticalTextOrientation', 'mixed');
export const prioritizeReaderStyles$ = writableBooleanLocalStorageSubject()(
  'prioritizeReaderStyles',
  false
);
export const enableTextJustification$ = writableBooleanLocalStorageSubject()(
  'enableTextJustification',
  false
);
export const enableTextWrapPretty$ = writableBooleanLocalStorageSubject()(
  'enableTextWrapPretty',
  false
);
export const textMarginMode$ = writableStringLocalStorageSubject<TextMarginMode>()(
  'textMarginMode',
  'auto'
);
export const enableReaderWakeLock$ = writableBooleanLocalStorageSubject()(
  'enableReaderWakeLock',
  false
);
export const verticalMode$ = writingMode$.pipe(map((writingMode) => writingMode === 'vertical-rl'));
export const showCharacterCounter$ = writableBooleanLocalStorageSubject()(
  'showCharacterCounter',
  true
);
export const showPercentage$ = writableBooleanLocalStorageSubject()('showPercentage', true);
export const showFinishEstimate$ = writableBooleanLocalStorageSubject()('showFinishEstimate', true);
/** Measured speed of the voice and the typewriter, keyed `engine:language` —
 *  a letter and a hanzi both count as one character. Turning pages depends on
 *  the book, so that one is keyed `manual:title`. */
export const enginePace$ = writableObjectLocalStorageSubject<Record<string, EngineSample>>()(
  'enginePace',
  {}
);
export const showFooterChapterCharacterCounter$ = writableBooleanLocalStorageSubject()(
  'showFooterChapterCharacterCounter',
  false
);
export const showFooterChapterPercentage$ = writableBooleanLocalStorageSubject()(
  'showFooterChapterPercentage',
  false
);
export const viewMode$ = writableStringLocalStorageSubject<ViewMode>()(
  'viewMode',
  ViewMode.Continuous
);

// Validate viewMode: reset invalid values to Continuous
{
  const currentViewMode = viewMode$.getValue();
  if (!currentViewMode || !Object.values(ViewMode).includes(currentViewMode as ViewMode)) {
    viewMode$.next(ViewMode.Continuous);
  }
}

export const secondDimensionMaxValue$ = writableNumberLocalStorageSubject()(
  'secondDimensionMaxValue',
  0
);
export const firstDimensionMargin$ = writableNumberLocalStorageSubject()('firstDimensionMargin', 0);

export const swipeThreshold$ = writableNumberLocalStorageSubject()('swipeThreshold', 10);

export const disableWheelNavigation$ = writableBooleanLocalStorageSubject()(
  'disableWheelNavigation',
  false
);

export const autoPositionOnResize$ = writableBooleanLocalStorageSubject()(
  'autoPositionOnResize',
  true
);

export const avoidPageBreak$ = writableBooleanLocalStorageSubject()('avoidPageBreak', false);

export const pauseTrackerOnCustomPointChange$ = writableBooleanLocalStorageSubject()(
  'pauseTrackerOnCustomPointChange',
  true
);

export const customReadingPointEnabled$ = writableBooleanLocalStorageSubject()(
  'customReadingPointEnabled',
  false
);

export const selectionToBookmarkEnabled$ = writableBooleanLocalStorageSubject()(
  'selectionToBookmarkEnabled',
  false
);

export const enableTapEdgeToFlip$ = writableBooleanLocalStorageSubject()(
  'enableTapEdgeToFlip',
  false
);

export const confirmClose$ = writableBooleanLocalStorageSubject()('confirmClose', false);

export const manualBookmark$ = writableBooleanLocalStorageSubject()('manualBookmark', false);

export const autoBookmark$ = writableBooleanLocalStorageSubject()('autoBookmark', true);

export const autoBookmarkTime$ = writableNumberLocalStorageSubject()('autoBookmarkTime', 3);

export const pageColumns$ = writableNumberLocalStorageSubject()('pageColumns', 0);

export const requestPersistentStorage$ = writableBooleanLocalStorageSubject()(
  'requestPersistentStorage',
  true
);

export const hideExternalReadHint$ = writableBooleanLocalStorageSubject()(
  'hideExternalReadHint',
  false
);

/**
 * Off by default: opening a comic or a scan used to be met by a banner
 * proposing OCR / the translation workbench before the reader had seen a
 * single page, on every such book. Both entry points are reachable on demand
 * — the workbench has its own icon in the reader header — so the prompt is
 * opt-in rather than the greeting.
 *
 * Anyone who had switched it on keeps it: the stored value only exists once
 * it has been changed, so flipping the default here does not touch them.
 */
export const pdfOcrPromptEnabled$ = writableBooleanLocalStorageSubject()(
  'pdfOcrPromptEnabled',
  false
);

export const pdfOcrSkippedBookIds$ = writableStringLocalStorageSubject()(
  'pdfOcrSkippedBookIds',
  ''
);

// Kokoro-82M offline TTS engine. The model is NOT downloaded until the
// user opts in via the settings UI; the accepted flag persists so they
// don't have to re-consent on every cold start.
export const kokoroAccepted$ = writableBooleanLocalStorageSubject()(
  'kokoroAccepted',
  false
);

/** Which Kokoro variant to load. v1.0 is English-only (28 voices). v1.1-zh
 *  from 2025-03 drops most v1.0 voices but adds 40+ Mandarin voices plus
 *  three new English speakers (Maple/Sol/Vale) — the pick for Chinese
 *  audiobook use. Default is v1.1-zh: the reader is Chinese-first and the
 *  v1.0 English voices it drops aren't the ones users typically pick anyway.
 *  Swapping the id invalidates the current voice, so the settings UI must
 *  clamp `kokoroVoiceId$` into the new list. */
export type KokoroModelId = 'v1.0' | 'v1.1-zh';
export const kokoroModel$ = writableStringLocalStorageSubject<KokoroModelId>()(
  'kokoroModel',
  'v1.1-zh'
);
export const KOKORO_MODEL_REPOS: Record<KokoroModelId, string> = {
  'v1.0': 'onnx-community/Kokoro-82M-v1.0-ONNX',
  'v1.1-zh': 'onnx-community/Kokoro-82M-v1.1-zh-ONNX'
};
// Default voice per model. v1.1-zh drops af_heart, so the default there is
// the leading Chinese female voice from that build.
export const kokoroVoiceId$ = writableStringLocalStorageSubject()(
  'kokoroVoiceId',
  'zf_001'
);

export interface KokoroLoadStatus {
  phase: 'idle' | 'loading' | 'ready' | 'errored';
  message: string;
  loaded: number;
  total: number;
  /** modelId this status refers to — needed so the settings UI can show which
   *  variant is ready when the user has both v1.0 and v1.1-zh cached. */
  modelId?: string;
  /** Epoch ms of the last progress tick. Empty during idle/ready/errored. UI
   *  uses this to warn when a download has stopped making progress. */
  lastProgressAt?: number;
}
export const kokoroLoadStatus$ = writableSubject<KokoroLoadStatus>({
  phase: 'idle',
  message: '',
  loaded: 0,
  total: 0
});

// Library cover card min-width in px. Grid uses repeat(auto-fill, minmax(..., 1fr))
// so smaller value = denser library (more columns at the same window width).
export const bookCoverMinWidth$ = writableNumberLocalStorageSubject()(
  'bookCoverMinWidth',
  170
);

// Library filter — applied AFTER the folder filter, before sort.
// Empty formats[] means "all formats"; completion 'all' means no filter.
// Persisted via localStorage so the user's filter survives reloads.
export type LibraryCompletion = 'all' | 'unread' | 'reading' | 'done';
export interface LibraryFilter {
  formats: string[];
  completion: LibraryCompletion;
}
const _libFilterRaw$ = writableStringLocalStorageSubject()('libraryFilter', '');
export const libraryFilter$ = writableSubject<LibraryFilter>({
  formats: [],
  completion: 'all'
});
if (typeof window !== 'undefined') {
  const initial = _libFilterRaw$.getValue();
  if (initial) {
    try {
      const parsed = JSON.parse(initial);
      if (parsed && typeof parsed === 'object') {
        libraryFilter$.next({
          formats: Array.isArray(parsed.formats) ? parsed.formats : [],
          completion: ['all', 'unread', 'reading', 'done'].includes(parsed.completion)
            ? parsed.completion
            : 'all'
        });
      }
    } catch {
      /* corrupt entry — fall back to default */
    }
  }
  libraryFilter$.subscribe((v) => _libFilterRaw$.next(JSON.stringify(v)));
}

export const importHTMLFixMode$ = writableStringLocalStorageSubject<ImportHTMLFixMode>()(
  'importHTMLFixMode',
  ImportHTMLFixMode.OFF
);

export const restrictImportFixToAnchor$ = writableBooleanLocalStorageSubject()(
  'restrictImportFixToAnchor',
  true
);

export const cacheStorageData$ = writableBooleanLocalStorageSubject()('cacheStorageData', false);

export const autoReplication$ = writableStringLocalStorageSubject<AutoReplicationType>()(
  'autoReplication',
  AutoReplicationType.Off
);

export const replicationSaveBehavior$ =
  writableStringLocalStorageSubject<ReplicationSaveBehavior>()(
    'replicationSaveBehavior',
    ReplicationSaveBehavior.NewOnly
  );

export const showExternalPlaceholder$ = writableBooleanLocalStorageSubject()(
  'showExternalPlaceholder',
  false
);


/**
 * User-chosen absolute path for the on-disk library folder used by
 * TauriFsStorageHandler. Empty string = fall back to Documents/AutoBook
 * (BaseDirectory.Document + "AutoBook").
 */
export const fsRoot$ = writableStringLocalStorageSubject()('fsRoot', '');

/**
 * Folder of plain-text notes mirrored into the library (an Obsidian vault or,
 * more usefully, a subfolder of one). Empty = feature off.
 *
 * Deliberately not `obsidianVaultPath$`: that one is where notebook export
 * *writes*, under `<vault>/AutoBook`. Pointing sync at the same root would
 * re-import AutoBook's own exported notes as books, and then export them
 * again.
 */
export const vaultSyncRoot$ = writableStringLocalStorageSubject()('vaultSyncRoot', '');

export const overwriteBookCompletion$ = writableBooleanLocalStorageSubject()(
  'overwriteBookCompletion',
  false
);

export const startDayHoursForTracker$ = writableNumberLocalStorageSubject()(
  'startDayHoursForTracker',
  0
);

/**
 * Reading statistics are on by default as of 1.47.
 *
 * They used to default to off, and nothing in the reader ever said so: press
 * play, listen for an hour, and the tracker component was never even loaded —
 * the auto-start-on-playback logic added in 1.43.0 lives inside it, so the two
 * flagship ways of consuming a book recorded nothing at all.
 *
 * The flip runs once over existing installs too, not just fresh ones. A stored
 * `0` carries almost no intent: the old default was off, and merely opening the
 * statistics settings tab wrote the then-current value back through the toggle
 * binding. Guarded by its own key, so turning it off after this sticks.
 */
const STATS_DEFAULT_ON_KEY = 'statisticsDefaultOnApplied';
if (browser && !localStorage.getItem(STATS_DEFAULT_ON_KEY)) {
  localStorage.setItem(STATS_DEFAULT_ON_KEY, '1');
  if (localStorage.getItem('statisticsEnabled') !== '1') {
    localStorage.setItem('statisticsEnabled', '1');
  }
}

export const statisticsEnabled$ = writableBooleanLocalStorageSubject()('statisticsEnabled', true);

export const statisticsMergeMode$ = writableStringLocalStorageSubject<MergeMode>()(
  'statisticsMergeMode',
  MergeMode.MERGE
);

export const readingGoalsMergeMode$ = writableStringLocalStorageSubject<MergeMode>()(
  'readingGoalsMergeMode',
  MergeMode.MERGE
);

export const trackerAutoPause$ = writableStringLocalStorageSubject<TrackerAutoPause>()(
  'trackerAutoPause',
  TrackerAutoPause.MODERATE
);

export const openTrackerOnCompletion$ = writableBooleanLocalStorageSubject()(
  'openTrackerOnCompletion',
  true
);

export const addCharactersOnCompletion$ = writableBooleanLocalStorageSubject()(
  'addCharactersOnCompletion',
  false
);

export const trackerAutostartTime$ = writableNumberLocalStorageSubject()('trackerAutoStartTime', 0);

/** Seconds of no page interaction (scroll / pointer / selection) after which
 * the tracker stops counting — and, with `adjustStatisticsAfterIdleTime$`,
 * retroactively drops the idle window it already counted.
 *
 * On by default since 1.38. Off (0) meant the tracker billed wall-clock time
 * for as long as the reader was open: walk away mid-chapter and the day's
 * "reading time" kept climbing. Five minutes rather than one or two because
 * activity here is scroll / pointer / selection — someone reading a dense
 * page on a big screen genuinely can sit still for a couple of minutes, and
 * over-trimming real reading is the worse error of the two. */
export const trackerIdleTime$ = writableNumberLocalStorageSubject()('trackerIdleTime', 300);

/** One-shot flag for the 1.38 default change. Installs that predate it have
 * `trackerIdleTime` persisted as 0 — including everyone who merely opened the
 * settings page, since the number inputs there write on mount — so the new
 * default alone would never reach them. Flipping once, and only from an exact
 * 0, keeps a deliberate later "off" sticking. */
const trackerIdleMigrated$ = writableBooleanLocalStorageSubject()('trackerIdleMigrated', false);

if (browser && !trackerIdleMigrated$.getValue()) {
  if (trackerIdleTime$.getValue() === 0) trackerIdleTime$.next(300);
  trackerIdleMigrated$.next(true);
}

export const trackerForwardSkipThreshold$ = writableNumberLocalStorageSubject()(
  'trackerForwardSkipThreshold',
  2700
);

export const trackerBackwardSkipThreshold$ = writableNumberLocalStorageSubject()(
  'trackerBackwardSkipThreshold',
  2700
);

export const trackerSkipThresholdAction$ =
  writableStringLocalStorageSubject<TrackerSkipThresholdAction>()(
    'trackerSkipThresholdAction',
    TrackerSkipThresholdAction.IGNORE
  );

export const trackerPopupDetection$ = writableBooleanLocalStorageSubject()(
  'trackerPopupDetection',
  false
);

export const adjustStatisticsAfterIdleTime$ = writableBooleanLocalStorageSubject()(
  'adjustStatisticsAfterIdleTime',
  true
);

export const readingGoal$ = writableObjectLocalStorageSubject<ReadingGoal>()('readingGoal', {
  timeGoal: 0,
  characterGoal: 0,
  goalFrequency: ReadingGoalFrequency.DAILY,
  goalStartDate: '',
  lastGoalModified: Date.now()
});

export const lastExportedTarget$ = writableStringLocalStorageSubject<StorageKey>()(
  'lastExportedTarget',
  StorageKey.BACKUP
);

/** Kindle `documents/…` paths already imported (see kindle-import.ts). */
export const kindleImportedPaths$ = writableArrayLocalStorageSubject<string>()(
  'kindleImportedPaths',
  []
);

export const lastExportedTypes$ = writableArrayLocalStorageSubject<StorageDataType>()(
  'lastExportedTypes',
  [StorageDataType.PROGRESS, StorageDataType.STATISTICS]
);

/**
 * Books the reader asked the AI to stay spoiler-safe on, by title.
 *
 * Off by default and opt-in per book: withholding unread text is only worth
 * anything for mysteries and thrillers, and on everything else it turns the
 * assistant into a wall — ask a non-fiction book what its argument is and a
 * spoiler-safe assistant answers 「目前还没读到」.
 *
 * Keyed by title rather than book id (two id spaces — see CLAUDE.md), and
 * kept in localStorage rather than IDB on purpose: losing it to a UI reset
 * costs one click on the next mystery, which does not justify a migration.
 */
/**
 * Summary blocks the reader has switched off. Stored as the hidden set
 * rather than the visible one so a block added in a later release shows up
 * by default instead of staying invisible until someone finds the toggle.
 */
export const summaryBlocksHidden$ = writableSetLocalStorageSubject<string>()(
  'summaryBlocksHidden',
  new Set<string>(['structure'])
);

export const aiSpoilerSafeTitles$ = writableSetLocalStorageSubject<string>()(
  'aiSpoilerSafeTitles',
  new Set<string>()
);

export const lastBlurredTrackerItems$ = writableSetLocalStorageSubject<string>()(
  'lastBlurredTrackerItems',
  new Set<string>()
);

export const lastSyncedSettingsSource$ = writableStringLocalStorageSubject()(
  'lastSyncedSettingsSource',
  InternalStorageSources.INTERNAL_BROWSER
);

export const lastSyncedSettingsTarget$ = writableStringLocalStorageSubject()(
  'lastSyncedSettingsTarget',
  InternalStorageSources.INTERNAL_ZIP
);

export const lastReadingGoalsModified$ = writableNumberLocalStorageSubject()(
  'lastReadingGoalsModified',
  0
);

export const lastStatisticsTab$ = writableStringLocalStorageSubject<StatisticsTab>()(
  'lastStatisticsTab',
  StatisticsTab.MAIN
);
// Auto-heal legacy values: 1.20.0 removed the OVERVIEW (日历) tab, 1.65.4 made
// the YEAR (年度) tab part of the summary. Users upgrading with one of those
// stored would land on an empty view.
if (typeof window !== 'undefined') {
  const valid = new Set<string>(Object.values(StatisticsTab));
  if (!valid.has(lastStatisticsTab$.getValue())) {
    lastStatisticsTab$.next(StatisticsTab.SUMMARY);
  }
}

/** A single day was too narrow a default: backdating a reading record showed
 *  nothing at all, which reads as "the entry did not save" rather than "it is
 *  outside the range". A month covers the ordinary logging case. */
export const lastStatisticsRangeTemplate$ =
  writableStringLocalStorageSubject<StatisticsRangeTemplate>()(
    'lastStatisticsRangeTemplate',
    StatisticsRangeTemplate.MONTH
  );

export const lastStatisticsStartDate$ = writableStringLocalStorageSubject()(
  'lastStatisticsStartDate',
  ''
);

export const lastStatisticsEndDate$ = writableStringLocalStorageSubject()(
  'lastStatisticsEndDate',
  ''
);

export const lastStartDayOfWeek$ = writableNumberLocalStorageSubject()('lastStartDayOfWeek', 1);

export const lastReadingTimeDataSource$ = writableStringLocalStorageSubject<keyof BookStatistic>()(
  'lastReadingTimeDataSource',
  'readingTime'
);

export const lastCharactersDataSource$ = writableStringLocalStorageSubject<keyof BookStatistic>()(
  'lastCharactersDataSource',
  'charactersRead'
);

export const lastReadingSpeedDataSource$ = writableStringLocalStorageSubject<keyof BookStatistic>()(
  'lastReadingSpeedDataSource',
  'lastReadingSpeed'
);

export const lastPrimaryReadingDataAggregationMode$ =
  writableStringLocalStorageSubject<StatisticsReadingDataAggregationMode>()(
    'lastPrimaryReadingDataAggregationMode',
    StatisticsReadingDataAggregationMode.NONE
  );

export const confirmStatisticsDeletion$ = writableBooleanLocalStorageSubject()(
  'confirmStatisticsDeletion',
  true
);

export const lastStatisticsFilterDateRangeOnly$ = writableBooleanLocalStorageSubject()(
  'lastStatisticsFilterDateRangeOnly',
  false
);

export const lastStatisticsFilterShowSelectedTitlesOnly$ = writableBooleanLocalStorageSubject()(
  'lastStatisticsFilterShowSelectedTitlesOnly',
  false
);

export const fileCountData$ = writableSubject<Record<string, number> | undefined>(undefined);

export const bookReaderKeybindMap$ = writableSubject<BookReaderKeybindMap>({
  KeyB: BookReaderAvailableKeybind.BOOKMARK,
  b: BookReaderAvailableKeybind.BOOKMARK,
  KeyR: BookReaderAvailableKeybind.JUMP_TO_BOOKMARK,
  r: BookReaderAvailableKeybind.JUMP_TO_BOOKMARK,
  PageDown: BookReaderAvailableKeybind.NEXT_PAGE,
  pagedown: BookReaderAvailableKeybind.NEXT_PAGE,
  PageUp: BookReaderAvailableKeybind.PREV_PAGE,
  pageup: BookReaderAvailableKeybind.PREV_PAGE,
  Space: BookReaderAvailableKeybind.AUTO_SCROLL_TOGGLE,
  ' ': BookReaderAvailableKeybind.AUTO_SCROLL_TOGGLE,
  KeyA: BookReaderAvailableKeybind.AUTO_SCROLL_INCREASE,
  a: BookReaderAvailableKeybind.AUTO_SCROLL_INCREASE,
  KeyD: BookReaderAvailableKeybind.AUTO_SCROLL_DECREASE,
  d: BookReaderAvailableKeybind.AUTO_SCROLL_DECREASE,
  KeyV: BookReaderAvailableKeybind.AUTO_READER_TOGGLE,
  v: BookReaderAvailableKeybind.AUTO_READER_TOGGLE,
  KeyN: BookReaderAvailableKeybind.PREV_CHAPTER,
  n: BookReaderAvailableKeybind.PREV_CHAPTER,
  KeyM: BookReaderAvailableKeybind.NEXT_CHAPTER,
  m: BookReaderAvailableKeybind.NEXT_CHAPTER,
  KeyT: BookReaderAvailableKeybind.SET_READING_POINT,
  t: BookReaderAvailableKeybind.SET_READING_POINT,
  KeyP: BookReaderAvailableKeybind.TOGGLE_TRACKING,
  p: BookReaderAvailableKeybind.TOGGLE_TRACKING,
  KeyF: BookReaderAvailableKeybind.TOGGLE_TRACKING_FREEZE,
  f: BookReaderAvailableKeybind.TOGGLE_TRACKING_FREEZE
});

export const statisticsTabKeybindMap$ = writableSubject<StatisticsTabKeybindMap>({
  KeyT: StatisticsTabAvailableKeybind.RANGE_TEMPLATE_TOGGLE,
  t: StatisticsTabAvailableKeybind.RANGE_TEMPLATE_TOGGLE,
  KeyA: StatisticsTabAvailableKeybind.AGGREGRATION_TOGGLE,
  a: StatisticsTabAvailableKeybind.AGGREGRATION_TOGGLE
});

export const readerImageGalleryKeybindMap$ = writableSubject<ReaderImageGalleryKeybindMap>({
  PageDown: ReaderImageGalleryAvailableKeybind.NEXT_IMAGE,
  pagedown: ReaderImageGalleryAvailableKeybind.NEXT_IMAGE,
  ArrowDown: ReaderImageGalleryAvailableKeybind.NEXT_IMAGE,
  arrowdown: ReaderImageGalleryAvailableKeybind.NEXT_IMAGE,
  ArrowRight: ReaderImageGalleryAvailableKeybind.NEXT_IMAGE,
  arrowright: ReaderImageGalleryAvailableKeybind.NEXT_IMAGE,
  ArrowUp: ReaderImageGalleryAvailableKeybind.PREVIOUS_IMAGE,
  arrowup: ReaderImageGalleryAvailableKeybind.PREVIOUS_IMAGE,
  ArrowLeft: ReaderImageGalleryAvailableKeybind.PREVIOUS_IMAGE,
  arrowleft: ReaderImageGalleryAvailableKeybind.PREVIOUS_IMAGE,
  PageUp: ReaderImageGalleryAvailableKeybind.PREVIOUS_IMAGE,
  pageup: ReaderImageGalleryAvailableKeybind.PREVIOUS_IMAGE,
  Escape: ReaderImageGalleryAvailableKeybind.CLOSE,
  escape: ReaderImageGalleryAvailableKeybind.CLOSE
});

const db = browser ? createBooksDb() : import('fake-indexeddb/auto').then(() => createBooksDb());

export const database = new DatabaseService(db);

export const domainHintSeen$ = writableBooleanLocalStorageSubject()('domainHintSeen', false);

const defaultBooklistSortOptions: Record<string, SortOption> = {
  [StorageKey.BROWSER]: { property: 'lastBookOpen', direction: SortDirection.DESC },
  [StorageKey.TAURI_FS]: { property: 'lastBookOpen', direction: SortDirection.DESC }
};

export const booklistSortOptions$ = writableObjectLocalStorageSubject<Record<string, SortOption>>()(
  'booklistSortOptions',
  defaultBooklistSortOptions
);

// Migration: backfill missing StorageKey entries (e.g. TAURI_FS added after first launch)
{
  const current = booklistSortOptions$.getValue();
  let needsUpdate = false;
  for (const [key, value] of Object.entries(defaultBooklistSortOptions)) {
    if (!current[key]) {
      current[key] = value;
      needsUpdate = true;
    }
  }
  if (needsUpdate) booklistSortOptions$.next({ ...current });
}

export const verticalCustomReadingPosition$ = writableNumberLocalStorageSubject()(
  'verticalCustomReadingPosition',
  100
);

export const horizontalCustomReadingPosition$ = writableNumberLocalStorageSubject()(
  'horizontalCustomReadingPosition',
  0
);

export const isOnline$ = writableSubject<boolean>(true);

export const skipKeyDownListener$ = writableSubject<boolean>(false);

export const userFonts$ = writableArrayLocalStorageSubject<UserFont>()('userfonts', []);

// --- Dev-only console handle. Run `npm run dev` and inspect
// `window.__autobook.database.bookmarks$.subscribe(b => console.log(b))`
// to watch bookmarks observable updates live. Stripped in prod builds. ---
if (typeof window !== 'undefined' && import.meta.env.DEV) {
  (window as any).__autobook = {
    database,
    bookmarksChanged$: undefined as any, // populated below once available
    stores: {
      ttsPositions$,
      bookReaderKeybindMap$,
      lastItem$: database.lastItem$
    }
  };
  // database isn't a circular ref problem because we just exposed it above.
  (window as any).__autobook.bookmarksChanged$ = database.bookmarksChanged$;
}
