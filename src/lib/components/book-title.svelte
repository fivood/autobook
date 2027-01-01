<!--
  A book's name plus its format, for the statistics: an EPUB and a MOBI of one
  book are two rows there. Truncates the name and keeps the format visible.
-->
<script lang="ts">
  import { bookFormatSuffix$, shownTitle$ } from '$lib/data/book-identity';

  /** The book's own title, not the name it is shown under. */
  export let title: string;

  $: name = $shownTitle$(title);
  $: format = $bookFormatSuffix$(title);
</script>

<span class="flex min-w-0 items-baseline gap-1.5" title={format ? `${name} · ${format}` : name}>
  <span class="truncate">{name}</span>
  {#if format}<span class="shrink-0 text-caption text-muted">{format}</span>{/if}
</span>
