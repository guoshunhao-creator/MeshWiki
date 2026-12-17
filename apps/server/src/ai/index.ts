import type { MeshWikiConfig } from '../../../../scripts/config.mjs';
import { geminiAsr, localAsr, mockAsr, mockStreamAsr, openAiAsr, type AsrProvider } from './asr';
import { dashscopeAsr, dashscopeFlashAsr, isFlashModel } from './dashscope';
import { mockLlm, openAiLlm, type LlmProvider } from './llm';
import { azureTts, geminiTts, googleTts, mockTts, type TtsProvider } from './tts';
import { mockSearch, tavilySearch, type SearchProvider } from './search';
import { mockEmbedder, sherpaEmbedder, type SpeakerEmbedder } from './speaker';
import { DEFAULT_MEETING_PRICE, normalizePrice, type BeanPrice } from '@meshwiki/schema';

/**
 * 按配置创建 AI 服务（平台统一提供）。密钥取环境变量，或配置文件（不入库）中的 apiKey，环境变量优先：
 * - 大模型：meshwiki.config.json 的 ai.llm（provider: openai，baseUrl、model、extraBody）+ LLM_API_KEY / ai.llm.apiKey；
 * - 未配置或缺少密钥时使用模拟实现，回复会注明“模拟”。
 */
export function createLlm(cfg: MeshWikiConfig['ai'], env: Record<string, string | undefined> = process.env): { llm: LlmProvider; note: string } {
  if (env.AI_MOCK === '1') return { llm: mockLlm(), note: '大模型：模拟实现（AI_MOCK=1）' };
  const c = cfg?.llm ?? {};
  const baseUrl = env.LLM_BASE_URL ?? c.baseUrl;
  const model = env.LLM_MODEL ?? c.model;
  const key = env.LLM_API_KEY || c.apiKey;
  if ((c.provider ?? (baseUrl ? 'openai' : 'mock')) === 'openai') {
    if (baseUrl && model && key) return { llm: openAiLlm({ baseUrl, model, apiKey: key, temperature: c.temperature, maxTokens: c.maxTokens, extraBody: c.extraBody }), note: `大模型：${model}（${baseUrl}）` };
    return { llm: mockLlm(), note: '大模型配置不完整（需要 ai.llm.baseUrl、ai.llm.model 与密钥（LLM_API_KEY 或 ai.llm.apiKey）），暂用模拟实现' };
  }
  return { llm: mockLlm(), note: '大模型：模拟实现（未配置 ai.llm）' };
}

/** 平台提供的一个模型 */
export interface PlatformModel {
  id: string;
  name: string;
  llm: LlmProvider;
  /** 付费模型的价格（X 豆 / N 次，由提问者付）；null 为免费 */
  price?: BeanPrice | null;
  /** 用它生成纪要的价格（由生成纪要的人付）；配置里不写 notesPrice 时与 price 相同，后台可分别调整 */
  notesPrice?: BeanPrice | null;
}

/**
 * 平台提供的模型列表（所有用户可直接使用）：
 * - meshwiki.config.json 的 ai.models（每项 id、name、baseUrl、model、apiKey、extraBody）；密钥也可用环境变量 AI_KEY_<ID 大写>，缺少密钥的不启用；
 * - ai.defaultModel 为缺省模型（新群使用，必须是免费模型），不填或不可用时取第一个可用的免费模型；
 * - price：付费模型的价格（{ beans, uses }，X 豆 / N 次，由提问者付）；不填为免费；
 * - 没有 ai.models 时沿用旧格式的单个 ai.llm（ID 为 default）。
 */
