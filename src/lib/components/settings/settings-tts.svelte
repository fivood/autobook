<script lang="ts">
  import { browser } from '$app/environment';
  import { onDestroy } from 'svelte';
  import ButtonToggleGroup from '$lib/components/button-toggle-group/button-toggle-group.svelte';
  import Ripple from '$lib/components/ripple.svelte';
  import SettingsItemGroup from '$lib/components/settings/settings-item-group.svelte';
  import SettingsSectionHeader from '$lib/components/settings/settings-section-header.svelte';
  import { hasSystemSapi, isTauri } from '$lib/data/env';
  import { edgeFallbackVoice, getEdgeVoiceGroups, getEdgeVoiceIds } from '$lib/data/edge-voices';
  import {
    getDefaultKokoroVoice,
    getKokoroVoiceGroups,
    getKokoroVoices
  } from '$lib/data/kokoro-voices';
  import {
    autoScrollStopAtChapter$,
    kokoroAccepted$,
    kokoroLoadStatus$,
    kokoroModel$,
    kokoroVoiceId$,
    readerVoiceUri$,
    ttsCustomActivePreset$,
    ttsCustomAudioPath$,
    ttsCustomBody$,
    ttsCustomEndpoint$,
    ttsCustomHeaders$,
    ttsCustomMethod$,
    ttsCustomPresetStates$,
    ttsCustomProxyUrl$,
    ttsEdgeProxyUrl$,
    ttsEdgeVoiceId$,
    ttsEngine$,
    ttsSapiVoiceId$,
    ttsShortcut$,
    ttsStartStrategy$,
    ttsVoiceByLang$,
    type KokoroModelId
  } from '$lib/data/store';
  import { checkVoiceSelection } from '$lib/data/tts/voice-availability';
  import { pickWebVoice, voiceSpeaks } from '$lib/data/tts/web-voice-pick';
  import {
    ENGINE_SLOT,
    KOKORO_MODEL_SLOT,
    LANG_TAG,
    PREVIEW_TEXT,
    TTS_LANGS,
    langSlotOf,
    pickVoice,
    setVoiceForLang,
    type TtsLang
  } from '$lib/data/tts/voice-by-lang';
  import {
    CUSTOM_PRESETS,
    PRESET_CATEGORY_ORDER,
    TTS_STYLE_PRESETS,
    type CustomPreset,
    type PresetCategory
  } from '$lib/data/tts-presets';
  import { t, tImmediate } from '$lib/i18n';

  /** The reader's settings drawer already names itself in its own title bar,
   * and the section header's 1.6rem heading + divider reads as a second title
   * inside a 28rem panel. Off there, on in the full settings page. */
  export let showSectionHeader = true;

  /** The open book's language tag, when this panel is shown inside the reader.
   * It only picks which slot the panel starts on — every slot stays editable,
   * so you can set up the Japanese voice while reading a Chinese book. */
  export let bookLanguage: string | undefined = undefined;

  let activeLang: TtsLang = langSlotOf(bookLanguage);

  // Choices named for what happens rather than Off / On: the store is 章止,
  // so On would have meant "stop".
  $: chapterEndOptions = [
    { id: false, text: $t('settings.value.chapterEnd.continue') },
    { id: true, text: $t('settings.value.chapterEnd.stop') }
  ];
  $: voiceLangOptions = TTS_LANGS.map((id) => ({ id, text: $t(`settings.tts.lang.${id}`) }));

  // The engine of the slot being edited — everything below follows it.
  // Unset slots show the global engine they fall back to.
  $: engine = pickVoice($ttsVoiceByLang$, ENGINE_SLOT, activeLang, $ttsEngine$);

  // The engine stores below are the pre-slot values; they stand in for any
  // slot the user has not set, which is what keeps upgrades silent.
  $: webVoice = pickVoice($ttsVoiceByLang$, 'web', activeLang, $readerVoiceUri$);
  $: sapiVoice = pickVoice($ttsVoiceByLang$, 'sapi', activeLang, $ttsSapiVoiceId$);
  $: edgeVoice = pickVoice(
    $ttsVoiceByLang$,
    'edge',
    activeLang,
    edgeFallbackVoice(activeLang, $ttsEdgeVoiceId$)
  );
  $: kokoroVoice = pickVoice($ttsVoiceByLang$, 'kokoro', activeLang, $kokoroVoiceId$);

  /** Clearing a slot has to clear the legacy store with it — otherwise the
   * slot falls back to it and "系统默认" silently snaps to the old voice. */
  function pickVoiceFor(
    engine: string,
    legacy: { next: (v: string) => void },
    voiceId: string
  ) {
    setVoiceForLang(engine, activeLang, voiceId);
    if (!voiceId) legacy.next('');
  }

  let sapiVoices: { id: string; name: string; language: string }[] = [];
  let sapiVoicesError = '';

  async function loadSapiVoices() {
    sapiVoicesError = '';
    if (!isTauri() || engine !== 'sapi') {
      sapiVoices = [];
      return;
    }
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      sapiVoices = await invoke<{ id: string; name: string; language: string }[]>(
        'sapi_list_voices'
      );
    } catch (err: any) {
      sapiVoicesError = err?.message ?? String(err);
      sapiVoices = [];
    }
  }

  $: if (engine === 'sapi') loadSapiVoices();

  // Keep the saved Kokoro voice valid whenever the model switches. v1.0 and
  // v1.1-zh ship disjoint voice sets, so a v1.0 default (af_heart) would
  // trip a hard error inside kokoro.generate on v1.1-zh, and vice versa.
  $: kokoroModelId = pickVoice($ttsVoiceByLang$, KOKORO_MODEL_SLOT, activeLang, $kokoroModel$) as KokoroModelId;
  $: kokoroVoiceGroups = getKokoroVoiceGroups(kokoroModelId);
  const edgeVoiceGroups = getEdgeVoiceGroups();
  $: if (kokoroModelId) {
    const allowed = getKokoroVoices(kokoroModelId).map((v) => v.id);
    if (!allowed.includes(kokoroVoice)) {
      pickVoiceFor('kokoro', kokoroVoiceId$, getDefaultKokoroVoice(kokoroModelId));
    }
  }

  // Web Speech voice list. Lived in the reader FAB's gear panel until
  // the panel was replaced by a bare −/+ rate pill; settings is the
  // only picker now. getVoices() can be empty until the engine warms
  // up, hence the voiceschanged re-read.
  let webVoices: SpeechSynthesisVoice[] = [];

  function loadWebVoices() {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const all = window.speechSynthesis.getVoices();
    const zh = all.filter((v) => v.lang.startsWith('zh'));
    const ja = all.filter((v) => v.lang.startsWith('ja'));
    const rest = all.filter((v) => !v.lang.startsWith('zh') && !v.lang.startsWith('ja'));
    webVoices = [...zh, ...ja, ...rest];
    if (!all.length) {
      window.speechSynthesis.addEventListener('voiceschanged', loadWebVoices, { once: true });
    }
  }

  $: if (engine === 'web') loadWebVoices();

  // A saved voice can outlive the voice itself — an uninstalled Windows voice
  // pack, settings carried to another machine, a retired Edge neural voice.
  // Report it instead of letting <select> render blank; see
  // voice-availability.ts for why the id is not cleared.
  $: webVoiceState = checkVoiceSelection(
    webVoice,
    webVoices.map((v) => v.voiceURI)
  );
  $: sapiVoiceState = checkVoiceSelection(
    sapiVoice,
    sapiVoices.map((v) => v.id)
  );
  $: edgeVoiceState = checkVoiceSelection(edgeVoice, getEdgeVoiceIds());


  /** Snapshot the live fields into the map under the given preset id. */
  function saveCurrentPreset(presetId: string) {
    const map = { ...$ttsCustomPresetStates$ };
    map[presetId] = {
      endpoint: $ttsCustomEndpoint$,
      method: $ttsCustomMethod$,
      headers: $ttsCustomHeaders$,
      body: $ttsCustomBody$,
      audioPath: $ttsCustomAudioPath$,
      proxyUrl: $ttsCustomProxyUrl$
    };
    ttsCustomPresetStates$.next(map);
  }

  function loadPresetIntoFields(presetId: string) {
    const saved = $ttsCustomPresetStates$[presetId];
    const fallback = CUSTOM_PRESETS[presetId] ?? CUSTOM_PRESETS.manual;
    const target = saved ?? fallback;
    ttsCustomMethod$.next(target.method);
    ttsCustomEndpoint$.next(target.endpoint);
    ttsCustomHeaders$.next(target.headers);
    ttsCustomBody$.next(target.body);
    ttsCustomAudioPath$.next(target.audioPath || '');
    ttsCustomProxyUrl$.next(target.proxyUrl || '');
  }

  /** Save current edits to the outgoing preset's slot, then switch. */
  function switchCustomPreset(newId: string) {
    const old = $ttsCustomActivePreset$;
    if (old === newId) return;
    saveCurrentPreset(old);
    ttsCustomActivePreset$.next(newId);
    loadPresetIntoFields(newId);
  }

  function resetActivePresetToDefaults() {
    const id = $ttsCustomActivePreset$;
    const def = CUSTOM_PRESETS[id];
    if (!def) return;
    ttsCustomMethod$.next(def.method);
    ttsCustomEndpoint$.next(def.endpoint);
    ttsCustomHeaders$.next(def.headers);
    ttsCustomBody$.next(def.body);
    ttsCustomAudioPath$.next(def.audioPath || '');
    ttsCustomProxyUrl$.next(def.proxyUrl || '');
  }

  function getBodyValue(body: string, path: string): unknown {
    try {
      const json = JSON.parse(body);
      return navigateJson(json, path);
    } catch {
      return undefined;
    }
  }

  function setBodyValue(body: string, path: string, value: unknown): string {
    try {
      const json = JSON.parse(body);
      const parts = path.split('.');
      let cur: any = json;
      for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i];
        if (part === '') continue;
        if (cur[part] === undefined || cur[part] === null) {
          cur[part] = {};
        }
        cur = cur[part];
      }
      const last = parts[parts.length - 1];
      if (last) cur[last] = value;
      return JSON.stringify(json, null, 2);
    } catch {
      return body;
    }
  }

  function navigateJson(root: any, path: string): unknown {
    let cur = root;
    for (const part of path.split('.')) {
      if (part === '') continue;
      if (cur == null || typeof cur !== 'object') return undefined;
      cur = cur[part];
    }
    return cur;
  }

  const presetGroups: { category: PresetCategory; items: [string, CustomPreset][] }[] =
    PRESET_CATEGORY_ORDER.map((category) => ({
      category,
      items: Object.entries(CUSTOM_PRESETS).filter(([, p]) => p.category === category)
    })).filter((g) => g.items.length > 0);

  // Configs saved under ids that are no longer templates (the provider
  // presets before 1.60.0). Untouched templates still hold YOUR_* placeholders
  // and would only clutter the list, so only filled-in ones — and whatever is
  // active — stay pickable.
  $: savedPresetIds = [...new Set([$ttsCustomActivePreset$, ...Object.keys($ttsCustomPresetStates$)])]
    .filter((id) => !CUSTOM_PRESETS[id])
    .filter(
      (id) =>
        id === $ttsCustomActivePreset$ ||
        !JSON.stringify($ttsCustomPresetStates$[id] ?? {}).includes('YOUR_')
    );

  $: activePresetDef = CUSTOM_PRESETS[$ttsCustomActivePreset$];

  // Reading style — same swap-a-field-in-the-body trick as the voice picker,
  // for the presets whose model takes a natural-language tone prompt.
  $: currentStyle = activePresetDef?.stylePath
    ? String(getBodyValue($ttsCustomBody$, activePresetDef.stylePath) ?? '')
    : '';
  $: styleIsCustom = !TTS_STYLE_PRESETS.some((s) => s.value === currentStyle);

  function onStyleChange(style: string) {
    if (!activePresetDef?.stylePath || !style) return;
    ttsCustomBody$.next(setBodyValue($ttsCustomBody$, activePresetDef.stylePath, style));
  }

  // Seed the manual slot from legacy single-store values on first load — so
  // upgrading users don't lose what they typed in pre-1.3.1.
  if (browser && Object.keys($ttsCustomPresetStates$).length === 0) {
    if (
      $ttsCustomEndpoint$ ||
      $ttsCustomBody$ ||
      $ttsCustomAudioPath$ ||
      $ttsCustomHeaders$ !== CUSTOM_PRESETS.manual.headers
    ) {
      saveCurrentPreset('manual');
    }
  }

  // Auto-persist live edits back into the active preset's slot.
  let presetSaveDebounce: ReturnType<typeof setTimeout> | undefined;
  $: if (browser && $ttsCustomActivePreset$) {
    // touch all six so this $: reruns on any edit
    const _touch = [
      $ttsCustomEndpoint$,
      $ttsCustomMethod$,
      $ttsCustomHeaders$,
      $ttsCustomBody$,
      $ttsCustomAudioPath$,
      $ttsCustomProxyUrl$
    ];
    void _touch;
    if (presetSaveDebounce) clearTimeout(presetSaveDebounce);
    presetSaveDebounce = setTimeout(() => saveCurrentPreset($ttsCustomActivePreset$), 250);
  }

  function onPresetSelectChange(ev: Event) {
    const target = ev.currentTarget as HTMLSelectElement;
    switchCustomPreset(target.value);
  }

  // --- TTS shortcut recorder ---
  let recordingShortcut = false;
  function startRecordShortcut() {
    recordingShortcut = true;
  }
  function onShortcutKeydown(ev: KeyboardEvent) {
    if (!recordingShortcut) return;
    ev.preventDefault();
    ev.stopPropagation();
    const key = ev.key;
    // Skip pure-modifier keypresses — wait for the actual key.
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(key)) return;
    const parts: string[] = [];
    if (ev.ctrlKey) parts.push('ctrl');
    if (ev.altKey) parts.push('alt');
    if (ev.shiftKey) parts.push('shift');
    if (ev.metaKey) parts.push('meta');
    const k = key === ' ' ? 'space' : key.length === 1 ? key.toLowerCase() : key.toLowerCase();
    parts.push(k);
    ttsShortcut$.next(parts.join('+'));
    recordingShortcut = false;
  }

  // --- Custom HTTP TTS visual masking ---
  let revealCustomSecrets = false;

  let previewState: 'idle' | 'loading' | 'playing' | 'error' = 'idle';
  let previewMessage = '';
  let previewAudio: HTMLAudioElement | undefined;
  $: previewText = PREVIEW_TEXT[activeLang];

  async function kokoroEnsureLoad() {
    try {
      const { ensureKokoroLoaded } = await import('$lib/components/book-reader/auto-reader-kokoro');
      await ensureKokoroLoaded(kokoroModelId);
    } catch {
      /* error already surfaced via kokoroLoadStatus$ */
    }
  }

  /** Retry after a stall. The stuck promise still sits in the module cache;
   *  drop it first so ensureKokoroLoaded actually restarts from_pretrained. */
  async function kokoroRetryLoad() {
    const { invalidateKokoroSessionCache } = await import(
      '$lib/components/book-reader/auto-reader-kokoro'
    );
    invalidateKokoroSessionCache(kokoroModelId);
    kokoroLoadStatus$.next({ phase: 'idle', message: '', loaded: 0, total: 0 });
    await kokoroEnsureLoad();
  }

  /** Delete the cached model shards from browser Cache Storage. Confirmed
   *  via dialog because a bad click here is a 320 MB re-download. */
  async function kokoroDeleteCache() {
    const modelId = kokoroModelId;
    const ok = confirm(
      tImmediate('settings.tts.kokoro.deleteConfirm', {
        model: modelId,
        size: modelId === 'v1.1-zh' ? 320 : 80
      })
    );
    if (!ok) return;
    const { deleteKokoroCache } = await import(
      '$lib/components/book-reader/auto-reader-kokoro'
    );
    await deleteKokoroCache(modelId);
    kokoroLoadStatus$.next({ phase: 'idle', message: '', loaded: 0, total: 0 });
    kokoroAccepted$.next(false);
  }

  // Auto-verify: when the user lands on kokoro engine and has previously
  // accepted the download, kick a load. If the shards are already in Cache
  // Storage this resolves fast and flips phase to 'ready' — closing the
  // "reopened app, is it still there?" question without user action.
  // Also when the status is about another model: the language slots can each
  // pick their own, and the status should describe the one on screen.
  $: if (
    browser &&
    engine === 'kokoro' &&
    $kokoroAccepted$ &&
    ($kokoroLoadStatus$.phase === 'idle' ||
      ($kokoroLoadStatus$.phase !== 'loading' && $kokoroLoadStatus$.modelId !== kokoroModelId))
  ) {
    kokoroEnsureLoad();
  }

  // Stall detector — fetch() hangs (network drop, proxy timeout) don't throw;
  // without this the UI sits at "68%" forever. Tick every 3s while loading so
  // the derived `kokoroStallSeconds` re-computes.
  let kokoroStallNowTick = Date.now();
  let kokoroStallTimer: ReturnType<typeof setInterval> | undefined;
  $: {
    if ($kokoroLoadStatus$.phase === 'loading' && !kokoroStallTimer) {
      kokoroStallTimer = setInterval(() => (kokoroStallNowTick = Date.now()), 3000);
    } else if ($kokoroLoadStatus$.phase !== 'loading' && kokoroStallTimer) {
      clearInterval(kokoroStallTimer);
      kokoroStallTimer = undefined;
    }
  }
  onDestroy(() => {
    if (kokoroStallTimer) clearInterval(kokoroStallTimer);
    // This panel now unmounts on every tab switch (it used to live inside
    // settings-content and stay alive for the whole page), so the 250ms
    // preset debounce and a running preview would otherwise be orphaned
    // mid-flight — flush one, stop the other.
    if (presetSaveDebounce) {
      clearTimeout(presetSaveDebounce);
      saveCurrentPreset($ttsCustomActivePreset$);
    }
    previewAudio?.pause();
    if (typeof window !== 'undefined') window.speechSynthesis?.cancel();
  });
  $: kokoroStallSeconds =
    $kokoroLoadStatus$.phase === 'loading' && $kokoroLoadStatus$.lastProgressAt
      ? Math.max(0, Math.floor((kokoroStallNowTick - $kokoroLoadStatus$.lastProgressAt) / 1000))
      : 0;
  $: kokoroIsStalled = kokoroStallSeconds >= 30;

  async function previewVoice() {
    previewMessage = '';
    if (previewAudio) {
      previewAudio.pause();
      previewAudio = undefined;
    }
    if (typeof window !== 'undefined') window.speechSynthesis?.cancel();

    if (engine === 'web') {
      const utt = new SpeechSynthesisUtterance(previewText);
      utt.lang = LANG_TAG[activeLang];
      // The voice reading would use, not whatever the platform defaults to:
      // with no voice set, 试听 sounded fine while playback picked a macOS
      // novelty voice, and nothing on screen explained the difference.
      const voices = window.speechSynthesis.getVoices();
      const saved = voices.find((v) => v.voiceURI === webVoice);
      const voice =
        saved && voiceSpeaks(saved, LANG_TAG[activeLang])
          ? saved
          : pickWebVoice(voices, LANG_TAG[activeLang]);
      if (voice) utt.voice = voice;
      utt.rate = 1;
      previewState = 'playing';
      utt.onend = () => (previewState = 'idle');
      utt.onerror = () => {
        previewState = 'error';
        previewMessage = tImmediate('settings.tts.webSpeechFailed');
      };
      window.speechSynthesis.speak(utt);
      return;
    }

    if (engine === 'kokoro') {
      if (!$kokoroAccepted$) {
        previewState = 'error';
        previewMessage = tImmediate('settings.tts.kokoroDownloadFirst');
        return;
      }
      previewState = 'loading';
      try {
        // Through the worker, on the selected model (this used to load v1.0
        // whatever was chosen).
        const { kokoroPreview } = await import('$lib/components/book-reader/auto-reader-kokoro');
        const blob = await kokoroPreview(previewText, kokoroVoice, kokoroModelId);
        const url = URL.createObjectURL(blob);
        previewAudio = new Audio(url);
        previewAudio.onended = () => {
          previewState = 'idle';
          URL.revokeObjectURL(url);
        };
        previewAudio.onerror = () => {
          previewState = 'error';
          previewMessage = tImmediate('settings.tts.audioPlayFailed');
          URL.revokeObjectURL(url);
        };
        previewState = 'playing';
        await previewAudio.play();
      } catch (err: any) {
        previewState = 'error';
        previewMessage = `${tImmediate('settings.tts.kokoroSynthFailed')}: ${err?.message || err}`;
      }
      return;
    }

    if (!isTauri()) return;
    previewState = 'loading';
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      if (engine === 'sapi') {
        const b64 = await invoke<string>('sapi_speak', {
          text: previewText,
          voiceId: sapiVoice || null,
          rate: 1
        });
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'audio/wav' }));
        previewAudio = new Audio(url);
        previewAudio.onended = () => {
          previewState = 'idle';
          URL.revokeObjectURL(url);
        };
        previewAudio.onerror = () => {
          previewState = 'error';
          previewMessage = tImmediate('settings.tts.audioPlayFailed');
          URL.revokeObjectURL(url);
        };
        previewState = 'playing';
        await previewAudio.play();
      } else if (engine === 'edge') {
        const b64 = await invoke<string>('edge_tts_synthesize', {
          text: previewText,
          voice: edgeVoice || null,
          rate: 1,
          proxyUrl: $ttsEdgeProxyUrl$ || null
        });
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'audio/mpeg' }));
        previewAudio = new Audio(url);
        previewAudio.onended = () => {
          previewState = 'idle';
          URL.revokeObjectURL(url);
        };
        previewAudio.onerror = () => {
          previewState = 'error';
          previewMessage = tImmediate('settings.tts.audioPlayFailed');
          URL.revokeObjectURL(url);
        };
        previewState = 'playing';
        await previewAudio.play();
      } else if (engine === 'custom') {
        let headersObj: Record<string, string> = {};
        try {
          const parsed = JSON.parse($ttsCustomHeaders$ || '{}');
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            headersObj = Object.fromEntries(
              Object.entries(parsed).map(([k, v]) => [k, String(v)])
            );
          }
        } catch (err: any) {
          previewState = 'error';
          previewMessage = `${tImmediate('settings.tts.headersInvalid')}: ${err.message}`;
          return;
        }
        const b64 = await invoke<string>('custom_tts_synthesize', {
          endpoint: $ttsCustomEndpoint$,
          method: $ttsCustomMethod$ || 'POST',
          headers: headersObj,
          bodyTemplate: $ttsCustomBody$ || '',
          audioPath: $ttsCustomAudioPath$ || null,
          proxyUrl: $ttsCustomProxyUrl$ || null,
          text: previewText
        });
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'audio/mpeg' }));
        previewAudio = new Audio(url);
        previewAudio.onended = () => {
          previewState = 'idle';
          URL.revokeObjectURL(url);
        };
        previewAudio.onerror = () => {
          previewState = 'error';
          previewMessage = tImmediate('settings.tts.audioPlayFailed');
          URL.revokeObjectURL(url);
        };
        previewState = 'playing';
        await previewAudio.play();
      } else {
        // Unknown engine — bail so the UI doesn't stay in 'loading'.
        previewState = 'idle';
      }
    } catch (err: any) {
      previewState = 'error';
      previewMessage = err?.message ?? String(err);
    }
  }
