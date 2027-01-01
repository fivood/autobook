/**
 * Provider presets for the cloud endpoint.
 *
 * A preset is only a way of filling in the settings that already existed —
 * protocol, base URL, model — so nothing downstream had to change and an
 * existing setup keeps working untouched: `inferPresetId` just recognises
 * which preset an old configuration already matches.
 *
 * Every entry here was checked from the app's origin: with plain browser
 * fetch, OpenAI, 智谱, 火山方舟 and Ollama Cloud send no CORS headers and
 * fail, which is why requests now go through the Tauri HTTP plugin.
 *
 * Subscription plans listed are the ones whose terms allow use from an app
 * like this one. The 「Coding Plan」 family (智谱 GLM, 百炼, 火山方舟, Kimi Code,
 * MiniMax M Plan) and OpenCode Go are restricted to coding tools — their
 * pay-as-you-go keys are the ones to use here.
 *
 * Kept free of app imports: store.ts runs the migration with it, and the node
 * tests load it.
 */

export type AiPresetGroup = 'recommended' | 'payg' | 'subscription' | 'custom';
export type AiPresetBadge = 'value' | 'free' | 'freeTier';

export interface AiPreset {
  id: string;
  /** Brand name, shown as is in every language. */
  name?: string;
  /** For names that differ per language (硅基流动 / SiliconFlow). */
  labelKey?: string;
  protocol: 'anthropic' | 'openai';
  /** '' = the protocol's own default (Anthropic), or typed by the user (custom). */
  baseUrl: string;
  /**
   * Prefilled model. '' where ids change too often to hard-code — the user
   * picks from the list the provider returns after 测试连接.
   */
  model: string;
  /** Where to create a key. '' for custom. */
  keyUrl: string;
  group: AiPresetGroup;
  badge?: AiPresetBadge;
  /** i18n key of a one-line note shown under the key field. */
  noteKey?: string;
  /** Narrows the provider's /models list to what suits reading work. */
  filterModels?: (ids: readonly string[]) => string[];
}

/**
 * Gemini's /models has ~55 entries and only a handful are for text: the rest
 * are live audio, transcription, image (nano-banana), music (lyria),
 * robotics, agents and every older generation. Kept: the newest pro / flash
 * / flash-lite, plus the `-latest` aliases Google keeps pointing at the
 * current release — the one pick that never goes stale.
 *
 * ponytail: name patterns. A new tier name, or a codenamed id, stays hidden
 * until added here; 「自己填写…」 reaches it meanwhile.
 */
export function geminiTextModels(ids: readonly string[]): string[] {
  const aliases = ids.filter((id) => /^gemini-(pro|flash|flash-lite)-latest$/.test(id));
  const newest = new Map<string, { id: string; version: number[]; preview: boolean }>();
  for (const id of ids) {
    const m = /^gemini-(\d+(?:\.\d+)?)-(pro|flash|flash-lite)(-preview)?$/.exec(id);
    if (!m) continue;
    const cand = { id, version: m[1].split('.').map(Number), preview: !!m[3] };
    const best = newest.get(m[2]);
    const cmp = best ? cand.version[0] - best.version[0] || (cand.version[1] ?? 0) - (best.version[1] ?? 0) : 1;
    // Same version: the stable release over its preview.
    if (cmp > 0 || (cmp === 0 && best!.preview && !cand.preview)) newest.set(m[2], cand);
  }
  return [...aliases, ...[...newest.values()].map((c) => c.id)];
}

