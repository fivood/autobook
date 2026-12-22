<script lang="ts">
  import { onMount } from 'svelte';
  import Fa from 'svelte-fa';
  import {
    faFolderOpen,
    faTrash,
    faRotateRight,
    faPen,
    faArrowRotateLeft
  } from '@fortawesome/free-solid-svg-icons';
  import { isTauri } from '$lib/data/env';
  import { dialogManager } from '$lib/data/dialog-manager';
  import ConfirmDialog from '$lib/components/confirm-dialog.svelte';
  import { fsRoot$, vaultSyncRoot$, vaultSyncLastError$ } from '$lib/data/store';
  import { pickUserDir } from '$lib/functions/pick-user-dir';
  import { t, tImmediate } from '$lib/i18n';

  interface DataPaths {
    webviewRoot: string;
    localStorageDirs: string[];
    indexeddbDirs: string[];
    indexeddbBytes: number;
    fsRoot: string;
    fsRootBytes: number;
    fsRootExists: boolean;
    defaultFsRoot: string;
    isDefaultFsRoot: boolean;
    fsRootOverlapsInstall: boolean;
    webviewDataDir: string;
    webviewBytes: number;
    isDefaultWebviewDir: boolean;
    canMoveWebviewDir: boolean;
  }

  let paths: DataPaths | undefined;
  let loading = true;
  let message = '';
  let busy = false;

  async function load() {
    if (!isTauri()) {
      loading = false;
      return;
    }
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      paths = (await invoke('get_data_paths', { fsRoot: $fsRoot$ })) as DataPaths;
    } catch (err: any) {
      message = tImmediate('dataPaths.readFail', { err: err?.message || err });
    } finally {
      loading = false;
    }
  }

  onMount(load);

  async function copyPath(p: string) {
    try {
      await navigator.clipboard.writeText(p);
      message = tImmediate('dataPaths.copied');
      setTimeout(() => (message = ''), 1500);
    } catch (err: any) {
      message = tImmediate('dataPaths.copyFail', { err: err?.message || err });
    }
  }

  async function openInExplorer(p: string) {
    if (!isTauri()) return;
    busy = true;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('open_data_folder', { path: p });
    } catch (err: any) {
      message = tImmediate('dataPaths.openFail', { err: err?.message || err });
    } finally {
      busy = false;
    }
  }

  /** Notes folder mirrored into the library. Read-only on our side, so this
   * only needs the same directory grant the picker already hands out. */
  async function pickVaultRoot() {
    if (!isTauri()) return;
    busy = true;
    try {
      const picked = await pickUserDir({ defaultPath: $vaultSyncRoot$ || undefined });
      if (picked) vaultSyncRoot$.next(picked);
    } catch (err: any) {
      message = tImmediate('dataPaths.pickFail', { err: err?.message || err });
    } finally {
      busy = false;
    }
  }

  async function pickFsRoot() {
    if (!isTauri() || !paths) return;
    busy = true;
    try {
      const picked = await pickUserDir({ defaultPath: paths.fsRoot });
      if (!picked) return;
      const nextRoot = picked;
      if (nextRoot === paths.fsRoot) return;
      const { invoke } = await import('@tauri-apps/api/core');
      if (await invoke<boolean>('library_root_overlaps_install', { path: nextRoot })) {
        message = tImmediate('dataPaths.overlapsInstallPick');
        return;
      }
      await applyFsRoot(nextRoot, paths.fsRoot, paths.fsRootExists);
    } catch (err: any) {
      message = tImmediate('dataPaths.pickFail', { err: err?.message || err });
    } finally {
      busy = false;
    }
  }

  async function applyFsRoot(nextRoot: string, prevRoot: string, prevExists: boolean) {
    // Optional one-shot migration of the old folder, then the switch. A failed
    // move keeps the old root: move_directory rolls back what it moved, so the
    // books are all still there — switching anyway showed a library missing
    // whatever hadn't made it across.
    const oldHasData = prevExists && !(await isDirEmpty(prevRoot));
    let wantMove = false;

    if (oldHasData) {
      wantMove = await new Promise<boolean>((resolver) => {
        dialogManager.dialogs$.next([
          {
            component: ConfirmDialog,
            props: {
              dialogHeader: tImmediate('dataPaths.migrate.title'),
              dialogMessage: tImmediate('dataPaths.migrate.body', {
                from: prevRoot,
                to: nextRoot
              }),
              contentStyles: 'white-space: pre-line;',
              disableCloseOnClick: true,
              resolver: (wasCanceled: boolean) => resolver(!wasCanceled)
            },
            disableCloseOnClick: true
          }
        ]);
      });
    }

    if (wantMove) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        // '' in the store means "default", but as a path it is the process's
        // working directory: restoring the default used to copy the library
        // there and then delete the original.
        const clean = await invoke<boolean>('move_directory', {
          from: prevRoot,
          to: nextRoot || paths?.defaultFsRoot
        });
        if (!clean) message = tImmediate('dataPaths.migrateLeftovers', { from: prevRoot });
      } catch (err: any) {
        message = tImmediate('dataPaths.migrateFail', { err: err?.message || err });
        return;
      }
    }

    $fsRoot$ = nextRoot;
    await load();
  }

  async function isDirEmpty(path: string): Promise<boolean> {
    if (!isTauri()) return true;
    try {
      const { readDir } = await import('@tauri-apps/plugin-fs');
      const entries = await readDir(path);
      return entries.length === 0;
    } catch {
      // If we can't read it, treat as empty — nothing meaningful to migrate.
      return true;
    }
  }

  async function restoreDefault() {
    if (!paths) return;
    const defaultRoot = paths.defaultFsRoot;
    if (paths.isDefaultFsRoot) return;
    await applyFsRoot('', paths.fsRoot, paths.fsRootExists);
    // Refresh reads the effective default; nothing else to do.
    void defaultRoot;
  }

  /** The library's own data (IndexedDB + Local Storage) — Rust moves it on
   * the next launch, since WebView2 holds it open while the app runs. */
  async function pickWebviewDir() {
    if (!paths) return;
    busy = true;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const picked = await invoke<string | null>('pick_webview_dir', {
        title: tImmediate('dataPaths.webview.pickTitle')
      });
      if (picked) await confirmWebviewMove(`${picked}\\EBWebView`, false);
    } catch (err: any) {
      message = tImmediate('dataPaths.pickFail', { err: err?.message || err });
    } finally {
      busy = false;
    }
  }

  async function confirmWebviewMove(to: string, toDefault: boolean) {
    const ok = await new Promise<boolean>((resolver) => {
      dialogManager.dialogs$.next([
        {
          component: ConfirmDialog,
          props: {
            dialogHeader: tImmediate('dataPaths.webview.confirmTitle'),
            dialogMessage: tImmediate('dataPaths.webview.confirmBody', {
              size: formatBytes(paths?.webviewBytes ?? 0),
              to
            }),
            contentStyles: 'white-space: pre-line;',
            disableCloseOnClick: true,
            resolver: (wasCanceled: boolean) => resolver(!wasCanceled)
          },
          disableCloseOnClick: true
        }
      ]);
    });
    if (!ok) return;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('schedule_webview_move', { toDefault });
    } catch (err: any) {
      message = tImmediate('dataPaths.migrateFail', { err: err?.message || err });
    }
  }

  function clearAll() {
    const header = tImmediate('dataPaths.clearAll');
    dialogManager.dialogs$.next([
      {
        component: ConfirmDialog,
        props: {
          dialogHeader: header,
          dialogMessage: tImmediate('dataPaths.clearConfirm'),
          contentStyles: 'white-space: pre-line;',
          resolver: (wasCanceled: boolean) => {
            if (wasCanceled) return;
            dialogManager.dialogs$.next([
              {
                component: ConfirmDialog,
                props: {
                  dialogHeader: header,
                  dialogMessage: tImmediate('dataPaths.clearConfirmAgain'),
                  resolver: async (wasCanceledAgain: boolean) => {
                    if (wasCanceledAgain) return;
                    busy = true;
                    try {
                      const { invoke } = await import('@tauri-apps/api/core');
                      await invoke('schedule_full_reset');
                    } catch (err: any) {
                      message = tImmediate('dataPaths.clearFail', { err: err?.message || err });
                      busy = false;
                    }
                  }
                }
              }
            ]);
          }
        }
      }
    ]);
  }

  function formatBytes(b: number): string {
    if (!b) return '0';
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
    if (b < 1024 * 1024 * 1024) return `${(b / 1024 / 1024).toFixed(1)} MB`;
    return `${(b / 1024 / 1024 / 1024).toFixed(2)} GB`;
  }