export function createPlatformModels(cfg: MeshWikiConfig['ai'], env: Record<string, string | undefined> = process.env): { models: PlatformModel[]; defaultId: string | null; notes: string[] } {
  if (env.AI_MOCK === '1') return { models: [{ id: 'mock', name: '模拟', llm: mockLlm() }], defaultId: 'mock', notes: ['大模型：模拟实现（AI_MOCK=1）'] };
  const list = cfg?.models ?? [];
  if (!list.length) {
    const one = createLlm(cfg, env);
    const real = !one.note.includes('模拟');
    return { models: real ? [{ id: 'default', name: one.llm.model, llm: one.llm }] : [], defaultId: real ? 'default' : null, notes: [one.note] };
  }
  const models: PlatformModel[] = [];
  const notes: string[] = [];
  for (const m of list) {
    const id = String(m.id ?? '').trim();
    if (!/^[a-z0-9_-]{1,40}$/i.test(id) || models.some((x) => x.id === id)) {
      notes.push(`平台模型 ID 无效或重复：${id || '（空）'}，已跳过`);
      continue;
    }
    const key = env[`AI_KEY_${id.toUpperCase().replace(/-/g, '_')}`] || m.apiKey;
    if (!m.baseUrl || !m.model || !key) {
      notes.push(`平台模型 ${id}：缺少 baseUrl、model 或密钥，未启用`);
      continue;
    }
    const price = normalizePrice(m.price);
    models.push({ id, name: m.name || id, price, notesPrice: m.notesPrice === undefined ? price : normalizePrice(m.notesPrice), llm: openAiLlm({ baseUrl: m.baseUrl, model: m.model, apiKey: key, temperature: m.temperature, maxTokens: m.maxTokens, extraBody: m.extraBody, vision: m.vision }) });
  }
  // 缺省模型必须免费（豆不够时付费模型要降级到它）
  const free = models.filter((m) => !m.price);
  const defaultId = free.find((m) => m.id === cfg?.defaultModel)?.id ?? free[0]?.id ?? null;
  const def = models.find((m) => m.id === defaultId);
  if (def?.notesPrice) {
    def.notesPrice = null;
    notes.push(`缺省模型 ${def.id} 生成纪要也必须免费，已忽略它的 notesPrice`);
  }
  if (cfg?.defaultModel && defaultId !== cfg.defaultModel) notes.push(`缺省模型 ${cfg.defaultModel} 不可用或为付费模型（缺省模型必须免费），改用 ${defaultId ?? '模拟实现'}`);
  notes.unshift(models.length ? `平台模型：${models.map((m) => `${m.name}（${m.llm.model}）${m.price ? `［${m.price.beans} 豆 / ${m.price.uses} 次］` : ''}${m.id === defaultId ? '［缺省］' : ''}`).join('、')}` : '平台模型：没有可用的（缺少密钥），暂用模拟实现');
  return { models, defaultId, notes };
}

/**
 * 语音识别：ai.asr（provider: openai | gemini，model、baseUrl、language）+ 密钥（ASR_API_KEY / ai.asr.apiKey，缺省沿用大模型的密钥）。
 * 未配置时使用模拟实现。
 */
export function createAsr(cfg: MeshWikiConfig['ai'], env: Record<string, string | undefined> = process.env): { asr: AsrProvider; note: string } {
  if (env.AI_MOCK === '1') return { asr: mockAsr(), note: '语音识别：模拟实现（AI_MOCK=1）' };
  return buildAsr(cfg, env, env.ASR_MODEL ?? cfg?.asr?.model);
}

