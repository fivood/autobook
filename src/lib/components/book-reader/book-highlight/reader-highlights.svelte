<script lang="ts">
  import { createEventDispatcher, onMount } from 'svelte';
  import DictPopup from '$lib/components/dict/dict-popup.svelte';
  import MessageDialog from '$lib/components/message-dialog.svelte';
  import HighlightContextMenu from './highlight-context-menu.svelte';
  import HighlightMemoCard from './highlight-memo-card.svelte';
  import HighlightMemoDialog from './highlight-memo-dialog.svelte';
  import HighlightSidebar from './highlight-sidebar.svelte';
  import {
    highlights$ as hlStore$,
    addHighlight as addHl,
    updateHighlight as updateHl,
    removeHighlight as removeHl
  } from './highlight-manager';
  import { getHighlightIdFromElement, rangeToOffsets, scrollToHighlight } from './highlight-renderer';
  import { extractSentence } from '$lib/data/ai/gloss';
  import type { BooksDbHighlight, HighlightSlot } from '$lib/data/database/books-db/versions/books-db';
  import { dialogManager } from '$lib/data/dialog-manager';
  import { highlightSidebarOpen$, skipKeyDownListener$ } from '$lib/data/store';
  import type { ReaderSection } from '$lib/functions/rebase-sections';
  import { tImmediate } from '$lib/i18n';

  // Everything the reader does with a selection or an existing highlight.
  // Painting the marks stays in the page: it is tied to the book load and to
  // the ?hl= jump that the bookmark restore also reads.

  export let sections: ReaderSection[] = [];
  export let bookTitle = '';
  export let aiAvailable = false;
  /** Bound: Esc and the reader's other panels close the lookup card too. */
  export let dictPopupOpen = false;

  const dispatch = createEventDispatcher<{
    askAi: string;
    startHere: void;
    sidebarClose: void;
  }>();

  let hlMenuVisible = false;
  let hlMenuX = 0;
  let hlMenuY = 0;
  let hlMenuMode: 'create' | 'edit' = 'create';
  let hlEditTarget: BooksDbHighlight | undefined;
  let hlPendingColor: HighlightSlot = '1';
  let hlPendingRange: Range | undefined;
  let hlMemoDialogOpen = false;
  let hlMemoText = '';
  let hlMemoSelectedText = '';
  let hlMemoTags: string[] = [];
  let dictPopupWord = '';
  let dictPopupSentence = '';
  let dictPopupX = 0;
  let dictPopupY = 0;

  function handleGlobalContextMenu(ev: MouseEvent) {
    const target = ev.target as HTMLElement;
    if (!target.closest('.book-content')) return;
    // Page images (PDF scan pages, comic pages) own their own context menu —
    // the per-page OCR re-run. Highlights only apply to text, so skip the
    // highlight logic here and let PdfPageContextMenu handle the event. Between
    // the lines of an OCR'd page the press lands on its text layer instead.
    if (target.closest('img.pdf-page-img, img.book-page-image') || target.classList.contains('pdf-text-layer')) return;
    handleBookContentContextMenu(ev);
  }

  function handleGlobalClick(ev: MouseEvent) {
    const target = ev.target as HTMLElement;
    if (!target.closest('.book-content')) return;
    handleBookContentClick(ev);
  }

  // --- Memo hover card -------------------------------------------------
  let memoCardAnchor: { left: number; right: number; top: number; bottom: number } | undefined;
  let memoCardText = '';
  let memoCardTags: string[] = [];

  /** Only marks carrying `data-hl-memo` are worth a store lookup. */
  function handleGlobalMouseOver(ev: MouseEvent) {
    const target = ev.target as HTMLElement | null;
    const mark = target?.closest?.('mark[data-hl-memo]') as HTMLElement | null;
    if (!mark || !mark.closest('.book-content')) {
      if (memoCardAnchor) memoCardAnchor = undefined;
      return;
    }
    const id = getHighlightIdFromElement(mark);
    if (id === undefined) return;
    const hl = $hlStore$.find((h) => h.id === id);
    if (!hl?.memo) return;
    const r = mark.getBoundingClientRect();
    memoCardText = hl.memo;
    memoCardTags = hl.tags || [];
    memoCardAnchor = { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  }

  onMount(() => {
    document.addEventListener('contextmenu', handleGlobalContextMenu);
    document.addEventListener('click', handleGlobalClick);
    document.addEventListener('mouseover', handleGlobalMouseOver);
    // The card is anchored in viewport coordinates, so any scroll invalidates
    // it. Hiding is cheaper and less jumpy than repositioning mid-scroll.
    const hide = () => (memoCardAnchor = undefined);
    window.addEventListener('scroll', hide, true);
    return () => {
      document.removeEventListener('contextmenu', handleGlobalContextMenu);
      document.removeEventListener('click', handleGlobalClick);
      document.removeEventListener('mouseover', handleGlobalMouseOver);
      window.removeEventListener('scroll', hide, true);
    };
  });

  function getBookContentEl(): HTMLElement | null {
    return document.querySelector('.book-content');
  }

  function handleBookContentContextMenu(ev: MouseEvent) {
    const target = ev.target as HTMLElement;
    const existingHlId = getHighlightIdFromElement(target);

    if (existingHlId !== undefined) {
      ev.preventDefault();
      const hl = $hlStore$.find((h) => h.id === existingHlId);
      if (!hl) return;
      hlEditTarget = hl;
      hlMenuMode = 'edit';
      hlMenuX = ev.clientX;
      hlMenuY = ev.clientY;
      hlMenuVisible = true;
      return;
    }

    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) return;

    ev.preventDefault();
    hlPendingRange = sel.getRangeAt(0);
    hlMenuMode = 'create';
    hlMenuX = ev.clientX;
    hlMenuY = ev.clientY;
    hlMenuVisible = true;
  }

  function handleBookContentClick(ev: MouseEvent) {
    const target = ev.target as HTMLElement;
    const existingHlId = getHighlightIdFromElement(target);
    if (existingHlId === undefined) return;

    const hl = $hlStore$.find((h) => h.id === existingHlId);
    if (!hl) return;
    hlEditTarget = hl;
    hlMenuMode = 'edit';
    hlMenuX = ev.clientX;
    hlMenuY = ev.clientY;
    hlMenuVisible = true;
  }

  async function handleHlColor(color: HighlightSlot) {
    const container = getBookContentEl();
    if (!container) return;

    if (hlMenuMode === 'create' && hlPendingRange) {
      const offsets = rangeToOffsets(container, hlPendingRange);
      if (!offsets) return;
      const text = hlPendingRange.toString();
      await addHl(offsets.start, offsets.end, text, color);
      window.getSelection()?.removeAllRanges();
      hlPendingRange = undefined;
    } else if (hlMenuMode === 'edit' && hlEditTarget) {
      await updateHl(hlEditTarget.id, { color });
    }

    hlMenuVisible = false;
    hlEditTarget = undefined;
  }

  function handleHlMemoRequest() {
    if (hlMenuMode === 'create' && hlPendingRange) {
      hlMemoSelectedText = hlPendingRange.toString();
      hlMemoText = '';
      hlMemoTags = [];
      hlPendingColor = '1';
      hlMemoDialogOpen = true;
      skipKeyDownListener$.next(true);
    }
    hlMenuVisible = false;
  }

  /** The text the toolbar is acting on: the pending selection when creating,
   *  the stored highlight's own text when it was opened on an existing one. */
  function hlMenuText() {
    if (hlMenuMode === 'create') return hlPendingRange?.toString() ?? '';
    return hlEditTarget?.text ?? '';
  }

  async function handleHlCopy() {
    const text = hlMenuText();
    hlMenuVisible = false;
    hlEditTarget = undefined;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch (error: any) {
      // The async Clipboard API refuses whenever the document isn't the focused
      // one ("Document is not focused") — measured on this WebView. The old
      // synchronous copy command has no such condition, so it is the fallback,
      // and only a failure of both is worth telling the reader about.
      if (!copyViaCommand(text)) {
        dialogManager.dialogs$.next([
          {
            component: MessageDialog,
            props: { title: tImmediate('highlight.copyFailed'), message: error?.message ?? String(error) }
          }
        ]);
      }
    }
  }

  function copyViaCommand(text: string) {
    const selection = window.getSelection();
    const kept = selection && selection.rangeCount ? selection.getRangeAt(0) : undefined;
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {
      // Unsupported command: reported to the caller as not copied.
    }
    area.remove();
    // Selecting the textarea took the reader's own selection away.
    if (kept && selection) {
      selection.removeAllRanges();
      selection.addRange(kept);
    }
    return copied;
  }

  function handleHlLookup() {
    if (!hlPendingRange) {
      hlMenuVisible = false;
      return;
    }
    const text = hlPendingRange.toString().trim();
    if (!text) {
      hlMenuVisible = false;
      return;
    }
    dictPopupWord = text;
    dictPopupSentence = extractSelectionSentence(hlPendingRange, text);
    dictPopupX = hlMenuX;
    dictPopupY = hlMenuY + 30;
    dictPopupOpen = true;
    hlMenuVisible = false;
  }

  /**
   * Grab the sentence around a selection for the contextual gloss. Walks up to
   * the nearest block-level ancestor rather than using the text node alone,
   * because inline markup (ruby, emphasis, links) routinely splits a sentence
   * across several text nodes. Returns '' when the sentence can't be recovered;
   * the gloss then falls back to word-only, and the dictionary is unaffected.
   */
  function extractSelectionSentence(range: Range, selected: string): string {
    try {
      let node: Node | null = range.commonAncestorContainer;
      if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
      let block = node as HTMLElement | null;
      while (
        block &&
        block.parentElement &&
        (block.textContent || '').length < selected.length + 40
      ) {
        block = block.parentElement;
      }
      const text = (block?.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text) return '';
      const at = text.indexOf(selected);
      return extractSentence(text, at >= 0 ? at : 0);
    } catch {
      // Detached ranges and cross-document nodes both land here; a missing
      // sentence only downgrades the gloss, so it is not worth surfacing.
      return '';
    }
  }

  function handleHlAskAi() {
    const text = hlMenuText().trim();
    hlMenuVisible = false;
    hlEditTarget = undefined;
    if (text) dispatch('askAi', text);
  }

  function handleHlStartHere() {
    hlMenuVisible = false;
    dispatch('startHere');
  }

  function handleHlEditMemoRequest() {
    if (hlEditTarget) {
      hlMemoSelectedText = hlEditTarget.text;
      hlMemoText = hlEditTarget.memo;
      hlMemoTags = hlEditTarget.tags || [];
      skipKeyDownListener$.next(true);
      hlMemoDialogOpen = true;
    }
    hlMenuVisible = false;
  }

  async function handleHlMemoSave(payload: { memo: string; tags: string[] }) {
    const { memo, tags } = payload;
    const container = getBookContentEl();
    if (!container) return;

    if (hlEditTarget) {
      await updateHl(hlEditTarget.id, { memo, tags });
      hlEditTarget = undefined;
    } else if (hlPendingRange) {
      const offsets = rangeToOffsets(container, hlPendingRange);
      if (offsets) {
        const text = hlPendingRange.toString();
        await addHl(offsets.start, offsets.end, text, hlPendingColor, memo, tags);
      }
      window.getSelection()?.removeAllRanges();
      hlPendingRange = undefined;
    }

    hlMemoDialogOpen = false;
    skipKeyDownListener$.next(false);
  }

  async function handleHlDelete() {
    if (!hlEditTarget) return;
    await removeHl(hlEditTarget.id);
    hlEditTarget = undefined;
    hlMenuVisible = false;
  }

  function handleHlNavigate(hl: BooksDbHighlight) {
    const container = getBookContentEl();
    if (!container) return;
    scrollToHighlight(container, hl);
    highlightSidebarOpen$.next(false);
  }

  async function handleHlSidebarDelete(hl: BooksDbHighlight) {
    await removeHl(hl.id);
  }

  function handleHlSidebarEditMemo(hl: BooksDbHighlight) {
    hlEditTarget = hl;
    hlMemoSelectedText = hl.text;
    hlMemoText = hl.memo;
    hlMemoTags = hl.tags || [];
    skipKeyDownListener$.next(true);
    hlMemoDialogOpen = true;
  }
