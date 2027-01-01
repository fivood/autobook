<script lang="ts">
  import type { IconDefinition } from '@fortawesome/free-solid-svg-icons';
  import { t } from '$lib/i18n';
  import Fa from 'svelte-fa';

  /** `key` is whatever the page stores; only `labelKey` goes through $t. */
  export let items: { key: string; labelKey: string; icon: IconDefinition }[];
  export let active: string;
</script>

<!-- A page's sub-views, on the left like the library's folders. They used to
     sit in the top bar, which made that bar differ page to page. Sticky,
     because the statistics year view is several screens long. Starts flush
     under the 40px top bar: the page's own top margin belongs to the content
     column, or the panel reads as cut short. -->
<aside
  class="sticky top-10 flex h-[calc(100vh-2.5rem)] w-44 shrink-0 flex-col gap-1 self-start border-r-2 border-current/20 bg-current/5 py-4 pr-2 pl-3 text-sm"
>
  {#each items as item (item.key)}
    <button
      type="button"
      class="flex items-center gap-2.5 rounded px-3 py-1.5 text-left hover-soft"
      class:bg-soft-active={active === item.key}
      aria-pressed={active === item.key}
      on:click={() => (active = item.key)}
    >
      <span class="w-4 shrink-0 text-center opacity-70"><Fa icon={item.icon} /></span>
      <span class="truncate">{$t(item.labelKey)}</span>
    </button>
  {/each}
</aside>