function buildAsr(
  cfg: MeshWikiConfig['ai'],
  env: Record<string, string | undefined>,
  model: string | undefined,
  over: { provider?: 'openai' | 'gemini' | 'local' | 'dashscope' | 'mock'; baseUrl?: string; apiKey?: string; vocabularyId?: string } = {},
): { asr: AsrProvider; note: string } {
  const c = cfg?.asr ?? {};
  // 阿里云百炼（Fun-ASR / Paraformer 实时识别，Fun-ASR 极速版分段识别）：密钥为引擎的 apiKey / ASR_KEY_<ID> / DASHSCOPE_API_KEY，不沿用其他服务商的
  if (over.provider === 'dashscope') {
    const key = over.apiKey || env.DASHSCOPE_API_KEY;
    const m = model ?? 'fun-asr-realtime';
    // 极速版（fun-asr-flash-*）：一段一次 HTTP 请求，会议听写走分段方式
    if (key && isFlashModel(m)) return { asr: dashscopeFlashAsr({ apiKey: key, model: m, baseUrl: over.baseUrl, vocabularyId: over.vocabularyId }), note: `语音识别：${m}（阿里云百炼，分段）` };
    if (key) return { asr: dashscopeAsr({ apiKey: key, model: m, baseUrl: over.baseUrl, vocabularyId: over.vocabularyId }), note: `语音识别：${m}（阿里云百炼）` };
    return { asr: mockAsr(), note: '语音识别配置不完整（阿里云百炼需要密钥）' };
  }
  // 会议听写可以单独指定服务商（如自建的 local）；没指定时沿用 ai.asr
  const own = !!over.provider;
  const baseUrl = own ? over.baseUrl : (env.ASR_BASE_URL ?? c.baseUrl);
  const provider = own ? over.provider! : (c.provider ?? (baseUrl ? 'openai' : 'mock'));
  if (provider === 'local') {
    if (baseUrl) return { asr: localAsr({ baseUrl, apiKey: over.apiKey ?? (own ? undefined : c.apiKey) }), note: `语音识别：自建服务（${baseUrl}）` };
    return { asr: mockAsr(), note: '语音识别配置不完整（自建服务需要 baseUrl），暂用模拟实现' };
  }
  // 单独指定的服务（如 Groq）：密钥缺省沿用 ai.models 里同一地址的模型的密钥
  const norm = (u?: string) => (u ?? '').replace(/\/+$/, '');
  const sameHost = own && baseUrl ? cfg?.models?.find((m) => m.baseUrl && norm(m.baseUrl) === norm(baseUrl)) : undefined;
  const hostKey = sameHost ? env[`AI_KEY_${sameHost.id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`] || sameHost.apiKey : undefined;
  // 密钥缺省沿用大模型的（旧格式 ai.llm，或 ai.models 中的 gemini）
  const key =
    over.apiKey ||
    hostKey ||
    (own && provider === 'openai' ? undefined : env.ASR_API_KEY || c.apiKey || env.LLM_API_KEY || cfg?.llm?.apiKey || env.AI_KEY_GEMINI || cfg?.models?.find((m) => m.id === 'gemini')?.apiKey);
  if (provider === 'gemini') {
    if (model && key) return { asr: geminiAsr({ apiKey: key, model, baseUrl, language: c.language }), note: `语音识别：${model}（Gemini）` };
    return { asr: mockAsr(), note: '语音识别配置不完整（需要 ai.asr.model 与密钥），暂用模拟实现' };
  }
  if (provider === 'openai') {
    if (baseUrl && model && key) return { asr: openAiAsr({ baseUrl, model, apiKey: key, language: c.language ?? 'zh' }), note: `语音识别：${model}` };
    return { asr: mockAsr(), note: '语音识别配置不完整（需要 ai.asr.baseUrl、ai.asr.model 与密钥），暂用模拟实现' };
  }
  return { asr: mockAsr(), note: '语音识别：模拟实现' };
}

/** 会议听写：转写服务与每分钟价格（X 豆 / N 分钟；null 为免费）——单个引擎的简写（测试用） */
export interface MeetingAsr {
  provider: AsrProvider;
  price: BeanPrice | null;
}

/** 一个会议听写引擎：群主为群选择，价格可在管理后台调整（price 会被改写） */
export interface MeetingEngine {
  id: string;
  name: string;
  /** 底层模型（展示用） */
  model: string;
  note: string;
  provider: AsrProvider;
  price: BeanPrice | null;
  /** 配置里的每天免费分钟（不填为 null：沿用获取规则里的会议听写免费分钟） */
  freeDefault?: number | null;
  /** 生效的每天免费分钟（价格服务按后台设置写入） */
  freeMinutes?: number;
}

type MeetingCfg = NonNullable<NonNullable<NonNullable<MeshWikiConfig['ai']>['asr']>['meeting']>;
type EngineCfg = NonNullable<MeetingCfg['engines']>[number];

/**
 * 会议听写的引擎列表：ai.asr.meeting.engines（每项 id、name、provider、baseUrl、apiKey、model、price、note），第一个为缺省；
 * 没有 engines 时用 ai.asr.meeting 本身（旧格式）作为唯一的引擎 default：缺省沿用 ai.asr 的服务商与密钥，model 可另选。
 * 缺少密钥或地址的引擎不启用。price 缺省 1 豆 / 100 分钟。ai.asr.meeting.enabled 为 false 时关闭。
 */