</script>

{#if $highlightSidebarOpen$}
  <HighlightSidebar
    highlights={$hlStore$}
    {sections}
    on:navigate={({ detail }) => handleHlNavigate(detail)}
    on:editMemo={({ detail }) => handleHlSidebarEditMemo(detail)}
    on:delete={({ detail }) => handleHlSidebarDelete(detail)}
    on:close={() => dispatch('sidebarClose')}
  />
{/if}

<HighlightContextMenu
  x={hlMenuX}
  y={hlMenuY}
  visible={hlMenuVisible}
  mode={hlMenuMode}
  hasMemo={hlEditTarget?.memo ? true : false}
  {aiAvailable}
  on:color={({ detail }) => handleHlColor(detail)}
  on:memo={handleHlMemoRequest}
  on:editMemo={handleHlEditMemoRequest}
  on:lookup={handleHlLookup}
  on:startHere={handleHlStartHere}
  on:copy={handleHlCopy}
  on:askAi={handleHlAskAi}
  on:delete={handleHlDelete}
  on:close={() => { hlMenuVisible = false; hlEditTarget = undefined; }}
/>

{#if dictPopupOpen}
  <DictPopup
    word={dictPopupWord}
    sentence={dictPopupSentence}
    {bookTitle}
    x={dictPopupX}
    y={dictPopupY}
    on:close={() => (dictPopupOpen = false)}
  />
{/if}

{#if hlMemoDialogOpen}
  <HighlightMemoDialog
    memo={hlMemoText}
    selectedText={hlMemoSelectedText}
    tags={hlMemoTags}
    on:save={({ detail }) => handleHlMemoSave(detail)}
    on:cancel={() => { hlMemoDialogOpen = false; hlEditTarget = undefined; skipKeyDownListener$.next(false); }}
  />
{/if}

<HighlightMemoCard anchor={memoCardAnchor} memo={memoCardText} tags={memoCardTags} />
