<script lang="ts">
  import { createEventDispatcher } from 'svelte';
  import type { BookActions } from '$lib/components/book-card/book-actions';
  import type { BookCardId } from '$lib/data/book-id';
  import { ARCHIVED_FILTER } from '$lib/data/library-archive';
  import { activeFolderFilter$, folders$ } from '$lib/data/library-folders';
  import { clickOutside } from '$lib/functions/use-click-outside';
  import { keepInViewport } from '$lib/functions/use-keep-in-viewport';
  import { activateOnKeyup } from '$lib/functions/utils';
  import { t } from '$lib/i18n';

  export let x: number;
  export let y: number;
  export let ids: BookCardId[];
  export let selectMode = false;
  export let inFolder = false;
  export let isPdf = false;
  export let actions: BookActions;

  const dispatch = createEventDispatcher<{ close: void }>();

  /** 加入分类 expanded. */
  let foldersOpen = false;

  $: inArchive = $activeFolderFilter$ === ARCHIVED_FILTER;

  function run(action: (ids: BookCardId[]) => unknown) {
    const books = ids;
    dispatch('close');
    action(books);
  }
</script>

<div
  class="menu-surface menu-list context-menu"
  style="left:{x}px;top:{y}px;"
  use:clickOutside={() => dispatch('close')}
  use:keepInViewport
>
  {#if ids.length === 1}
      <div
      tabindex="0"
      role="button"
      class="menu-item"
      on:click={() => run(actions.open)}
      on:keyup={activateOnKeyup}
    >{$t('manager.context.open')}</div>
    <div
      tabindex="0"
      role="button"
      class="menu-item"
      on:click={() => run(actions.rename)}
      on:keyup={activateOnKeyup}
    >{$t('rename.action')}</div>
  {/if}
  {#if !selectMode}
    <div
      tabindex="0"
      role="button"
      class="menu-item"
      on:click={() => run(actions.startSelecting)}
      on:keyup={activateOnKeyup}
    >{$t('manager.selectMode.enter')}</div>
  {/if}
  <!--
    Categories behind one expandable row rather than a row each: the menu
    grew by one line per category. The rest mirrors the selection bar,
    so right-click and multi-select offer the same actions.
  -->
  {#if $folders$.length}
    <div
      tabindex="0"
      role="button"
      class="menu-item context-menu-submenu"
      aria-expanded={foldersOpen}
      on:click={() => (foldersOpen = !foldersOpen)}
      on:keyup={activateOnKeyup}
    >
      <span>{$t('manager.context.addToFolder')}</span>
      <span aria-hidden="true">{foldersOpen ? '▾' : '▸'}</span>
    </div>
    {#if foldersOpen}
      {#each $folders$ as folder (folder.id)}
        <div
          tabindex="0"
          role="button"
          class="menu-item context-menu-nested"
          on:click={() => run((books) => actions.addToFolder(books, folder.id))}
          on:keyup={activateOnKeyup}
        >{folder.name}</div>
      {/each}
    {/if}
  {/if}
  <div
    tabindex="0"
    role="button"
    class="menu-item"
    on:click={() => run(actions.exportBooks)}
    on:keyup={activateOnKeyup}
  >{$t('manager.exportMenu')}</div>
  {#if ids.length === 1 && isPdf}
    <div
      tabindex="0"
      role="button"
      class="menu-item"
      on:click={() => run(actions.exportText)}
      on:keyup={activateOnKeyup}
    >{$t('manager.context.exportText')}</div>
  {/if}
  <!-- Not storage-gated either; see book-selection-bar.svelte. -->
  <div
    tabindex="0"
    role="button"
    class="menu-item"
    on:click={() => run(actions.showStatistics)}
    on:keyup={activateOnKeyup}
  >{$t('manager.action.stats')}</div>
  <div
    tabindex="0"
    role="button"
    class="menu-item"
    on:click={() => run(actions.deleteStatistics)}
    on:keyup={activateOnKeyup}
  >{$t('manager.action.deleteStats')}</div>
  <div
    tabindex="0"
    role="button"
    class="menu-item"
    on:click={() => run(actions.toggleArchive)}
    on:keyup={activateOnKeyup}
  >
    {inArchive
      ? $t('manager.action.unarchive')
      : $t('manager.action.archive')}
  </div>
  {#if inFolder}
    <div
      tabindex="0"
      role="button"
      class="menu-item"
      title={$t('manager.removeFromFolderTitle')}
      on:click={() => run(actions.removeFromFolder)}
      on:keyup={activateOnKeyup}
    >{$t('manager.action.removeFromFolder')}</div>
  {/if}
  <div
    tabindex="0"
    role="button"
    class="menu-item menu-item-danger"
    on:click={() => run(actions.deleteBooks)}
    on:keyup={activateOnKeyup}
  >{$t('manager.action.delete')}</div>
</div>

<style>
  .context-menu {
    position: fixed;
    z-index: 50;
    width: 12rem;
  }

  .context-menu-submenu {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }

  .context-menu-nested {
    padding-left: 1.75rem;
  }
</style>
