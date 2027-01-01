<script lang="ts">
  import DialogTemplate from '$lib/components/dialog-template.svelte';
  import Ripple from '$lib/components/ripple.svelte';
  import { buttonClasses, inputClasses, primaryButtonClasses } from '$lib/css-classes';
  import { t } from '$lib/i18n';
  import { createEventDispatcher, tick } from 'svelte';

  export let dialogHeader: string;
  export let placeholder = '';
  export let initialValue = '';
  export let confirmLabel: string | undefined = undefined;
  export let cancelLabel: string | undefined = undefined;
  /** Shown under the field. */
  export let hint = '';
  /** Confirming an empty field resolves to '' rather than to a cancel. */
  export let allowEmpty = false;
  export let resolver: (value: string | undefined) => void;

  let value = initialValue;
  let inputEl: HTMLInputElement | undefined;

  const dispatch = createEventDispatcher<{ close: void }>();

  tick().then(() => inputEl?.focus());

  function confirm() {
    close(value.trim() || (allowEmpty ? '' : undefined));
  }

  function close(result: string | undefined) {
    resolver(result);
    dispatch('close');
  }
</script>

<DialogTemplate>
  <svelte:fragment slot="header">{dialogHeader}</svelte:fragment>
  <div class="flex flex-col text-sm sm:text-base" slot="content">
    <input
      type="text"
      class={inputClasses}
      {placeholder}
      bind:value
      bind:this={inputEl}
      on:keyup={(ev) => {
        if (ev.key === 'Enter') confirm();
        if (ev.key === 'Escape') close(undefined);
      }}
    />
    {#if hint}
      <p class="mt-3 whitespace-pre-line break-words text-sm text-muted">{hint}</p>
    {/if}
  </div>
  <div class="flex grow justify-between" slot="footer">
    <button class={buttonClasses} on:click={() => close(undefined)}>
      {cancelLabel ?? $t('dialog.cancel')}
      <Ripple />
    </button>
    <button class={primaryButtonClasses} on:click={confirm}>
      {confirmLabel ?? $t('dialog.confirm')}
      <Ripple />
    </button>
  </div>
</DialogTemplate>
