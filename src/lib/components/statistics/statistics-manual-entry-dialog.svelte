<script lang="ts">
  import { bookLabelNow, ownTitleNow } from '$lib/data/book-identity';
  import DialogTemplate from '$lib/components/dialog-template.svelte';
  import Ripple from '$lib/components/ripple.svelte';
  import { buttonClasses, inputClasses, primaryButtonClasses } from '$lib/css-classes';
  import { getDateString, getStartHoursDate } from '$lib/functions/statistic-util';
  import type { ManualStatisticEntry } from '$lib/components/statistics/statistics-types';
  import { database } from '$lib/data/store';
  import type { BooksDbManualBook } from '$lib/data/database/books-db/versions/books-db';
  import { pagePath } from '$lib/data/env';
  import { goto } from '$app/navigation';
  import { createEventDispatcher, tick, onDestroy } from 'svelte';
  import { t, tImmediate } from '$lib/i18n';

  export let existingTitles: string[] = [];
  export let startDayHoursForTracker = 0;
  /** Called once, with the final entry when the user clicks 「添加」,
   * or with undefined when they cancel. Closes the dialog. */
  export let resolver: (value: ManualStatisticEntry | undefined) => void;
  /** Optional: called for each entry when the user clicks 「保存并继续」.
   * Dialog stays open, clears only the reading-entry numeric fields,
   * keeps title + metadata + date so repeat sessions of the same book
   * are one-click away. When null, the button is hidden. */
  export let onSaveAndContinue: ((value: ManualStatisticEntry) => Promise<void>) | null = null;

  const dispatch = createEventDispatcher<{ close: void }>();

  const todayKey = getDateString(getStartHoursDate(startDayHoursForTracker));

  // ── Reading-entry fields ───────────────────────────────────────────
  let title = '';
  let dateKey = todayKey;
  let minutes: number | null = null;
  // Empty, not 0: a prefilled zero has to be deleted before typing.
  let characters: number | null = null;
  let markCompleted = false;
  let conflictStrategy: 'append' | 'overwrite' = 'append';

  // ── Book-metadata fields (v11 manualBook table) ────────────────────
  let author = '';
  let translator = '';
  let publisher = '';
  let publishedYear: number | null = null;
  let isbn = '';
  let totalCharacters: number | null = null;
  let tagsInput = '';
  let bookNotes = '';
  let coverFile: File | null = null;
  let coverPreviewUrl: string | null = null;
  let existingCoverUrl: string | null = null;
  let clearCover = false;
  let loadedMeta: BooksDbManualBook | null = null;

  let showBookMeta = false;
  let error = '';
  let titleInputEl: HTMLInputElement | undefined;
  let minutesInputEl: HTMLInputElement | undefined;
  let noteCount = 0;
  let continuing = false;
  let savedCount = 0;
  // Progress % → derives charactersRead from totalCharacters. When user
  // types characters directly the slider un-links (progressPct set to
  // null so it doesn't overwrite). Common flow for physical books where
  // the reader knows "读到 30%" but not the exact character count.
  let progressPct: number | null = null;
  let charsFieldTouched = false;

  $: if (progressPct !== null && totalCharacters && !charsFieldTouched) {
    characters = Math.round((totalCharacters * progressPct) / 100);
  }

  $: trimmedTitle = ownTitleNow(title.trim());
  $: hasConflict = !!trimmedTitle && existingTitles.includes(`${trimmedTitle}__${dateKey}`);
  $: hasBookMeta =
    !!author ||
    !!translator ||
    !!publisher ||
    !!publishedYear ||
    !!isbn ||
    !!totalCharacters ||
    !!tagsInput.trim() ||
    !!bookNotes.trim() ||
    !!coverFile ||
    !!existingCoverUrl;

  tick().then(() => titleInputEl?.focus());

  // Load existing metadata whenever the title changes (debounce via
  // Svelte reactivity — no API rate limit needed, IDB lookup is µs).
  let lastLoadedTitle = '';
  $: if (trimmedTitle && trimmedTitle !== lastLoadedTitle) {
    lastLoadedTitle = trimmedTitle;
    loadExistingMeta(trimmedTitle);
  }

  async function loadExistingMeta(t: string) {
    try {
      const meta = await database.getManualBook(t);
      if (trimmedTitle !== t) return;
      if (meta) {
        loadedMeta = meta;
        author = meta.author ?? '';
        translator = meta.translator ?? '';
        publisher = meta.publisher ?? '';
        publishedYear = meta.publishedYear ?? null;
        isbn = meta.isbn ?? '';
        totalCharacters = meta.totalCharacters ?? null;
        tagsInput = (meta.tags ?? []).join(', ');
        bookNotes = meta.notes ?? '';
        if (existingCoverUrl) URL.revokeObjectURL(existingCoverUrl);
        existingCoverUrl = meta.coverBlob ? URL.createObjectURL(meta.coverBlob) : null;
        clearCover = false;
        if (author || publisher || meta.coverBlob) showBookMeta = true;
      } else {
        // No manualBook row yet — fall back to any imported book (EPUB/
        // MOBI) with the same title. `data.characters` gets populated
        // during import; use it as the totalCharacters default so the
        // progress-% slider works on first entry. Author fallback would
        // need a schema change (data table has no author field) — defer.
        const db = await database.db;
        const dataRows = await db.getAllFromIndex('data', 'title');
        if (trimmedTitle !== t) return;
        const dataMatch = dataRows.find((b) => b.title === t);
        if (dataMatch) {
          loadedMeta = null;
          if (dataMatch.characters && !totalCharacters) {
            totalCharacters = dataMatch.characters;
            showBookMeta = true;
          }
        }
      }
    } catch (e) {
      loadedMeta = null;
    }
    // Count highlights/notes for this title — for the "在笔记本打开"
    // link. Counts by `title` field on data (imported book) join;
    // orphan highlights (manual-only) also count by their standalone
    // title field. Cheap enough to run per title change.
    try {
      const highlights = await database.getAllHighlights();
      if (trimmedTitle !== t) return;
      noteCount = highlights.filter((h) => h.bookTitle === t).length;
    } catch {
      noteCount = 0;
    }
  }

  function onProgressPctInput(ev: Event) {
    const v = parseInt((ev.currentTarget as HTMLInputElement).value, 10);
    progressPct = Number.isFinite(v) ? v : null;
    charsFieldTouched = false;
  }

  function onTotalCharsInput(ev: Event) {
    const raw = (ev.currentTarget as HTMLInputElement).value;
    if (raw === '') {
      totalCharacters = null;
      return;
    }
    const v = parseFloat(raw);
    totalCharacters = Number.isFinite(v) ? Math.round(v * 10000) : null;
  }

  function openInNotebook() {
    if (!trimmedTitle) return;
    // Notebook's search DSL from 1.16.0: `book:三体` scopes to that title.
    // We URL-encode via a search param the notebook route will read.
    goto(`${pagePath}/notebook?q=${encodeURIComponent(`book:${trimmedTitle}`)}`);
  }

  function onCoverPicked(ev: Event) {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      error = tImmediate('manual.coverNotImage');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      error = tImmediate('manual.coverTooLarge');
      return;
    }
    coverFile = file;
    if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl);
    coverPreviewUrl = URL.createObjectURL(file);
    clearCover = false;
    error = '';
  }

  function removeCover() {
    if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl);
    coverPreviewUrl = null;
    coverFile = null;
    clearCover = true;
  }

  onDestroy(() => {
    if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl);
    if (existingCoverUrl) URL.revokeObjectURL(existingCoverUrl);
  });

  function close(result?: ManualStatisticEntry) {
    resolver(result);
    dispatch('close');
  }

  async function persistBookMeta() {
    if (!trimmedTitle || !hasBookMeta) return;
    const tags = tagsInput
      .split(/[,，、\n]/)
      .map((t) => t.trim())
      .filter(Boolean);
    let coverBlob: Blob | undefined = loadedMeta?.coverBlob;
    let coverMime: string | undefined = loadedMeta?.coverMime;
    if (coverFile) {
      coverBlob = coverFile;
      coverMime = coverFile.type;
    } else if (clearCover) {
      coverBlob = undefined;
      coverMime = undefined;
    }
    await database.upsertManualBook({
      title: trimmedTitle,
      author: author.trim() || undefined,
      translator: translator.trim() || undefined,
      publisher: publisher.trim() || undefined,
      publishedYear: publishedYear ?? undefined,
      isbn: isbn.trim() || undefined,
      totalCharacters: totalCharacters ?? undefined,
      tags: tags.length ? tags : undefined,
      notes: bookNotes.trim() || undefined,
      coverBlob,
      coverMime
    });
  }

  function buildEntry(): ManualStatisticEntry | null {
    if (!trimmedTitle) {
      error = tImmediate('manual.titleRequired');
      return null;
    }
    if (!dateKey) {
      error = tImmediate('manual.dateRequired');
      return null;
    }
    if (dateKey > todayKey) {
      error = tImmediate('manual.dateInFuture');
      return null;
    }
    const readingTimeSeconds = Math.max(0, Math.round(((minutes ?? 0) as number) * 60));
    if (readingTimeSeconds <= 0) {
      error = tImmediate('manual.minutesRequired');
      return null;
    }
    const charactersRead = Math.max(0, Math.floor((characters ?? 0) as number));
    return {
      title: trimmedTitle,
      dateKey,
      readingTimeSeconds,
      charactersRead,
      markCompleted,
      conflictStrategy
    };
  }

  async function submit() {
    const entry = buildEntry();
    if (!entry) return;
    try {
      await persistBookMeta();
    } catch (e: any) {
      error = tImmediate('manual.saveBookFailed', { detail: String(e?.message ?? e) });
      return;
    }
    close(entry);
  }

  async function submitAndContinue() {
    if (!onSaveAndContinue) return;
    const entry = buildEntry();
    if (!entry) return;
    continuing = true;
    try {
      await persistBookMeta();
      await onSaveAndContinue(entry);
      savedCount += 1;
      // Clear numeric fields + advance date to tomorrow (if not already
      // today) so a "read 30min every day" logging flow is one click.
      // Keep title / metadata / all book-info fields.
      minutes = null;
      characters = null;
      markCompleted = false;
      progressPct = null;
      charsFieldTouched = false;
      error = '';
      // Advance dateKey by 1 day, capped at today.
      const [y, m, d] = dateKey.split('-').map(Number);
      const next = new Date(y, m - 1, d + 1);
      const yy = next.getFullYear();
      const mm = `${next.getMonth() + 1}`.padStart(2, '0');
      const dd = `${next.getDate()}`.padStart(2, '0');
      const nextKey = `${yy}-${mm}-${dd}`;
      if (nextKey <= todayKey) dateKey = nextKey;
      await tick();
      minutesInputEl?.focus();
    } catch (e: any) {
      error = tImmediate('manual.saveFailed', { detail: String(e?.message ?? e) });
    } finally {
      continuing = false;
    }
  }