export function createMeetingEngines(cfg: MeshWikiConfig['ai'], env: Record<string, string | undefined> = process.env): { engines: MeetingEngine[]; note: string } {
  const m: MeetingCfg = cfg?.asr?.meeting ?? {};
  if (m.enabled === false) return { engines: [], note: '会议听写：已关闭' };
  const list: (EngineCfg & { id: string })[] = m.engines?.length ? m.engines : [{ ...m, id: 'default', name: m.name }];
  const engines: MeetingEngine[] = [];
  const notes: string[] = [];
  const seen = new Set<string>();
  for (const e of list) {
    const id = String(e.id ?? '').trim();
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id) || seen.has(id)) {
      notes.push(`会议听写引擎 ${id || '（无 ID）'}：ID 无效或重复（小写字母、数字、- _），未启用`);
      continue;
    }
    seen.add(id);
    const price = e.price === undefined ? { ...DEFAULT_MEETING_PRICE } : normalizePrice(e.price);
    const freeDefault = typeof e.freeMinutes === 'number' && Number.isInteger(e.freeMinutes) && e.freeMinutes >= 0 ? e.freeMinutes : null;
    const model = e.model ?? (e.provider ? undefined : (env.ASR_MODEL ?? cfg?.asr?.model));
    if (env.AI_MOCK === '1') {
      engines.push({ id, name: e.name || id, model: model ?? 'mock', note: e.note ?? '', provider: e.provider === 'dashscope' && !isFlashModel(model ?? '') ? mockStreamAsr() : mockAsr(), price, freeDefault });
      continue;
    }
    const r = buildAsr(cfg, env, model, { provider: e.provider, baseUrl: e.baseUrl, vocabularyId: e.vocabularyId, apiKey: e.apiKey ?? env[`ASR_KEY_${id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`] });
    // 单独指定了服务却配置不完整：不启用（沿用 ai.asr 的引擎与“按住说话”一致，未配置时用模拟实现）
    if (r.asr.name === 'mock' && e.provider && e.provider !== 'mock') {
      notes.push(`会议听写引擎 ${id}：${r.note.replace(/^语音识别/, '')}，未启用`);
      continue;
    }
    engines.push({ id, name: e.name || model || id, model: model ?? (e.provider === 'local' ? '自建服务' : e.provider === 'dashscope' ? 'fun-asr-realtime' : r.asr.name), note: e.note ?? '', provider: r.asr, price, freeDefault });
  }
  const desc = engines.map((e) => `${e.name}（${e.model}）${e.price ? `［${e.price.beans} 豆 / ${e.price.uses} 分钟］` : '［免费］'}${e.freeDefault != null ? `［每天免费 ${e.freeDefault} 分钟］` : ''}`).join('、');
  return { engines, note: [engines.length ? `会议听写：${desc}` : '会议听写：没有可用的引擎', ...notes].join('；') };
}

/**
 * 按住说话（语音输入）的识别引擎：ai.asr.voice 为会议听写引擎 ID 的顺序列表（如 ["groq-whisper"]），依次尝试，
 * 最后用 ai.asr 本身兜底（"default" 可放在列表中间指定它的位置）。不填时只用 ai.asr。
 * 用途：把常用的语音输入放到免费额度多的引擎（如 Groq Whisper），限流或出错时自动换下一个。
 */
