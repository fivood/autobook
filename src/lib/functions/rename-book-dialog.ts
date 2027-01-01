/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, AutoBook Authors
 * All rights reserved.
 */

import TextInputDialog from '$lib/components/text-input-dialog.svelte';
import { bookIdentities$, renameBook } from '$lib/data/book-identity';
import { dialogManager } from '$lib/data/dialog-manager';
import { suggestTitle } from '$lib/functions/book-print';
import { tImmediate } from '$lib/i18n';

/** `title` is the book's own title, whatever it is shown as. */
export function openRenameDialog(title: string) {
  dialogManager.dialogs$.next([
    {
      component: TextInputDialog,
      props: {
        dialogHeader: tImmediate('rename.action'),
        initialValue: bookIdentities$.getValue().get(title)?.displayTitle || suggestTitle(title),
        placeholder: title,
        hint: tImmediate('rename.hint', { title }),
        allowEmpty: true,
        resolver: (name: string | undefined) => {
          if (name !== undefined) renameBook(title, name);
        }
      }
    }
  ]);
}
