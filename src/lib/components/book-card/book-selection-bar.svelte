<script lang="ts">
  import {
    faBoxArchive,
    faBoxOpen,
    faCalendarXmark,
    faChartLine,
    faCloudArrowUp,
    faFolderMinus,
    faTrash
  } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import { fly } from 'svelte/transition';
  import type { BookActions } from '$lib/components/book-card/book-actions';
  import type { BookCardId } from '$lib/data/book-id';
  import { ARCHIVED_FILTER } from '$lib/data/library-archive';
  import { activeFolderFilter$ } from '$lib/data/library-folders';
  import { t } from '$lib/i18n';

  export let ids: BookCardId[];
  export let inFolder = false;
  export let actions: BookActions;

  $: inArchive = $activeFolderFilter$ === ARCHIVED_FILTER;
</script>

<!--
  Batch actions sit at the bottom, next to the books they act on. They used
  to live in the top-right corner of the shared header: you framed a
  selection at the bottom of a long grid and then had to travel to the far
  corner of the window to act on it — and every other page carried the
  concept for no reason.
-->
<div class="selection-actions elevation-4 bg-menu text-menu" transition:fly={{ y: 24, duration: 120 }}>
  <span class="px-2 text-sm tabular-nums opacity-80"
    >{$t('manager.selectedCount', { n: ids.length })}</span
  >
  <button
    type="button"
    class="selection-action"
    title={$t('manager.exportMenu')}
    on:click={() => actions.exportBooks(ids)}
  >
    <Fa icon={faCloudArrowUp} />
    {$t('manager.exportMenu')}
  </button>
  <!--
    Not gated on the storage source. Both actions work on reading records by
    title, and reading records live in the local database whichever source
    holds the books. The browser-only condition came across from the
    upstream web app, where the library sat in IndexedDB by default; on the
    desktop app the default is tauri-fs, so these two buttons (and the same
    entry in the right-click menu) were never shown to anyone. The reader's
    own 统计 entry filters by title the same way and never had the gate.
  -->
  <button
    type="button"
    class="selection-action"
    title={$t('manager.viewStatistics')}
    on:click={() => actions.showStatistics(ids)}
  >
    <Fa icon={faChartLine} />
    {$t('manager.action.stats')}
  </button>
  <button
    type="button"
    class="selection-action"
    title={$t('manager.deleteStatistics')}
    on:click={() => actions.deleteStatistics(ids)}
  >
    <Fa icon={faCalendarXmark} />
    {$t('manager.action.deleteStats')}
  </button>
  <button
    type="button"
    class="selection-action"
    title={inArchive
      ? $t('manager.unarchiveBooks')
      : $t('manager.archiveBooks')}
    on:click={() => actions.toggleArchive(ids)}
  >
    <Fa icon={inArchive ? faBoxOpen : faBoxArchive} />
    {inArchive
      ? $t('manager.action.unarchive')
      : $t('manager.action.archive')}
  </button>
  {#if inFolder}
    <button
      type="button"
      class="selection-action"
      title={$t('manager.removeFromFolderTitle')}
      on:click={() => actions.removeFromFolder(ids)}
    >
      <Fa icon={faFolderMinus} />
      {$t('manager.action.removeFromFolder')}
    </button>
  {/if}
  <button
    type="button"
    class="selection-action selection-action-danger"
    title={$t('manager.deleteBooks')}
    on:click={() => actions.deleteBooks(ids)}
  >
    <Fa icon={faTrash} />
    {$t('manager.action.delete')}
  </button>
</div>

<style>
  /* Floating over the grid rather than pinned in the layout: the bar appears
     and disappears with the selection, and reflowing the whole grid each time
     made the books jump under the pointer mid-selection. */
  .selection-actions {
    position: fixed;
    bottom: 1.25rem;
    left: 50%;
    transform: translateX(-50%);
    z-index: 30;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem;
    padding: 0.4rem 0.6rem;
    border-radius: 0.75rem;
    max-width: calc(100vw - 2rem);
  }

  .selection-action {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    min-height: var(--ctl-h);
    padding: 0 0.75rem;
    border-radius: var(--radius-ctl);
    font-size: var(--fs-body);
    white-space: nowrap;
    transition: background-color 0.12s ease, color 0.12s ease;
  }

  .selection-action:hover {
    background: var(--menu-foreground);
    color: var(--menu-background);
  }

  /* Danger reads as danger on hover too — the inverted hover would otherwise
     paint the delete button the same as the harmless ones. */
  .selection-action-danger:hover {
    background: color-mix(in srgb, var(--menu-danger) 16%, transparent);
    color: var(--menu-danger);
  }
</style>