</script>

<DialogTemplate>
  <svelte:fragment slot="header">{$t('manual.title')}</svelte:fragment>
  <div class="flex flex-col gap-3 text-sm sm:text-base w-80 sm:w-[28rem]" slot="content">
    <label class="flex flex-col">
      <span class="text-xs text-muted">{$t('manual.bookTitle')}</span>
      <input
        type="text"
        class={inputClasses}
        bind:value={title}
        bind:this={titleInputEl}
        list="manual-existing-titles"
      />
      <datalist id="manual-existing-titles">
        {#each Array.from(new Set(existingTitles.map((k) => k.split('__')[0]))) as existingTitle (existingTitle)}
          <option value={existingTitle} label={bookLabelNow(existingTitle)} />
        {/each}
      </datalist>
    </label>

    <label class="flex flex-col">
      <span class="text-xs text-muted">{$t('manual.date')}</span>
      <input type="date" class={inputClasses} max={todayKey} bind:value={dateKey} />
    </label>

    <div class="flex gap-3">
      <label class="flex flex-col flex-1 min-w-0">
        <span class="text-xs text-muted">{$t('manual.minutes')}</span>
        <input
          type="number"
          min="0"
          step="1"
          class={inputClasses}
          bind:value={minutes}
          bind:this={minutesInputEl}
        />
      </label>
      <label class="flex flex-col flex-1 min-w-0">
        <span class="text-xs text-muted">{$t('manual.chars')}</span>
        <input
          type="number"
          min="0"
          step="1"
          class={inputClasses}
          bind:value={characters}
          on:input={() => (charsFieldTouched = true)}
        />
      </label>
    </div>

    {#if totalCharacters}
      <label class="flex flex-col gap-1">
        <div class="flex items-baseline justify-between">
          <span class="text-xs text-muted">{$t('manual.progress', { pct: progressPct ?? 0 })}</span>
          <span class="text-caption text-muted">
            {$t('manual.progressChars', {
              n: (((progressPct ?? 0) * totalCharacters) / 100 / 10000).toFixed(1),
              total: (totalCharacters / 10000).toFixed(1),
              k: Math.round(((progressPct ?? 0) * totalCharacters) / 100 / 1000),
              totalK: Math.round(totalCharacters / 1000)
            })}
          </span>
        </div>
        <input
          type="range"
          min="0"
          max="100"
          step="1"
          value={progressPct ?? 0}
          on:input={onProgressPctInput}
        />
      </label>
    {/if}

    <label class="flex items-center gap-2 mt-1">
      <input type="checkbox" bind:checked={markCompleted} />
      <span>{$t('manual.markFinished')}</span>
    </label>

    {#if trimmedTitle}
      <button
        type="button"
        class="btn-text -ml-2 self-start"
        on:click={openInNotebook}
        title={$t('manual.openNotebookTitle')}
      >
        {noteCount ? $t('manual.openNotebookCount', { n: noteCount }) : $t('manual.openNotebook')}
      </button>
    {/if}

    <!-- Book metadata (collapsible) -->
    <div class="mt-2 border-t border-current/25 pt-2">
      <button
        type="button"
        class="btn-text w-full justify-between"
        on:click={() => (showBookMeta = !showBookMeta)}
      >
        <span
          >{$t('manual.bookInfo')} {hasBookMeta ? '·' : ''}
          {#if hasBookMeta}
            <span class="text-muted">{[author, publisher].filter(Boolean).join(' · ')}</span>
          {/if}</span
        >
        <span class="text-caption">{showBookMeta ? $t('manual.collapse') : $t('manual.expand')}</span>
      </button>
      {#if showBookMeta}
        <div class="flex flex-col gap-2 mt-2">
          <div class="flex gap-3">
            <label class="flex flex-col flex-1 min-w-0">
              <span class="text-caption text-muted">{$t('manual.author')}</span>
              <input type="text" class={inputClasses} bind:value={author} />
            </label>
            <label class="flex flex-col flex-1 min-w-0">
              <span class="text-caption text-muted">{$t('manual.translator')}</span>
              <input type="text" class={inputClasses} bind:value={translator} />
            </label>
          </div>
          <div class="flex gap-3">
            <label class="flex flex-col flex-[2] min-w-0">
              <span class="text-caption text-muted">{$t('manual.publisher')}</span>
              <input type="text" class={inputClasses} bind:value={publisher} />
            </label>
            <label class="flex flex-col flex-1 min-w-0">
              <span class="text-caption text-muted">{$t('manual.year')}</span>
              <input
                type="number"
                min="1000"
                max="2100"
                step="1"
                class={inputClasses}
                bind:value={publishedYear}
              />
            </label>
          </div>
          <div class="flex gap-3">
            <label class="flex flex-col flex-[2] min-w-0">
              <span class="text-caption text-muted">ISBN</span>
              <input type="text" class={inputClasses} bind:value={isbn} />
            </label>
            <label class="flex flex-col flex-1 min-w-0">
              <span class="text-caption text-muted">{$t('manual.totalChars')}</span>
              <input
                type="number"
                min="0"
                step="0.1"
                class={inputClasses}
                value={totalCharacters !== null ? totalCharacters / 10000 : ''}
                on:input={onTotalCharsInput}
              />
            </label>
          </div>
          <label class="flex flex-col">
            <span class="text-caption text-muted">{$t('manual.tags')}</span>
            <input type="text" class={inputClasses} bind:value={tagsInput} />
          </label>
          <label class="flex flex-col">
            <span class="text-caption text-muted">{$t('manual.notes')}</span>
            <textarea
              class="{inputClasses} min-h-[3rem] resize-y"
              bind:value={bookNotes}
            ></textarea>
          </label>
          <div class="flex items-start gap-3">
            <div class="flex-shrink-0">
              {#if coverPreviewUrl}
                <img src={coverPreviewUrl} alt="cover preview" class="h-24 w-16 object-cover rounded border border-current/40" />
              {:else if existingCoverUrl && !clearCover}
                <img src={existingCoverUrl} alt="existing cover" class="h-24 w-16 object-cover rounded border border-current/40" />
              {:else}
                <div class="h-24 w-16 rounded border border-dashed border-current/40 flex items-center justify-center text-caption opacity-40">
                  {$t('manual.noCover')}
                </div>
              {/if}
            </div>
            <div class="flex flex-col gap-1 flex-1">
              <span class="text-caption text-muted">{$t('manual.cover')}</span>
              <input
                type="file"
                accept="image/*"
                on:change={onCoverPicked}
                class="text-xs"
              />
              {#if coverPreviewUrl || (existingCoverUrl && !clearCover)}
                <button type="button" class="btn-text -ml-2 self-start" on:click={removeCover}>
                  {$t('manual.removeCover')}
                </button>
              {/if}
            </div>
          </div>
        </div>
      {/if}
    </div>

    {#if hasConflict}
      <div class="mt-2 rounded border border-current/40 bg-current/5 p-2 text-xs">
        <div class="mb-1 font-medium">
          {$t('manual.conflict', { date: dateKey })}
        </div>
        <label class="flex items-center gap-2">
          <input type="radio" bind:group={conflictStrategy} value="append" />
          <span>{$t('manual.append')}</span>
        </label>
        <label class="flex items-center gap-2">
          <input type="radio" bind:group={conflictStrategy} value="overwrite" />
          <span>{$t('manual.overwrite')}</span>
        </label>
      </div>
    {/if}

    {#if error}
      <div class="text-danger text-xs">{error}</div>
    {/if}
  </div>
  <div class="flex grow justify-between items-center gap-2" slot="footer">
    <button class={buttonClasses} on:click={() => close(undefined)} disabled={continuing}>
      {savedCount > 0 ? $t('manual.done') : $t('dialog.cancel')}
      <Ripple />
    </button>
    <div class="flex-1 text-center text-caption text-muted">
      {#if savedCount > 0}{$t('manual.savedCount', { n: savedCount })}{/if}
    </div>
    <div class="flex gap-2">
      {#if onSaveAndContinue}
        <button
          class={buttonClasses}
          on:click={submitAndContinue}
          disabled={continuing}
          title={$t('manual.saveContinueTitle')}
        >
          {continuing ? $t('manual.saving') : $t('manual.saveContinue')}
          <Ripple />
        </button>
      {/if}
      <button class={primaryButtonClasses} on:click={submit} disabled={continuing}>
        {$t('manual.add')}
        <Ripple />
      </button>
    </div>
  </div>
</DialogTemplate>
