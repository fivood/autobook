<script lang="ts">
  import { faCircleQuestion } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import Popover from '../popover/popover.svelte';

  export let title: string;
  export let tooltip = '';
  export let applyHeaderClasses = true;
</script>

<section class="pb-3">
  <div class="flex">
    <h2 class="mb-2" class:text-body={applyHeaderClasses} class:font-semibold={applyHeaderClasses}>
      {#if tooltip}
        <Popover contentText={tooltip} contentStyles="padding: 0.5rem;">
          <Fa icon={faCircleQuestion} slot="icon" class="mx-2" />
          <span class="capitalize">{title}</span>
        </Popover>
      {:else}
        <span class="capitalize">{title}</span>
      {/if}
    </h2>
    <slot name="header" />
  </div>
  <div class="controls">
    <slot />
  </div>
</section>

<style>
  /* inputClasses' top margin is for a field under its own label; here it put
     fields 4px below the toggles in the same row. */
  .controls > :global(.settings-input) {
    margin-top: 0;
  }
</style>
