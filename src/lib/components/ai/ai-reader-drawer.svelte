<script lang="ts">
  import { shownTitle$ } from '$lib/data/book-identity';
  import { primaryButtonClasses } from '$lib/css-classes';
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import Fa from 'svelte-fa';
  import {
    faEye,
    faEyeSlash,
    faPaperPlane,
    faSliders,
    faStop,
    faTimes,
    faTrash
  } from '@fortawesome/free-solid-svg-icons';
  import { fly } from 'svelte/transition';
  import { quintInOut } from 'svelte/easing';
  import { clickOutside } from '$lib/functions/use-click-outside';
  import {
    aiApiKey$,
    aiBaseUrl$,
    aiMaxTokens$,
    aiModel$,
    aiProvider$,
    aiSpoilerSafeTitles$,
    aiTimeoutSec$
  } from '$lib/data/store';
  import { streamChat, type AiMessage, type AiProvider } from '$lib/data/ai/ai-client';
  import { hasCloudCredentials, resolveEndpoint } from '$lib/data/ai/endpoint';
  import { describeAiError } from '$lib/data/ai/ai-setup';
  import { probeLocalModels } from '$lib/data/ai/local-model';
  import AiProviderSetup from '$lib/components/ai/ai-provider-setup.svelte';
  import {
    clampInt,
    estimateTokens,
    ollamaContextFor,
    trimHistory
  } from '$lib/data/ai/chat-budget';
  import {
    buildBookTextIndex,
    retrieveSpoilerSafe,
    type BookTextIndex
  } from '$lib/data/ai/book-text-index';
  import { t, tImmediate } from '$lib/i18n';

  export let bookId: number;
  export let bookTitle: string;
  export let elementHtml: string;
  export let exploredCharCount: number;
  export let bookCharCount: number;
  /** A passage to start the question box with — the highlight toolbar's
   *  「问 AI」. Applied when it changes, so it also reaches a drawer that is
   *  already open; anything else the reader typed is theirs and left alone. */
  export let initialInput = '';

  interface UiMessage {
    role: 'user' | 'assistant';
    content: string;
    error?: boolean;
  }

  let messages: UiMessage[] = [];
  let input = '';
  let appliedInput = '';
  $: if (initialInput && initialInput !== appliedInput) {
    appliedInput = initialInput;
    input = initialInput;
  }
  let streaming = false;
  let abortCtrl: AbortController | undefined;
  let logEl: HTMLDivElement;
  let index: BookTextIndex | undefined;
  let showSettings = false;
  /**
   * Shown in place of the empty-chat hint when nothing answers yet. Sticky
   * once shown: with a preset's model prefilled, the first character of a
   * pasted key already counts as "configured", and the card vanishing
   * mid-paste would take the 测试连接 button with it.
   */
  let setupCard = false;
  /** i18n key of the notice shown when a question can't be sent yet. */
  let configNotice = '';
  /** What answered (or would answer): shown so a fallback to local is visible. */
  let endpointLabel = '';

  /**
   * Below this a local model is not offered for the assistant: it has to
   * follow a multi-rule system prompt over ~8k chars of retrieved text, and
   * smaller models ignore the spoiler rules. Was 7 until Qwen3.5 4B kept them
   * even when told "I don't mind spoilers". An explicit choice in settings
   * still wins (resolveLocalModel honours it).
   */
  const LOCAL_MIN_BILLIONS = 4;

  function pickEndpoint() {
    const ep = resolveEndpoint('prefer-cloud', LOCAL_MIN_BILLIONS);
    endpointLabel = ep
      ? ep.isLocal
        ? tImmediate('ai.endpointLocal', { model: ep.label })
        : ep.label
      : '';
    return ep;
  }

  // Closing the drawer (its button or any click outside it) destroys this
  // component; without this the request ran on — still billed, local GPU
  // still busy — with nowhere left to show the answer.
  onDestroy(() => abortCtrl?.abort());

  onMount(() => {
    probeLocalModels()
      .catch(() => {
        // Folded into localProbe$; no local runtime just means no fallback.
      })
      .then(() => {
        if (!pickEndpoint()) setupCard = true;
      });
  });

  const dispatch = createEventDispatcher<{ close: void }>();

  $: index =
    elementHtml && bookId
      ? buildBookTextIndex(bookId, bookTitle, elementHtml)
      : undefined;

  $: provider = ($aiProvider$ as AiProvider) || 'anthropic';
  // Re-resolve whenever the cloud fields change, so the label and the notice
  // follow what is typed in the settings panel.
  $: $aiApiKey$, $aiBaseUrl$, $aiModel$, $aiProvider$, pickEndpoint();
  $: if (configNotice && endpointLabel) configNotice = '';

  async function scrollToBottom() {
    await tick();
    if (logEl) logEl.scrollTop = logEl.scrollHeight;
  }

  /**
   * Spoiler-safety is opt-in per book. It earns its keep on a mystery and gets
   * in the way everywhere else: with it on, asking a non-fiction book what its
   * argument is gets 「目前还没读到，不能剧透」.
   */
  $: spoilerSafe = $aiSpoilerSafeTitles$.has(bookTitle);

  function toggleSpoilerSafe() {
    const next = new Set($aiSpoilerSafeTitles$);
    if (next.has(bookTitle)) next.delete(bookTitle);
    else next.add(bookTitle);
    aiSpoilerSafeTitles$.next(next);
  }

  /** Written in the UI language, so the model answers in it — and so the
   *  refusal it is told to quote reads naturally to this reader. */
  function buildSystemPrompt(): string {
    const pct = bookCharCount > 0 ? Math.round((exploredCharCount / bookCharCount) * 100) : 0;
    return tImmediate(spoilerSafe ? 'ai.prompt.safe' : 'ai.prompt.open', { title: $shownTitle$(bookTitle), pct });
  }

  function buildContextBlock(query: string): string {
    if (!index) return '';
    // Same retrieval either way; with spoiler-safety off the cutoff simply
    // sits at the end of the book, so the whole text is searchable. With it on
    // and the length not measured yet (0), nothing counts as read: the gate
    // used to fail open here and hand over the whole book.
    const readRatio = !spoilerSafe ? 1 : bookCharCount > 0 ? exploredCharCount / bookCharCount : 0;
    const { topChunks, recentTail } = retrieveSpoilerSafe(index, query, readRatio);
    const seen = new Set<number>();
    const collected: typeof topChunks = [];
    for (const c of [...recentTail, ...topChunks]) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      collected.push(c);
    }
    collected.sort((a, b) => a.startChar - b.startChar);
    if (!collected.length) return tImmediate('ai.emptyContext');
    const blocks = collected.map((c) => `--- chunk #${c.id} ---\n${c.text}`);
    return blocks.join('\n\n');
  }

  async function send() {
    const q = input.trim();
    if (!q || streaming) return;
    const endpoint = pickEndpoint();
    if (!endpoint) {
      // Say what is missing rather than just popping the panel open: an empty
      // model name used to surface as a failed request, or as nothing at all.
      const credentialsOk = hasCloudCredentials(provider, $aiApiKey$, $aiBaseUrl$);
      configNotice = credentialsOk && !$aiModel$.trim() ? 'ai.needModel' : 'ai.needConfig';
      setupCard = true;
      return;
    }
    configNotice = '';
    setupCard = false;
    input = '';
    messages = [...messages, { role: 'user', content: q }];
    await scrollToBottom();

    const ctx = buildContextBlock(q);
    // The heading has to match what was actually retrieved — calling the whole
    // book 「已读片段」 would invite the model to refuse on things it can see.
    const ctxHeading = tImmediate(spoilerSafe ? 'ai.prompt.headingSafe' : 'ai.prompt.headingOpen');
    const sys = `${buildSystemPrompt()}\n\n${ctxHeading}\n${ctx}`;

    // Failed turns hold our own error text, and a reply stopped before its
    // first token is empty — Anthropic rejects empty content with a 400, so
    // one early Stop used to break every later question in the chat.
    // History is capped (chat-budget.ts); the system prompt and retrieved
    // context are rebuilt per question and always sent whole.
    const apiMessages: AiMessage[] = trimHistory(
      messages.filter((m) => !m.error && m.content.trim())
    ).map(({ role, content }) => ({ role, content }));
    const maxTokens = clampInt($aiMaxTokens$, 256, 32000, 4096);
    const promptTokens =
      estimateTokens(sys) + apiMessages.reduce((n, m) => n + estimateTokens(m.content), 0);

    messages = [...messages, { role: 'assistant', content: '' }];
    streaming = true;
    abortCtrl = new AbortController();

    try {
      for await (const chunk of streamChat(endpoint.opts, {
        system: sys,
        messages: apiMessages,
        maxTokens,
        silenceTimeoutMs: clampInt($aiTimeoutSec$, 30, 900, 180) * 1000,
        contextTokens: ollamaContextFor(promptTokens, maxTokens),
        signal: abortCtrl.signal
      })) {
        messages = messages.map((m, i) =>
          i === messages.length - 1 ? { ...m, content: m.content + chunk } : m
        );
        await scrollToBottom();
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        // user-initiated stop
      } else {
        messages = messages.map((m, i) =>
          i === messages.length - 1
            ? { role: 'assistant', content: failureText(err, endpoint.opts.model), error: true }
            : m
        );
      }
    } finally {
      streaming = false;
      abortCtrl = undefined;
      await scrollToBottom();
    }
  }

  function stop() {
    abortCtrl?.abort();
  }

  function clearChat() {
    if (streaming) return;
    messages = [];
  }

  function handleKey(ev: KeyboardEvent) {
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      send();
    }
  }

  /** Plain words first; the provider's own message after, for anyone who needs it. */
  function failureText(err: unknown, model: string): string {
    const { message, detail } = describeAiError(err, model);
    return detail ? `${message}\n\n${detail}` : message;
  }
