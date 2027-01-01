<script lang="ts">
  import { createEventDispatcher } from 'svelte';
  import DialogTemplate from '$lib/components/dialog-template.svelte';
  import Ripple from '$lib/components/ripple.svelte';
  import { buttonClasses, primaryButtonClasses } from '$lib/css-classes';
  import { drawShareCard, type ShareCard } from '$lib/functions/share-card';
  import { t } from '$lib/i18n';

  export let card: ShareCard;
  /** Without the extension. */
  export let fileName: string;

  const dispatch = createEventDispatcher<{ close: void }>();

  let message = '';
  let canvas: HTMLCanvasElement | undefined;

  $: if (canvas) {
    const scheme = getComputedStyle(document.documentElement).getPropertyValue('--control-scheme');
    drawShareCard(canvas, card, scheme.trim() === 'dark');
  }

  const toBlob = () =>
    new Promise<Blob>((resolve, reject) => {
      canvas?.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('canvas'))), 'image/png');
    });

  async function save() {
    const url = URL.createObjectURL(await toBlob());
    const link = document.createElement('a');
    link.href = url;
    link.download = `${fileName}.png`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Revoked late: the download reads the URL after this returns.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    message = $t('stats.year.share.saved');
  }

  async function copy() {
    try {
      // The promise goes in as is: WebKit wants the write inside the click.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': toBlob() })]);
      message = $t('stats.year.share.copied');
    } catch {
      message = $t('stats.year.share.copyFailed');
    }
  }
</script>

<DialogTemplate>
  <svelte:fragment slot="header">{$t('stats.year.share.action')}</svelte:fragment>
  <div slot="content" class="share-content flex flex-col gap-3">
    <!-- svelte-ignore a11y-no-noninteractive-tabindex -->
    <div
      class="share-preview rounded"
      role="img"
      tabindex="0"
      aria-label={[card.range, ...card.sections.map(({ title }) => title)]
        .filter(Boolean)
        .join(' · ')}
    >
      <canvas bind:this={canvas} class="block w-full"></canvas>
    </div>
    <p class="text-xs text-muted">{$t('stats.year.share.hint')}</p>
    <p class="text-xs" role="status">{message}</p>
  </div>
  <div slot="footer" class="flex grow items-center justify-between">
    <button class={buttonClasses} on:click={() => dispatch('close')}>
      {$t('dialog.close')}
      <Ripple />
    </button>
    <div class="flex gap-2">
      <button class={buttonClasses} on:click={copy}>
        {$t('stats.year.share.copy')}
        <Ripple />
      </button>
      <button class={primaryButtonClasses} on:click={save}>
        {$t('stats.year.share.save')}
        <Ripple />
      </button>
    </div>
  </div>
</DialogTemplate>

<style>
  .share-content {
    width: min(28rem, 80vw);
  }
  .share-preview {
    /* Below the dialog's own 72vh cap, header and buttons included. */
    max-height: 48vh;
    overflow-y: auto;
    /* A light card on a light dialog has no edge otherwise. */
    border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
  }
</style>