export function createVoiceAsr(base: { asr: AsrProvider; note: string }, meeting: MeetingEngine[], order: string[] | undefined): { asr: AsrProvider; note: string } {
  if (!order?.length) return base;
  const chain: { id: string; name: string; asr: AsrProvider }[] = [];
  const skipped: string[] = [];
  for (const id of [...order, 'default']) {
    if (chain.some((x) => x.id === id)) continue;
    if (id === 'default') {
      if (base.asr.name !== 'mock' || !chain.length) chain.push({ id, name: base.note.replace(/^语音识别：/, ''), asr: base.asr });
      continue;
    }
    const e = meeting.find((x) => x.id === id);
    if (e) chain.push({ id, name: `${e.name}（${e.model}）`, asr: e.provider });
    else skipped.push(id);
  }
  if (chain.length === 1) return { asr: chain[0]!.asr, note: `${base.note}${skipped.length ? `（ai.asr.voice 里的 ${skipped.join('、')} 不可用）` : ''}` };
  const asr: AsrProvider = {
    name: chain.map((x) => x.asr.name).join('>'),
    async transcribe(audio, mime, opts) {
      let last: unknown;
      for (const x of chain) {
        try {
          return await x.asr.transcribe(audio, mime, opts);
        } catch (err) {
          last = err;
          if (opts.signal?.aborted) break;
          console.warn(`[voice-asr] ${x.id} 失败，换下一个：${err instanceof Error ? err.message : err}`);
        }
      }
      throw last;
    },
  };
  return { asr, note: `语音输入：${chain.map((x) => x.name).join(' → ')}${skipped.length ? `（${skipped.join('、')} 不可用）` : ''}` };
}

/** 一档 AI 声音 */
export interface TtsEngine {
  id: string;
  name: string;
  price: BeanPrice | null;
  provider: TtsProvider;
}

/**
 * 云端朗读（AI 声音）：ai.tts.engines 为若干档（各档的服务商、model 与价格不同，如 1 豆 / 15 次）；旧格式的单个 ai.tts.model 视为一档。
 * 服务商（档内 provider，缺省 ai.tts.provider，再缺省 gemini）：
 * - gemini：密钥为档内 apiKey / 环境变量 TTS_KEY_<ID> / ai.tts.apiKey / TTS_API_KEY，缺省沿用 gemini 模型的密钥；
 * - google：Google Cloud TTS，密钥为档内 apiKey 或 TTS_KEY_<ID>（不沿用 Gemini 的密钥：那把密钥的项目不一定开通了 Cloud TTS）；model 缺省 Chirp3-HD；
 * - azure：Azure 神经语音，需要档内 apiKey（或 TTS_KEY_<ID>）和 region（如 eastasia）。
 * 未配置时为空：MeshChat 只提供本机声音。
 */
export function createTts(cfg: MeshWikiConfig['ai'], env: Record<string, string | undefined> = process.env): { engines: TtsEngine[]; note: string } {
  if (env.AI_MOCK === '1')
    return {
      engines: [
        { id: 'mock', name: '模拟', price: { beans: 1, uses: 15 }, provider: mockTts() },
        { id: 'mock-hd', name: '模拟 HD', price: { beans: 2, uses: 15 }, provider: mockTts() },
      ],
      note: '云端朗读：模拟实现（AI_MOCK=1）',
    };
  const c = cfg?.tts;
  if (!c) return { engines: [], note: '云端朗读：未配置（只提供本机声音）' };
  const list = c.engines?.length ? c.engines : c.model ? [{ id: 'default', name: c.model, model: c.model, provider: c.provider }] : [];
  const sharedKey = env.TTS_API_KEY || c.apiKey || env.AI_KEY_GEMINI || cfg?.models?.find((m) => m.id === 'gemini')?.apiKey;
  const engines: TtsEngine[] = [];
  const notes: string[] = [];
  for (const e of list) {
    const id = String(e.id ?? '').trim();
    if (!/^[a-z0-9_-]{1,40}$/i.test(id) || id === 'local' || engines.some((x) => x.id === id)) {
      notes.push(`语音档 ID 无效或重复：${id || '（空）'}`);
      continue;
    }
    const provider = e.provider ?? c.provider ?? 'gemini';
    const price = normalizePrice((e as { price?: unknown }).price);
    const name = e.name || id;
    if (provider === 'mock') {
      engines.push({ id, name, price, provider: mockTts() });
      continue;
    }
    const own = (e as { apiKey?: string }).apiKey || env[`TTS_KEY_${id.toUpperCase().replace(/-/g, '_')}`];
    const baseUrl = (e as { baseUrl?: string }).baseUrl;
    if (provider === 'google') {
      if (!own) notes.push(`语音档 ${id}：缺少 Google Cloud 的 apiKey，未启用`);
      else engines.push({ id, name, price, provider: googleTts({ apiKey: own, model: e.model, baseUrl }) });
      continue;
    }
    if (provider === 'azure') {
      const region = (e as { region?: string }).region;
      if (!own || !(region || baseUrl)) notes.push(`语音档 ${id}：缺少 Azure 的 apiKey 或 region，未启用`);
      else engines.push({ id, name, price, provider: azureTts({ apiKey: own, region: region ?? '', baseUrl }) });
      continue;
    }
    const key = own || sharedKey;
    if (!e.model || !key) {
      notes.push(`语音档 ${id}：缺少 model 或密钥，未启用`);
      continue;
    }
    engines.push({ id, name, price, provider: geminiTts({ apiKey: key, model: e.model, baseUrl: baseUrl ?? c.baseUrl }) });
  }
  const head = engines.length
    ? `云端朗读：${engines.map((e) => `${e.name}（${e.provider.model}${e.price ? `，${e.price.beans} 豆 / ${e.price.uses} 次` : '，免费'}）`).join('、')}`
    : '云端朗读：没有可用的语音档，只提供本机声音';
  return { engines, note: [head, ...notes].join('；') };
}