</script>

{#if !isTauri()}
  <p class="text-muted text-sm">{$t('dataPaths.desktopOnly')}</p>
{:else if loading}
  <p class="text-muted text-sm">{$t('dataPaths.loading')}</p>
{:else if paths}
  <div class="text-sm">
    <div class="grid">
      <div class="row fs-row">
        <div class="label">{$t('dataPaths.section.fs.label')}</div>
        <div class="meta">
          {paths.isDefaultFsRoot
            ? $t('dataPaths.section.fs.metaDefault', {
                status: paths.fsRootExists
                  ? formatBytes(paths.fsRootBytes)
                  : $t('dataPaths.section.fs.notCreated')
              })
            : $t('dataPaths.section.fs.metaCustom', {
                status: paths.fsRootExists
                  ? formatBytes(paths.fsRootBytes)
                  : $t('dataPaths.section.fs.notCreated')
              })}
        </div>
        <div class="path-row">
          <code class="path" title={paths.fsRoot}>{paths.fsRoot}</code>
          <button class="settings-btn settings-btn-icon" on:click={() => paths && copyPath(paths.fsRoot)} title={$t('dataPaths.copyPath')}>{$t('dataPaths.copy')}</button>
          <button class="settings-btn settings-btn-icon" on:click={() => paths && openInExplorer(paths.fsRoot)} disabled={busy} title={$t('dataPaths.openInExplorer')}>
            <Fa icon={faFolderOpen} size="xs" />
          </button>
        </div>
        <div class="fs-actions">
          <button class="settings-btn" on:click={pickFsRoot} disabled={busy}>
            <Fa icon={faPen} size="xs" /> {$t('dataPaths.section.fs.change')}
          </button>
          {#if !paths.isDefaultFsRoot}
            <button class="settings-btn" on:click={restoreDefault} disabled={busy}>
              <Fa icon={faArrowRotateLeft} size="xs" /> {$t('dataPaths.section.fs.restoreDefault')}
            </button>
          {/if}
        </div>
        {#if paths.fsRootOverlapsInstall}
          <p class="hint" style="color:var(--danger-color);">{$t('dataPaths.overlapsInstall')}</p>
        {/if}
        <p class="hint">{$t('dataPaths.section.fs.hint')}</p>
      </div>

      <div class="row">
        <div class="label">{$t('vaultSync.label')}</div>
        {#if $vaultSyncRoot$}
          <div class="path-row">
            <code class="path" title={$vaultSyncRoot$}>{$vaultSyncRoot$}</code>
            <button
              class="settings-btn settings-btn-icon"
              on:click={() => openInExplorer($vaultSyncRoot$)}
              disabled={busy}
              title={$t('dataPaths.openInExplorer')}
            >
              <Fa icon={faFolderOpen} size="xs" />
            </button>
          </div>
        {/if}
        <div class="fs-actions">
          <button class="settings-btn" on:click={pickVaultRoot} disabled={busy}>
            <Fa icon={faPen} size="xs" />
            {$vaultSyncRoot$ ? $t('vaultSync.change') : $t('vaultSync.choose')}
          </button>
          {#if $vaultSyncRoot$}
            <button class="settings-btn" on:click={() => vaultSyncRoot$.next('')} disabled={busy}>
              <Fa icon={faArrowRotateLeft} size="xs" /> {$t('vaultSync.disable')}
            </button>
          {/if}
        </div>
        <p class="hint">{$t('vaultSync.hint')}</p>
        <!-- This sync only ever runs automatically (nothing calls it with
             manual=true), so a failure has nowhere else to appear. Same
             treatment as the reading-time sync above: state it here, quietly. -->
        {#if $vaultSyncLastError$}
          <p class="hint" style="color:var(--danger-color);">
            {$t('vaultSync.autoFailed', { detail: $vaultSyncLastError$ })}
          </p>
        {/if}
      </div>

      <div class="row">
        <div class="label">{$t('dataPaths.section.library.label')}</div>
        <div class="meta">
          {$t('dataPaths.meta.idb', { size: formatBytes(paths.indexeddbBytes), n: paths.indexeddbDirs.length })}
          {#if !paths.isDefaultWebviewDir}· {$t('dataPaths.webview.custom')}{/if}
        </div>
        {#each paths.indexeddbDirs as p (p)}
          <div class="path-row">
            <code class="path" title={p}>{p}</code>
            <button class="settings-btn settings-btn-icon" on:click={() => copyPath(p)} title={$t('dataPaths.copyPath')}>{$t('dataPaths.copy')}</button>
            <button class="settings-btn settings-btn-icon" on:click={() => openInExplorer(p)} disabled={busy} title={$t('dataPaths.openInExplorer')}><Fa icon={faFolderOpen} size="xs" /></button>
          </div>
        {/each}
        {#if paths.canMoveWebviewDir}
          <div class="fs-actions">
            <button class="settings-btn" on:click={pickWebviewDir} disabled={busy}>
              <Fa icon={faPen} size="xs" /> {$t('dataPaths.webview.change')}
            </button>
            {#if !paths.isDefaultWebviewDir}
              <button
                class="settings-btn"
                on:click={() => confirmWebviewMove($t('dataPaths.webview.defaultPlace'), true)}
                disabled={busy}
              >
                <Fa icon={faArrowRotateLeft} size="xs" /> {$t('dataPaths.section.fs.restoreDefault')}
              </button>
            {/if}
          </div>
        {/if}
        <p class="hint">{$t('dataPaths.section.library.hint')}</p>
      </div>

      <div class="row">
        <div class="label">{$t('dataPaths.section.ui.label')}</div>
        <div class="meta">{$t('dataPaths.meta.localStorage')}</div>
        {#each paths.localStorageDirs as p (p)}
          <div class="path-row">
            <code class="path" title={p}>{p}</code>
            <button class="settings-btn settings-btn-icon" on:click={() => copyPath(p)} title={$t('dataPaths.copyPath')}>{$t('dataPaths.copy')}</button>
            <button class="settings-btn settings-btn-icon" on:click={() => openInExplorer(p)} disabled={busy} title={$t('dataPaths.openInExplorer')}><Fa icon={faFolderOpen} size="xs" /></button>
          </div>
        {/each}
        <p class="hint">{$t('dataPaths.section.ui.hint')}</p>
      </div>
    </div>

    <div class="actions">
      <button class="settings-btn" on:click={load} disabled={busy} title={$t('dataPaths.refreshTooltip')}>
        <Fa icon={faRotateRight} size="xs" /> {$t('dataPaths.refresh')}
      </button>
      <button class="settings-btn settings-btn-danger" on:click={clearAll} disabled={busy}>
        <Fa icon={faTrash} size="xs" /> {$t('dataPaths.clearAll')}
      </button>
      {#if message}
        <span class="message">{message}</span>
      {/if}
    </div>
  </div>
{/if}

<style>
  .grid {
    display: grid;
    grid-template-columns: 1fr;
    gap: 0.75rem;
  }
  @media (min-width: 1024px) {
    .grid {
      grid-template-columns: repeat(3, 1fr);
    }
    .fs-row {
      grid-column: 1 / -1;
    }
  }
  .row {
    display: flex;
    flex-direction: column;
    padding: 0.65rem 0.8rem;
    border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
    border-radius: 0.5rem;
    background: color-mix(in srgb, currentColor 5%, transparent);
    min-width: 0;
  }
  .label {
    font-weight: 600;
    margin-bottom: 0.15rem;
  }
  .meta {
    font-size: 0.8125rem;
    color: var(--muted-text);
    margin-bottom: 0.45rem;
  }
  .path-row {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    margin-top: 0.25rem;
    min-width: 0;
  }
  .path {
    flex: 1 1 0;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    direction: rtl;
    text-align: left;
    /* 裸 monospace 在 Windows 上会落到 MS Gothic 一类日文字体，`\` 画成 `¥` */
    font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
    font-size: 0.8125rem;
    padding: 0.25rem 0.4rem;
    background: color-mix(in srgb, currentColor 10%, transparent);
    border-radius: 0.3rem;
  }
  .fs-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    margin-top: 0.5rem;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    margin-top: 0.85rem;
  }
  .message {
    font-size: 0.8125rem;
    color: var(--muted-text);
  }
  .hint {
    font-size: 0.8125rem;
    color: var(--muted-text);
    margin: 0.45rem 0 0;
    line-height: 1.5;
  }
</style>