export const AI_PRESETS: readonly AiPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-v4-flash',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    group: 'recommended',
    badge: 'value'
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    protocol: 'openai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-flash-latest',
    keyUrl: 'https://aistudio.google.com/apikey',
    group: 'recommended',
    badge: 'freeTier',
    filterModels: geminiTextModels
  },
  {
    id: 'siliconflow',
    labelKey: 'ai.preset.siliconflow',
    protocol: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen3-8B',
    keyUrl: 'https://cloud.siliconflow.cn/account/ak',
    group: 'recommended',
    badge: 'free'
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    // Routes each request to whichever free model is up.
    model: 'openrouter/free',
    keyUrl: 'https://openrouter.ai/keys',
    group: 'recommended',
    badge: 'free'
  },
  {
    id: 'dashscope',
    labelKey: 'ai.preset.dashscope',
    protocol: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    keyUrl: 'https://bailian.console.aliyun.com/',
    group: 'payg'
  },
  {
    id: 'moonshot',
    labelKey: 'ai.preset.moonshot',
    protocol: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'kimi-k2.6',
    keyUrl: 'https://platform.moonshot.cn/console/api-keys',
    group: 'payg'
  },
  {
    id: 'zhipu',
    labelKey: 'ai.preset.zhipu',
    protocol: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4.5-flash',
    keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    group: 'payg',
    badge: 'free'
  },
  {
    id: 'volcengine',
    labelKey: 'ai.preset.volcengine',
    protocol: 'openai',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    model: '',
    keyUrl: 'https://console.volcengine.com/ark',
    group: 'payg'
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    protocol: 'openai',
    baseUrl: 'https://api.minimaxi.com/v1',
    model: '',
    keyUrl: 'https://platform.minimaxi.com/',
    group: 'payg'
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    protocol: 'anthropic',
    baseUrl: '',
    model: 'claude-sonnet-5-5',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    group: 'payg'
  },
  {
    id: 'openai',
    name: 'OpenAI',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: '',
    keyUrl: 'https://platform.openai.com/api-keys',
    group: 'payg'
  },
  {
    id: 'nanogpt',
    name: 'NanoGPT',
    protocol: 'openai',
    baseUrl: 'https://nano-gpt.com/api/v1',
    model: '',
    keyUrl: 'https://nano-gpt.com/api',
    group: 'subscription',
    noteKey: 'ai.presetNote.nanogpt'
  },
  {
    id: 'synthetic',
    name: 'Synthetic',
    protocol: 'openai',
    baseUrl: 'https://api.synthetic.new/openai/v1',
    model: '',
    keyUrl: 'https://synthetic.new/',
    group: 'subscription'
  },
  {
    id: 'ollamacloud',
    name: 'Ollama Cloud',
    protocol: 'openai',
    baseUrl: 'https://ollama.com/v1',
    model: '',
    keyUrl: 'https://ollama.com/settings/keys',
    group: 'subscription'
  },
  {
    id: 'chutes',
    name: 'Chutes',
    protocol: 'openai',
    baseUrl: 'https://llm.chutes.ai/v1',
    model: '',
    keyUrl: 'https://chutes.ai/',
    group: 'subscription',
    noteKey: 'ai.presetNote.chutes'
  },
  {
    id: 'custom',
    labelKey: 'ai.preset.custom',
    protocol: 'openai',
    baseUrl: '',
    model: '',
    keyUrl: '',
    group: 'custom'
  },
  {
    id: 'custom-anthropic',
    labelKey: 'ai.preset.customAnthropic',
    protocol: 'anthropic',
    baseUrl: '',
    model: '',
    keyUrl: '',
    group: 'custom'
  }
];

export function findPreset(id: string): AiPreset | undefined {
  return AI_PRESETS.find((p) => p.id === id);
}

/** Base URLs compare equal with or without a trailing slash or `/v1`. */
function normalizeBase(url: string): string {
  return url.trim().toLowerCase().replace(/\/+$/, '').replace(/\/v1$/, '');
}

/**
 * Which preset an existing configuration already is. Runs once, for setups
 * made before presets existed; anything unrecognised becomes 「自定义」 with
 * its base URL intact, so no configuration is ever rewritten.
 */
export function inferPresetId(provider: string, baseUrl: string): string {
  const base = normalizeBase(baseUrl);
  if (provider === 'anthropic') {
    return !base || base === 'https://api.anthropic.com' ? 'anthropic' : 'custom-anthropic';
  }
  if (!base) return 'openai';
  const match = AI_PRESETS.find(
    (p) => p.protocol === 'openai' && p.baseUrl && normalizeBase(p.baseUrl) === base
  );
  return match?.id ?? 'custom';
}