/** 联网搜索服务与价格 */
export interface WebSearch {
  provider: SearchProvider;
  price: BeanPrice | null;
}

/**
 * 联网搜索：ai.search（provider: tavily，apiKey / 环境变量 SEARCH_API_KEY，price 为群主付的价格）。未配置时为 null：群里没有“联网”开关。
 */
export function createSearch(cfg: MeshWikiConfig['ai'], env: Record<string, string | undefined> = process.env): { search: WebSearch | null; note: string } {
  if (env.AI_MOCK === '1') return { search: { provider: mockSearch(), price: { beans: 1, uses: 10 } }, note: '联网搜索：模拟实现（AI_MOCK=1）' };
  const c = cfg?.search;
  if (!c) return { search: null, note: '联网搜索：未配置' };
  const price = normalizePrice(c.price);
  if (c.provider === 'mock') return { search: { provider: mockSearch(), price }, note: '联网搜索：模拟实现' };
  const key = env.SEARCH_API_KEY || c.apiKey;
  if (!key) return { search: null, note: '联网搜索配置不完整（需要 ai.search.apiKey 或 SEARCH_API_KEY），未启用' };
  return {
    search: { provider: tavilySearch({ apiKey: key, maxResults: c.maxResults, depth: c.depth }), price },
    note: `联网搜索：Tavily${price ? `（${price.beans} 豆 / ${price.uses} 次，群主付）` : '（免费）'}`,
  };
}

/** 会议听写区分发言人：声音特征提取 + 固定阈值（不填时自动调整） */
export interface Diarization {
  embedder: SpeakerEmbedder;
  threshold?: number;
}

/**
 * 区分发言人：ai.asr.meeting.diarization（enabled、model、threshold）。需要 sherpa-onnx-node 和声纹模型，
 * 缺少时为 null（会议听写照常，只是不区分发言人）；AI_MOCK 时用模拟实现。
 */
export async function createDiarization(
  cfg: MeshWikiConfig['ai'],
  hasMeeting: boolean,
  env: Record<string, string | undefined> = process.env,
): Promise<{ diarization: Diarization | null; note: string }> {
  if (!hasMeeting) return { diarization: null, note: '区分发言人：未开启（没有会议听写）' };
  const d = cfg?.asr?.meeting?.diarization;
  if (d?.enabled === false) return { diarization: null, note: '区分发言人：已关闭' };
  const threshold = typeof d?.threshold === 'number' && d.threshold > 0 && d.threshold < 1 ? d.threshold : undefined;
  if (env.AI_MOCK === '1') return { diarization: { embedder: mockEmbedder(), threshold }, note: '区分发言人：模拟实现（AI_MOCK=1）' };
  const r = await sherpaEmbedder(d?.model);
  if (!r.embedder) return { diarization: null, note: `区分发言人：未启用（${r.note}）` };
  return { diarization: { embedder: r.embedder, threshold }, note: `区分发言人：${r.note}${threshold ? `，固定阈值 ${threshold}` : '，阈值按纠正自动调整'}` };
}
