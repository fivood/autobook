<script lang="ts">
  import { shownTitle$ } from '$lib/data/book-identity';
  import { createEventDispatcher } from 'svelte';
  import BookTextEditorDialog from '$lib/components/book-reader/book-text-editor-dialog.svelte';
  import MessageDialog from '$lib/components/message-dialog.svelte';
  import type { BooksDbBookData } from '$lib/data/database/books-db/versions/books-db';
  import { dialogManager } from '$lib/data/dialog-manager';
  import type { BaseStorageHandler } from '$lib/data/storage/handler/base-handler';
  import { autoReplication$, database } from '$lib/data/store';
  import {
    formatTextSource,
    getEditableTextFormat,
    recoverTextSource,
    type EditableTextFormat
  } from '$lib/functions/file-loaders/text-source';
  import { AutoReplicationType } from '$lib/functions/replication/replication-options';
  import { tImmediate } from '$lib/i18n';

  export let book: BooksDbBookData | undefined;
  export let externalStorageHandler: BaseStorageHandler | undefined;

  const dispatch = createEventDispatcher<{
    open: void;
    /** Fired before the reload: the formatted-book cache belongs to the page. */
    saved: void;
  }>();

  let opened = false;
  let saving = false;
  let editorSource = '';
  let editorOriginal: string | undefined;
  let recovered = false;
  let editorFormat: EditableTextFormat = 'markdown';

  export function open() {
    if (!book) return;
    const format = getEditableTextFormat(book);
    if (!format) return;
    // Vault-synced books are read-only here: the file is authoritative, so the
    // next scan would overwrite whatever was typed in.
    if (book.sourcePath) {
      dialogManager.dialogs$.next([
        {
          component: MessageDialog,
          props: {
            title: tImmediate('bookEditor.saveFailedTitle'),
            message: tImmediate('vaultSync.editDisabled')
          }
        }
      ]);
      return;
    }

    dispatch('open');
    editorFormat = format;
    recovered = typeof book.sourceText !== 'string';
    editorSource = book.sourceText ?? recoverTextSource(book.elementHtml || '', format);
    editorOriginal = book.sourceTextOriginal;
    opened = true;
  }

  async function save(source: string) {
    const visibleBook = book;
    if (!visibleBook || saving) return;

    saving = true;
    try {
      const current = await database.getData(visibleBook.id);
      if (!current) throw new Error('Book data is no longer available');

      const format = getEditableTextFormat(current);
      if (!format) throw new Error('Only Markdown and TXT books can be edited');

      const currentSource =
        current.sourceText ?? recoverTextSource(current.elementHtml || '', format);
      const formatted = formatTextSource(source, format);
      const now = Date.now();
      const updated: BooksDbBookData = {
        ...current,
        sourceText: source,
        sourceTextOriginal: current.sourceTextOriginal ?? currentSource,
        elementHtml: formatted.elementHtml,
        characters: formatted.characters,
        sections: formatted.sections,
        lastBookModified: now
      };

      const shouldWriteExternal =
        !!externalStorageHandler &&
        (!!updated.storageSource ||
          $autoReplication$ === AutoReplicationType.Up ||
          $autoReplication$ === AutoReplicationType.All);

      // For an external-storage book, write the canonical bookdata archive
      // before updating the local cache. This prevents a stale disk copy from
      // winning on the next launch if the external write fails.
      if (shouldWriteExternal && externalStorageHandler) {
        const { id: _id, ...externalBookData } = updated;
        externalStorageHandler.startContext({
          id: updated.id,
          title: updated.title,
          imagePath: updated.coverImage
        });
        await externalStorageHandler.saveBook(externalBookData, true);
      }

      const db = await database.db;
      await db.put('data', updated);
      dispatch('saved');
      opened = false;

      // Recreate the reader's section managers and text indexes from the new
      // source. The route is client-only, so a local reload is deterministic
      // and avoids leaving stale highlight/range objects alive.
      window.location.reload();
    } catch (error: any) {
      dialogManager.dialogs$.next([
        {
          component: MessageDialog,
          props: {
            title: tImmediate('bookEditor.saveFailedTitle'),
            message: tImmediate('bookEditor.saveFailed', {
              error: error?.message || String(error)
            })
          }
        }
      ]);
    } finally {
      saving = false;
    }
  }
</script>

{#if opened && book}
  <BookTextEditorDialog
    bookTitle={$shownTitle$(book.title)}
    source={editorSource}
    originalSource={editorOriginal}
    format={editorFormat}
    recoveredFromHtml={recovered}
    {saving}
    on:save={({ detail }) => save(detail.source)}
    on:cancel={() => (opened = false)}
  />
{/if}