</script>

{#if showSectionHeader}
  <SettingsSectionHeader title={$t('settings.section.tts')} hint={$t('settings.section.ttsHint')} />
{/if}
<!-- First: the engine, Kokoro model and voice below all belong to this slot. -->
<SettingsItemGroup
  title={$t('settings.item.voiceLang')}
  tooltip={$t('settings.tip.voiceLang')}
>
  <ButtonToggleGroup options={voiceLangOptions} bind:selectedOptionId={activeLang} />
</SettingsItemGroup>

<SettingsItemGroup
  title={$t('settings.item.ttsEngine')}
  tooltip={$t('settings.tip.ttsEngine')}
>
  <div class="flex flex-col gap-2">
    <div class="flex items-center gap-2 flex-wrap">
      <select
        class="settings-input px-2 py-1 text-sm max-w-[14rem] truncate"
        value={engine}
        on:change={(e) => setVoiceForLang(ENGINE_SLOT, activeLang, e.currentTarget.value)}
      >
        <option value="web">{$t('settings.value.ttsEngine.web')}</option>
        {#if hasSystemSapi()}
          <option value="sapi">{$t('settings.value.ttsEngine.sapi')}</option>
        {/if}
        <option value="edge">{$t('settings.value.ttsEngine.edge')}</option>
        <!-- Kokoro has no Korean voices. -->
        <option value="kokoro" disabled={activeLang === 'ko'}>{$t('settings.value.ttsEngine.kokoro')}</option>
        <option value="custom">{$t('settings.value.ttsEngine.custom')}</option>
      </select>
      <button
        class="settings-btn"
        disabled={previewState === 'loading' || previewState === 'playing'}
        on:click={previewVoice}
      >
        {previewState === 'loading'
          ? $t('settings.tts.loading')
          : previewState === 'playing'
            ? $t('settings.tts.playing')
            : $t('settings.tts.preview')}
        <Ripple />
      </button>
    </div>
    {#if previewState === 'error'}
      <p class="text-danger text-xs">{previewMessage}</p>
    {/if}
  </div>
</SettingsItemGroup>

<SettingsItemGroup
  title={$t('settings.item.readingStart')}
  tooltip={$t('settings.tip.readingStart')}
>
  <select
    class="settings-input px-2 py-1 text-sm"
    bind:value={$ttsStartStrategy$}
  >
    <option value="selection">{$t('settings.value.ttsStart.selection')}</option>
    <option value="resume">{$t('settings.value.ttsStart.resume')}</option>
  </select>
</SettingsItemGroup>

<SettingsItemGroup
  title={$t('settings.item.autoContinue')}
  tooltip={$t('settings.tip.autoContinue')}
>
  <ButtonToggleGroup options={chapterEndOptions} bind:selectedOptionId={$autoScrollStopAtChapter$} />
</SettingsItemGroup>

<SettingsItemGroup
  title={$t('settings.item.ttsShortcut')}
  tooltip={$t('settings.tip.ttsShortcut')}
>
  <div class="flex items-center gap-2 flex-wrap">
    <button
      type="button"
      class="settings-btn min-w-[8rem] font-mono"
      class:border-danger={recordingShortcut}
      on:click={startRecordShortcut}
      on:keydown={onShortcutKeydown}
    >
      {recordingShortcut ? $t('settings.tts.pressKey') : $ttsShortcut$ || $t('settings.tts.disabledLabel')}
      <Ripple />
    </button>
    <button
      class="settings-btn"
      on:click={() => {
        recordingShortcut = false;
        ttsShortcut$.next('ctrl+alt+p');
      }}
    >{$t('common.reset')}<Ripple /></button>
    <button
      class="settings-btn"
      on:click={() => {
        recordingShortcut = false;
        ttsShortcut$.next('');
      }}
    >{$t('common.disable')}<Ripple /></button>
  </div>
</SettingsItemGroup>

{#if engine === 'kokoro'}
  <div class="lg:col-span-3">
    <SettingsItemGroup
      title={$t('settings.tts.kokoro.title')}
      tooltip={$t('settings.tts.kokoro.tooltip')}
    >
      <div class="space-y-3 text-sm">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="text-xs text-muted">{$t('settings.tts.kokoro.model')}</span>
          <select
            class="settings-input max-w-full px-2 py-1 text-sm"
            value={kokoroModelId}
            on:change={(e) => setVoiceForLang(KOKORO_MODEL_SLOT, activeLang, e.currentTarget.value)}
          >
            <option value="v1.1-zh">{$t('settings.tts.kokoro.modelZh')}</option>
            <option value="v1.0">{$t('settings.tts.kokoro.modelEn')}</option>
          </select>
        </div>

        {#if !$kokoroAccepted$}
          <div class="rounded-md border border-current/20 p-3 text-xs leading-relaxed">
            <p>{@html $t('settings.tts.kokoro.consent')}</p>
            <p class="mt-1 text-muted">{@html $t('settings.tts.kokoro.privacy')}</p>
            <button
              class="settings-btn mt-2"
              on:click={() => {
                $kokoroAccepted$ = true;
                kokoroEnsureLoad();
              }}
            >{$t('settings.tts.kokoro.downloadEnable')}</button>
          </div>
        {:else if $kokoroLoadStatus$.phase === 'loading'}
          <div class="text-xs">
            {$kokoroLoadStatus$.message}
            {#if $kokoroLoadStatus$.total}
              · {Math.round(($kokoroLoadStatus$.loaded / $kokoroLoadStatus$.total) * 100)}%
              ({(($kokoroLoadStatus$.loaded || 0) / 1024 / 1024).toFixed(1)} /
              {(($kokoroLoadStatus$.total || 0) / 1024 / 1024).toFixed(1)} MB)
            {/if}
          </div>
          {#if kokoroIsStalled}
            <div class="text-xs mt-1" style="color:var(--danger-color)">
              {$t('settings.tts.kokoro.stall', { seconds: kokoroStallSeconds })}
              <button class="settings-btn settings-btn-icon ml-2" on:click={kokoroRetryLoad}>{$t('common.retry')}</button>
            </div>
          {/if}
        {:else if $kokoroLoadStatus$.phase === 'errored'}
          <p class="text-danger text-xs">{$t('settings.tts.kokoro.downloadFailed')}：{$kokoroLoadStatus$.message}</p>
          <button class="settings-btn" on:click={kokoroRetryLoad}>{$t('common.retry')}</button>
        {:else if $kokoroLoadStatus$.phase === 'ready'}
          <div class="flex items-center flex-wrap gap-x-3 gap-y-1 text-xs">
            <span style="color:rgb(34,197,94)">✓ {$t('settings.tts.kokoro.ready', { modelId: $kokoroLoadStatus$.modelId ?? kokoroModelId })}</span>
            <button class="settings-btn settings-btn-icon" on:click={kokoroDeleteCache}>{$t('settings.tts.kokoro.delete')}</button>
          </div>
        {/if}

        {#if $kokoroAccepted$}
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-xs text-muted">{$t('settings.tts.voice')}</span>
            <select
              class="settings-input px-2 py-1 text-sm max-w-xs"
              value={kokoroVoice}
              on:change={(e) => pickVoiceFor('kokoro', kokoroVoiceId$, e.currentTarget.value)}
            >
              {#each kokoroVoiceGroups as g (g.group)}
                <optgroup label={g.group}>
                  {#each g.voices as v (v.id)}
                    <option value={v.id}>{v.label}</option>
                  {/each}
                </optgroup>
              {/each}
            </select>
          </div>
          <p class="text-xs text-muted">{$t('settings.tts.kokoro.zhVoiceNote')}</p>
          <p class="text-xs text-muted">{$t('settings.tts.kokoro.cacheNote')}</p>
        {/if}
      </div>
    </SettingsItemGroup>
  </div>
{/if}

{#if engine === 'edge'}
  <div class="lg:col-span-3">
    <SettingsItemGroup
      title={$t('settings.tts.edge.title')}
      tooltip={$t('settings.tts.edge.tooltip')}
    >
      <div class="space-y-2 text-sm">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="text-xs text-muted">{$t('settings.tts.edge.voice')}</span>
          <select
            class="settings-input px-2 py-1 text-sm max-w-xs"
            value={edgeVoice}
            on:change={(e) => pickVoiceFor('edge', ttsEdgeVoiceId$, e.currentTarget.value)}
          >
            {#if edgeVoiceState === 'missing'}
              <option value={edgeVoice}>
                {$t('settings.tts.voiceCustomOption', { id: edgeVoice })}
              </option>
            {/if}
            {#each edgeVoiceGroups as g (g.group)}
              <optgroup label={g.group}>
                {#each g.voices as v (v.id)}
                  <option value={v.id}>{v.label}</option>
                {/each}
              </optgroup>
            {/each}
          </select>
        </div>
        <div class="flex items-center gap-2 flex-wrap">
          <!-- The catalog is a curated subset of 300+ voices and Microsoft
               retires entries, so there has to be a way to name one
               directly — without this, a voice outside the list is
               unreachable and an already-saved one renders as a blank
               select with no way back. -->
          <span class="text-xs text-muted">{$t('settings.tts.edgeCustomVoice')}</span>
          <input
            type="text"
            class="settings-input px-2 py-1 text-sm w-72"
            placeholder="zh-CN-XiaoxiaoNeural"
            spellcheck="false"
            value={edgeVoice}
            on:input={(e) => pickVoiceFor('edge', ttsEdgeVoiceId$, e.currentTarget.value)}
          />
        </div>
        <p class="text-xs text-muted">{$t('settings.tts.edgeCustomVoiceHint')}</p>
        <div class="flex items-center gap-2 flex-wrap">
          <span class="text-xs text-muted">{$t('settings.tts.edge.proxy')}</span>
          <input
            type="text"
            class="settings-input px-2 py-1 text-sm w-72"
            placeholder={$t('settings.tts.edge.proxyPlaceholder')}
            bind:value={$ttsEdgeProxyUrl$}
          />
        </div>
        <p class="text-xs text-muted">{@html $t('settings.tts.edge.proxyHint')}</p>
        <p class="text-xs text-muted">{@html $t('settings.tts.edge.proxyClash')}</p>
      </div>
    </SettingsItemGroup>
  </div>
{/if}

{#if engine === 'sapi'}
  <div class="lg:col-span-3">
    <SettingsItemGroup
      title={$t('settings.item.systemTtsVoice')}
      tooltip={$t('settings.tip.systemTtsVoice')}
    >
      {#if sapiVoicesError}
        <p class="text-danger text-sm">{sapiVoicesError}</p>
      {:else if !sapiVoices.length}
        <p class="text-sm text-muted">{$t('settings.tts.noVoices')}</p>
      {:else}
        <select
          class="settings-input px-2 py-1 text-sm max-w-xs"
          value={sapiVoice}
          on:change={(e) => pickVoiceFor('sapi', ttsSapiVoiceId$, e.currentTarget.value)}
        >
          <option value="">{$t('settings.tts.sysDefault')}</option>
          {#if sapiVoiceState === 'missing'}
            <option value={sapiVoice}>
              {$t('settings.tts.voiceMissingOption', { id: sapiVoice })}
            </option>
          {/if}
          {#each sapiVoices as voice (voice.id)}
            <option value={voice.id}>{voice.name} ({voice.language})</option>
          {/each}
        </select>
        {#if sapiVoiceState === 'missing'}
          <p class="mt-1 text-xs" style="color:var(--danger-color);">
            {$t('settings.tts.voiceMissingHintSapi')}
          </p>
        {/if}
      {/if}
    </SettingsItemGroup>
  </div>
{/if}

{#if engine === 'web'}
  <div class="lg:col-span-3">
    <SettingsItemGroup
      title={$t('settings.tts.webVoices.title')}
      tooltip={$t('settings.tts.webVoices.tooltip')}
    >
      {#if !webVoices.length}
        <p class="text-sm text-muted">{$t('settings.tts.noVoices')}</p>
      {:else}
        <select
          class="settings-input px-2 py-1 text-sm max-w-xs"
          value={webVoice}
          on:change={(e) => pickVoiceFor('web', readerVoiceUri$, e.currentTarget.value)}
        >
          <option value="">{$t('settings.value.systemDefault')}</option>
          {#if webVoiceState === 'missing'}
            <!-- Keeps the select from rendering blank, and keeps the saved
                 id selectable so it survives a trip through this page. -->
            <option value={webVoice}>
              {$t('settings.tts.voiceMissingOption', { id: webVoice })}
            </option>
          {/if}
          {#each webVoices as voice (voice.voiceURI)}
            <option value={voice.voiceURI}>{voice.name} ({voice.lang})</option>
          {/each}
        </select>
        {#if webVoiceState === 'missing'}
          <p class="mt-1 text-xs" style="color:var(--danger-color);">
            {$t('settings.tts.voiceMissingHint')}
          </p>
        {/if}
      {/if}
    </SettingsItemGroup>
  </div>
{/if}

{#if engine === 'custom'}
  <div class="lg:col-span-3">
    <SettingsItemGroup
      title={$t('settings.item.customHttpTts')}
      tooltip={$t('settings.tip.customHttpTtsFull')}
    >
      <p class="text-xs text-muted mb-2">
        {$t('settings.ttsCustom.hint')}
      </p>
      <div class="grid grid-cols-1 sm:grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-2 items-start">
        <span class="text-xs text-muted pt-2">{$t('settings.ttsCustom.preset')}</span>
        <div class="flex flex-col gap-1.5">
          <div class="flex items-center gap-2 flex-wrap">
            <select
              class="settings-input max-w-full px-2 py-1 text-sm"
              value={$ttsCustomActivePreset$}
              on:change={onPresetSelectChange}
            >
              {#each presetGroups as g (g.category)}
                <optgroup label={$t(`settings.ttsCustom.cat.${g.category}`)}>
                  {#each g.items as [id, preset] (id)}
                    <option value={id}>{$t(preset.labelKey)}</option>
                  {/each}
                </optgroup>
              {/each}
              {#if savedPresetIds.length}
                <optgroup label={$t('settings.ttsCustom.cat.saved')}>
                  {#each savedPresetIds as id (id)}
                    <option value={id}>{id}</option>
                  {/each}
                </optgroup>
              {/if}
            </select>
            <button
              class="settings-btn"
              title={$t('settings.ttsCustom.restoreTemplateTip')}
              disabled={!activePresetDef}
              on:click={resetActivePresetToDefaults}
            >{$t('settings.ttsCustom.restoreTemplate')}<Ripple /></button>
            <button
              class="settings-btn"
              on:click={() => (revealCustomSecrets = !revealCustomSecrets)}
            >{revealCustomSecrets ? $t('settings.ttsCustom.hideContent') : $t('settings.ttsCustom.showContent')}<Ripple /></button>
          </div>
          {#if activePresetDef}
            <p class="text-xs text-muted leading-snug">{$t(activePresetDef.hintKey)}</p>
          {/if}
        </div>

        {#if activePresetDef?.stylePath}
          <span class="text-xs text-muted pt-2">{$t('settings.ttsCustom.style')}</span>
          <div class="flex flex-col gap-1">
            <select
              class="settings-input max-w-full px-2 py-1 text-sm"
              value={styleIsCustom ? '' : currentStyle}
              on:change={(e) => onStyleChange(e.currentTarget.value)}
            >
              {#if styleIsCustom}
                <option value="">-- {$t('settings.ttsCustom.styleCustom')} --</option>
              {/if}
              {#each TTS_STYLE_PRESETS as style (style.value)}
                <option value={style.value}>{style.label}</option>
              {/each}
            </select>
            <p class="text-xs text-muted leading-snug">{$t('settings.ttsCustom.styleHint')}</p>
          </div>
        {/if}

        <span class="text-xs text-muted pt-2">{$t('settings.ttsCustom.method')}</span>
        <select class="settings-input px-2 py-1 text-sm w-24" bind:value={$ttsCustomMethod$}>
          <option value="POST">POST</option>
          <option value="PUT">PUT</option>
          <option value="GET">GET</option>
        </select>

        <span class="text-xs text-muted pt-2">{$t('settings.ttsCustom.endpoint')}</span>
        <input
          type="text"
          class="settings-input px-2 py-1 text-sm"
          class:secret-masked={!revealCustomSecrets}
          placeholder="https://api.example.com/v1/audio/speech"
          bind:value={$ttsCustomEndpoint$}
        />

        <span class="text-xs text-muted pt-2">{$t('settings.ttsCustom.headers')}</span>
        <textarea
          class="settings-input px-2 py-1 text-xs font-mono"
          class:secret-masked={!revealCustomSecrets}
          rows="4"
          bind:value={$ttsCustomHeaders$}
        ></textarea>

        <span class="text-xs text-muted pt-2">{$t('settings.ttsCustom.body')}</span>
        <textarea
          class="settings-input px-2 py-1 text-xs font-mono"
          class:secret-masked={!revealCustomSecrets}
          rows="8"
          bind:value={$ttsCustomBody$}
        ></textarea>

        <span class="text-xs text-muted pt-2">{$t('settings.ttsCustom.audioPath')}</span>
        <input
          type="text"
          class="settings-input px-2 py-1 text-sm font-mono"
          placeholder={$t('settings.ttsCustom.audioPathPh')}
          bind:value={$ttsCustomAudioPath$}
        />

        <span class="text-xs text-muted pt-2">{$t('settings.ttsCustom.proxy')}</span>
        <input
          type="text"
          class="settings-input px-2 py-1 text-sm font-mono"
          class:secret-masked={!revealCustomSecrets}
          placeholder={$t('settings.ttsCustom.proxyPh')}
          bind:value={$ttsCustomProxyUrl$}
        />
      </div>
    </SettingsItemGroup>
  </div>
{/if}

<style>
  .secret-masked {
    -webkit-text-security: disc;
  }
</style>
