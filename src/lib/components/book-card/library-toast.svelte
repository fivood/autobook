<script lang="ts">
  import { faCheck } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import { t } from '$lib/i18n';

  /** The selection bar is on screen. */
  export let raised = false;

  let toastMessage = '';
  let toastVisible = false;
  let toastUndo: (() => void | Promise<void>) | null = null;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;

  /** A toast with an undo stays up longer — 1.8s is not enough to read a
   *  message, decide, and reach the button. */
  export function flash(message: string, undo?: () => void | Promise<void>) {
    toastMessage = message;
    toastUndo = undo ?? null;
    toastVisible = true;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(
      () => {
        toastVisible = false;
        toastUndo = null;
      },
      undo ? 6000 : 1800
    );
  }

  async function runToastUndo() {
    const undo = toastUndo;
    toastVisible = false;
    toastUndo = null;
    clearTimeout(toastTimer);
    await undo?.();
  }
</script>

{#if toastVisible}
  <!-- Lifted above the selection bar when that is on screen; both are
       bottom-centred and they used to land on top of each other. -->
  <div
    class="fixed left-1/2 z-[100] -translate-x-1/2 transform"
    class:pointer-events-none={!toastUndo}
    style="transition: opacity 200ms ease; bottom: {raised ? '5.5rem' : '1.5rem'};"
  >
    <div class="flex items-center gap-2 rounded-full bg-menu px-4 py-2 text-menu shadow-lg">
      <Fa icon={faCheck} />
      <span class="text-sm">{toastMessage}</span>
      {#if toastUndo}
        <button
          type="button"
          class="rounded-full px-2 py-0.5 text-sm underline underline-offset-2 hover-menu-inverted"
          on:click={runToastUndo}
        >{$t('manager.undo')}</button>
      {/if}
    </div>
  </div>
{/if}
