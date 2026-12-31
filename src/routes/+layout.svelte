<script lang="ts">
  import { browser } from '$app/environment';
  import { onMount } from 'svelte';
  import { page } from '$app/stores';
  import DomainHint from '$lib/components/domain-hint.svelte';
  import FsReauthorize from '$lib/components/fs-reauthorize.svelte';
  import OcrMiniStatus from '$lib/components/ocr-mini-status.svelte';
  import UpdateDialog from '$lib/components/updater/update-dialog.svelte';
  import { basePath, clearConsoleOnReload, isTauri, pagePath } from '$lib/data/env';
  import { dialogManager, type Dialog } from '$lib/data/dialog-manager';
  import { checkForUpdate, pendingUpdate$ } from '$lib/functions/updater/check-for-update';
  import { recordHistoryEntry } from '$lib/functions/back-nav';
  import { syncAlwaysOnTop } from '$lib/functions/window-always-on-top';
  import { setupNativeMenus } from '$lib/functions/native-menus';
  import { afterNavigate, goto } from '$app/navigation';
  import {
    customThemes$,
    editFilePath$,
    highlightCustomColors$,
    highlightPalette$,
    highlightSlotStyles$,
    pendingLaunchFiles$,
    theme$,
    ttsShortcut$,
    ttsToggleRequest$
  } from '$lib/data/store';
  import { refreshBookIdentities } from '$lib/data/book-identity';
  import { startSyncLoop } from '$lib/data/sync/sync-manager';
  import { NAV_DESTINATIONS } from '$lib/components/merged-header-icon/merged-entries';
  import { availableThemes } from '$lib/data/theme-option';
  import { highlightSlotStyles } from '$lib/data/highlight-color';
  import { setAiFetch, setAiTimeoutText } from '$lib/data/ai/ai-client';
  import { tauriAiFetch } from '$lib/data/ai/tauri-ai-fetch';
  import { tImmediate } from '$lib/i18n';
  // ai-client can't import i18n (its node tests would break); every AI call
  // site shows err.message, so translating it here covers all of them.
  setAiTimeoutText((label, seconds) => tImmediate('ai.timeout', { label, seconds }));
  if (isTauri()) setAiFetch(tauriAiFetch);
  import {
    controlAccent,
    FORMAT_HUE,
    FORMAT_SATURATION_SCALE,
    FORMAT_STOPS_DARK,
    mutedText,
    readableOn,
    stopsForBackground,
    towardContrast
  } from '$lib/data/format-color';
  import { userFontsCacheName, type UserFont } from '$lib/data/fonts';
  import { fontFamilyGroupOne$, isOnline$, userFonts$ } from '$lib/data/store';
  import { isMobile, isMobile$ } from '$lib/functions/utils';
  import { MetaTags } from 'svelte-meta-tags';
  import '../app.scss';

  let path = '';
  let dialogs: Dialog[] = [];
  let clickOnCloseDisabled = false;
  let zIndex = '';

  $: if (browser) {
    isMobile$.next(isMobile(window));
    addUserFonts($userFonts$);
  }

  // The pages with the nav strip scroll the whole document. A scrollbar on one
  // and not the next narrowed the fixed header by its width, so every nav
  // button jumped sideways on switching. Keep its room reserved there — not
  // on the reader, which is full-bleed.
  $: if (browser) {
    const routeId = $page.route.id;
    document.documentElement.style.scrollbarGutter = NAV_DESTINATIONS.some(
      (destination) => destination.routeId === routeId
    )
      ? 'stable'
      : '';
  }

  $: if (browser) {
    const fallback =
      availableThemes.get('sage-green-theme') || availableThemes.get('light-theme') || {};
    const picked = $customThemes$[$theme$] || availableThemes.get($theme$) || fallback;
    // Merge so legacy custom themes (missing menu/button/link fields) still resolve correctly.
    const theme = { ...fallback, ...picked } as Record<string, string>;
    const s = document.documentElement.style;
    const setVar = (name: string, val: string | undefined, def?: string) => {
      s.setProperty(name, val || def || '');
    };
    setVar('--background-color', theme.backgroundColor, '#f0efe6');
    setVar('--font-color', theme.fontColor, '#405a5c');
    setVar('--menu-background', theme.menuBackgroundColor, '#2b5a69');
    setVar('--menu-foreground', theme.menuFontColor, '#f0efe6');
    setVar('--button-selected', theme.buttonSelectedColor, '#2b5a69');
    setVar('--button-border', (theme as any).buttonBorderColor, theme.buttonSelectedColor); // optional/legacy theme key not on the Theme type
    setVar('--button-hover', theme.buttonHoverColor, 'rgba(95,126,123,0.18)');
    setVar('--selection-background', theme.selectionBackgroundColor, '#5f7e7b');
    setVar('--selection-foreground', theme.selectionFontColor, '#f0efe6');
    // towardContrast: the water theme's link blue read 4.45:1 on its page.
    setVar('--link-color', towardContrast(theme.linkColor || '#2b5a69', theme.backgroundColor || '#f0efe6'));
    // Derived, never declared by a theme: each is the theme's own colour moved
    // only as far as it takes to read at AA on the surface it sits on. Pinned
    // across every built-in theme by scripts/theme-contrast-test.ts.
    const page = theme.backgroundColor || '#f0efe6';
    const menu = theme.menuBackgroundColor || '#2b5a69';
    setVar('--muted-text', mutedText(theme.fontColor || '#405a5c', page));
    setVar('--menu-muted', mutedText(theme.menuFontColor || '#f0efe6', menu));
    setVar('--danger-color', towardContrast('#d95555', page));
    setVar('--menu-danger', towardContrast('#d95555', menu));
    const selected = theme.buttonSelectedColor || '#2b5a69';
    setVar('--button-selected-text', readableOn(selected, [theme.menuFontColor || '#f0efe6', '#ffffff', '#111111']));
    // The accent behind checkboxes, sliders, progress bars and the statistics
    // charts. No theme declares one, so it was app.scss's sage green on every
    // theme; the selected-toggle colour is the theme's own "this is on".
    setVar('--accent-color', selected);
    // Highlight slot treatment. Every decision lives in `highlightSlotStyles`
    // (pure, tested); this only mirrors the result onto :root for app.scss.
    // The light/dark split reuses the same luminance test the format colours
    // use, so a custom theme is classified the same way.
    const darkPage = stopsForBackground(theme.backgroundColor) === FORMAT_STOPS_DARK;
    setVar('--control-scheme', darkPage ? 'dark' : 'light');
    setVar('--control-accent', controlAccent(selected, darkPage));
    const slotStyles = highlightSlotStyles({
      mode: $highlightPalette$,
      custom: $highlightCustomColors$.split(','),
      fontColor: theme.fontColor,
      backgroundColor: theme.backgroundColor,
      darkPage
    });
    highlightSlotStyles$.next(slotStyles);
    for (const [slot, style] of Object.entries(slotStyles)) {
      s.setProperty(`--hl-${slot}-rgb`, style.rgb);
      s.setProperty(`--hl-${slot}-alpha`, style.alpha);
      s.setProperty(`--hl-${slot}-bw`, style.underlineWidth);
      s.setProperty(`--hl-${slot}-bs`, style.underlineStyle);
      s.setProperty(`--hl-${slot}-ink`, style.ink);
    }

    // Book-format identity colors. The hue carries "which format is this";
    // the lightness/saturation stops come from whether this theme is light or
    // dark, so a custom theme gets sensible format colors without declaring
    // any. Emitted as finished hsl() values rather than raw channels so the
    // consuming CSS stays readable.
    const stops = stopsForBackground(theme.backgroundColor);
    s.setProperty('--fmt-cover-shade', String(stops.coverShade));
    for (const [name, hue] of Object.entries(FORMAT_HUE)) {
      const scale = FORMAT_SATURATION_SCALE[name] ?? 1;
      const sat = (v: number) => `${Math.round(v * scale)}%`;
      s.setProperty(`--fmt-${name}-chip-bg`, `hsl(${hue} ${sat(stops.chipBgSaturation)} ${stops.chipBgLightness}%)`);
      s.setProperty(`--fmt-${name}-chip-ring`, `hsl(${hue} ${sat(stops.chipRingSaturation)} ${stops.chipRingLightness}%)`);
      s.setProperty(`--fmt-${name}-cover-bg`, `hsl(${hue} ${sat(stops.coverBgSaturation)} ${stops.coverBgLightness}%)`);
      s.setProperty(`--fmt-${name}-cover-accent`, `hsl(${hue} ${sat(stops.coverAccentSaturation)} ${stops.coverAccentLightness}%)`);
    }
  }

  if (clearConsoleOnReload && import.meta.hot) {
    // eslint-disable-next-line no-console
    import.meta.hot.on('vite:beforeUpdate', () => console.clear());
  }

  function addUserFonts(userFonts: UserFont[]) {
    let styleContent = '';

    for (let index = 0, { length } = userFonts; index < length; index += 1) {
      const userFont = userFonts[index];
      const ext = userFont.fileName.split('.').pop() || '';

      let format = '';

      switch (ext) {
        case 'otf':
          format = 'opentype';
          break;
        case 'ttf':
          format = 'truetype';
          break;
        default:
          format = ext;
          break;
      }

      styleContent += `@font-face{font-family: '${userFont.name}';font-style: normal;font-weight: 400;font-display: swap;src: local(''), url('${userFont.path}') format('${format}')}\n`;
    }

    let styleElement = document.getElementById(userFontsCacheName);

    if (!styleContent) {
      styleElement?.remove();
      return;
    }

    const textNode = document.createTextNode(styleContent);

    if (styleElement) {
      styleElement.replaceChild(textNode, styleElement.childNodes[0]);
    } else {
      styleElement = document.createElement('style');
      styleElement.id = userFontsCacheName;

      styleElement.appendChild(textNode);
      document.head.append(styleElement);
    }
  }

  function closeAllDialogs() {
    dialogManager.dialogs$.next([]);
    clickOnCloseDisabled = false;
    zIndex = '';
  }

  function handleDialogKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && dialogs.length > 0 && !clickOnCloseDisabled) {
      event.preventDefault();
      closeAllDialogs();
    }
  }

  // Remove only the dialog that dispatched 'close' (by identity), not the whole
  // stack. This lets a dialog's resolver push a follow-up dialog before close
  // fires — closeAllDialogs would wipe that just-pushed dialog (the chaining bug
  // that kept settings-data-paths' double-confirm on native confirm()).
  function removeDialog(closing: Dialog) {
    dialogManager.dialogs$.next(dialogs.filter((d) => d !== closing));
  }

  dialogManager.dialogs$.subscribe((d) => {
    clickOnCloseDisabled = d[0]?.disableCloseOnClick ?? false;
    // A bare '<div/>' is not a dialog but the dimming backdrop a z-60 drawer
    // (TOC, reading tracker, statistics panels) pushes under itself. At the
    // modal z-200 it covered those drawers and swallowed every click on them.
    zIndex = d[0]?.zIndex ?? (d[0]?.component === '<div/>' ? '50' : '');
    dialogs = d;
  });

  page.subscribe((p) => (path = p.url.pathname));

  afterNavigate(({ to }) => {
    if (to?.url) recordHistoryEntry(to.url);
  });

  /** What Rust has to say about this launch's data-folder move or fallback
   * (data moved, move failed, custom folder missing). */
  async function showWebviewNotice() {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const notice = await invoke<string | null>('take_webview_notice');
      if (!notice) return;
      const { message } = await import('@tauri-apps/plugin-dialog');
      await message(notice, { title: 'AutoBook' });
    } catch (err) {
      console.warn('[webview-dir] notice failed', err);
    }
  }

  onMount(async () => {
    // Always, not only with sync on: the loop also records statistics
    // deletions, which a later enable would otherwise pull straight back.
    if (browser) startSyncLoop();
    refreshBookIdentities().catch(() => {});
    if (!isTauri()) return;

    syncAlwaysOnTop();
    setupNativeMenus();
    showWebviewNotice();

    // Books opened via file association / CLI: queue paths and land on the
    // manager, which performs the actual import.
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const { listen } = await import('@tauri-apps/api/event');

      const queueLaunchFiles = (paths: string[]) => {
        if (!paths?.length) return;
        // Markdown opened from Explorer is a scratch file to edit, not a book
        // to keep: it opens in the editor and is never imported. Books in the
        // same batch still queue, and import next time /manage mounts.
        // ponytail: one editor, so only the first .md of a batch opens.
        const isMd = (p: string) => /\.(md|markdown)$/i.test(p);
        const books = paths.filter((p) => !isMd(p));
        const md = paths.find(isMd);
        if (books.length) pendingLaunchFiles$.next([...pendingLaunchFiles$.getValue(), ...books]);
        // On a cold start we are still on `/`, which only redirects. Leaving
        // it in history put a dead page behind the editor: 返回 went back to
        // `/`, which refuses to redirect while editFilePath$ is set, and the
        // window stayed blank. From any real page, push so 返回 returns there.
        const replaceState = path === `${pagePath}/` || path === pagePath;
        if (md) {
          editFilePath$.next(md);
          goto(`${pagePath}/edit`, { replaceState });
        } else {
          goto(`${pagePath}/manage`, { replaceState });
        }
      };

      // `open-files` is only a nudge; the paths always come from the Rust-side
      // queue, so a file that arrived before this listener existed is not lost
      // and one that arrived after is not taken twice.
      const drainLaunchFiles = async () => queueLaunchFiles(await invoke<string[]>('take_launch_files'));
      await listen('open-files', drainLaunchFiles);
      await drainLaunchFiles();

      // Tray + global shortcut fan into the same store; per-page handlers
      // subscribe and act when they can (e.g. /b toggles TTS).
      listen('tts-toggle', () => ttsToggleRequest$.next(Date.now()));

      // Apply current shortcut and keep it in sync with user changes.
      // BehaviorSubject.subscribe fires synchronously with the current value,
      // so we don't need (and must not add) a separate initial invoke — a second
      // parallel `unregister_all + register` races the first and the second
      // register hits "HotKey already registered".
      ttsShortcut$.subscribe((accel) =>
        invoke('set_tts_shortcut', { accelerator: accel }).catch((err) =>
          console.warn('[tts-shortcut] register failed:', err)
        )
      );
    } catch (err) {
      console.warn('[launch-files] init failed:', err);
    }

    try {
      const update = await checkForUpdate();
      if (update) {
        pendingUpdate$.set(update);
        // Backdrop/Escape close is disabled — a mid-download dismissal would
        // leave the download running invisibly. The dialog's own "later" /
        // "close" button is the only way out (guarded by phase in the dialog).
        dialogManager.dialogs$.next([
          { component: UpdateDialog, props: { update }, disableCloseOnClick: true }
        ]);
      }
    } catch (err) {
      // silent — no banner on check failure
      console.warn('[updater] check failed:', err);
    }
  });