</script>

<div
  data-reader-panel
  class="writing-horizontal-tb fixed top-0 left-0 z-[80] flex h-full w-full max-w-md flex-col border-r border-current/10 shadow-2xl"
  style="color:var(--font-color);background:var(--background-color);"
  in:fly|local={{ x: -100, duration: 200, easing: quintInOut }}
  use:clickOutside={() => dispatch('close')}
>
  <div class="flex items-center gap-2 border-b border-current/10 px-4 py-3">
    <h2 class="text-heading font-semibold">{$t('ai.title')}</h2>
    <span class="text-xs text-muted"
      >{$t(spoilerSafe ? 'ai.subtitle' : 'ai.subtitleOpen', {
        pct: bookCharCount > 0 ? Math.round((exploredCharCount / bookCharCount) * 100) : 0
      })}</span
    >
    <div class="flex-1" />
    <button
      type="button"
      class="btn-icon"
      class:opacity-60={!spoilerSafe}
      title={spoilerSafe ? $t('ai.spoilerSafeOn') : $t('ai.spoilerSafeOff')}
      on:click={toggleSpoilerSafe}
    ><Fa icon={spoilerSafe ? faEyeSlash : faEye} size="xs" /></button>
    <button
      type="button"
      class="btn-icon opacity-60 hover:opacity-100"
      title={$t('ai.settings')}
      on:click={() => (showSettings = !showSettings)}
    ><Fa icon={faSliders} size="xs" /></button>
    <button
      type="button"
      class="btn-icon opacity-60 hover:opacity-100"
      title={$t('ai.clearChat')}
      disabled={streaming}
      on:click={clearChat}
    ><Fa icon={faTrash} size="xs" /></button>
    <button
      type="button"
      class="btn-icon opacity-60 hover:opacity-100"
      title={$t('dialog.close')}
      on:click={() => dispatch('close')}
    ><Fa icon={faTimes} /></button>
  </div>

  {#if showSettings}
    <div class="border-b border-current/10 px-4 py-3 text-sm">
      {#if configNotice}
        <p class="mb-2 text-danger" role="alert">{$t(configNotice)}</p>
      {/if}
      <AiProviderSetup compact />
    </div>
  {/if}

  <div bind:this={logEl} class="flex-1 overflow-y-auto px-4 py-3">
    {#if setupCard && !messages.length && !showSettings}
      <div class="py-2 text-sm">
        {#if configNotice}
          <p class="mb-2 text-danger" role="alert">{$t(configNotice)}</p>
        {/if}
        <p class="font-semibold">{$t('ai.setup.compactTitle')}</p>
        <p class="mb-3 text-xs text-muted">{$t('ai.setup.compactHint')}</p>
        <AiProviderSetup compact on:connected={pickEndpoint} />
      </div>
    {:else if !messages.length}
      <div class="py-8 text-center text-sm text-muted">
        <p>{$t(spoilerSafe ? 'ai.emptyHint1' : 'ai.emptyHint1Open')}</p>
        <p class="mt-2 text-xs">{$t('ai.emptyHint2')}</p>
        {#if endpointLabel}
          <p class="mt-4 text-xs opacity-70">{$t('ai.usingModel', { model: endpointLabel })}</p>
        {/if}
      </div>
    {/if}
    {#each messages as m, i (i)}
      <div class="mb-3 text-sm">
        {#if m.role === 'user'}
          <div class="rounded-lg bg-current/10 px-3 py-2">{m.content}</div>
        {:else}
          <div
            class="whitespace-pre-wrap break-words leading-relaxed"
            class:text-danger={m.error}
          >{m.content || (streaming && i === messages.length - 1 ? '…' : '')}</div>
        {/if}
      </div>
    {/each}
  </div>

  <div class="border-t border-current/10 px-3 py-3">
    <div class="flex items-end gap-2">
      <textarea
        bind:value={input}
        rows="2"
        class="settings-input flex-1 resize-none"
        placeholder={$t('ai.inputPlaceholder')}
        on:keydown={handleKey}
      />
      {#if streaming}
        <button
          type="button"
          class="settings-btn settings-btn-danger whitespace-nowrap"
          on:click={stop}
        ><Fa icon={faStop} size="xs" /> {$t('ai.stop')}</button>
      {:else}
        <button
          type="button"
          class="{primaryButtonClasses} gap-1 whitespace-nowrap"
          on:click={send}
          disabled={!input.trim()}
        ><Fa icon={faPaperPlane} size="xs" /> {$t('ai.send')}</button>
      {/if}
    </div>
  </div>
</div>