</script>

<svelte:window bind:online={$isOnline$} on:keydown={handleDialogKeydown} />

<MetaTags
  title="AutoBook"
  description="本地化电子书阅读器，支持自动打字机播放、本地文件存储与桌面端自动更新"
  canonical="{basePath}{path !== '/' ? path : ''}"
  openGraph={{
    type: 'website',
    images: [
      {
        url: `${basePath}/icons/regular-icon@512x512.png`,
        width: 512,
        height: 512
      }
    ]
  }}
/>

<slot />

<OcrMiniStatus />

{#if dialogs.length > 0}
  <!-- Modal dialogs sit above every transient overlay (TOC/highlight drawers
       z-60, dict popup z-80, notebook/editor modals z-90/95, toast z-100) so a
       confirm never renders behind an open drawer. -->
  <div class="writing-horizontal-tb fixed inset-0 z-[200] h-full w-full" style:z-index={zIndex}>
    <div
      aria-hidden="true"
      class="tap-highlight-transparent absolute inset-0 bg-black/[.32]"
      on:click={() => {
        if (!clickOnCloseDisabled) {
          closeAllDialogs();
        }
      }}
    />

    <div
      class="relative top-[38%] left-1/2 inline-block max-w-[80vw] -translate-x-1/2 -translate-y-1/2"
    >
      {#each dialogs as dialog}
        {#if typeof dialog.component === 'string'}
          {@html dialog.component}
        {:else}
          <svelte:component this={dialog.component} {...dialog.props} on:close={() => removeDialog(dialog)} />
        {/if}
      {/each}
    </div>
  </div>
{/if}

<span style={`font-family: ${$fontFamilyGroupOne$ || 'Noto Serif JP'}`} />

<DomainHint />

<FsReauthorize />
