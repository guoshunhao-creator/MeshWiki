import { normalizePrice, PPT_PAGE_PRICE, type BeanPrice, type MediaUnit } from '@meshwiki/schema';
import type { MeshWikiConfig } from '../../../../scripts/config.mjs';

/**
 * 多模态生成引擎（图片 / 视频 / 音乐）。每项功能可配多个引擎，按顺序尝试（第一个为缺省，失败或限流时换下一个）。
 * - google：Gemini API 的 Interactions 接口（Nano Banana 出图与改图、Gemini Omni 出视频、Lyria 3 出音乐），一次请求直接返回 base64 内容；
 * - dashscope：阿里云百炼（千问图像 2.0 出图与改图：同步接口；万相 2.7 出视频：异步任务，轮询）；返回的是 24 小时有效的地址，立即下载；
 * - mock：模拟实现（测试与 AI_MOCK=1），返回内置的小文件。
 * PPT 不是单独的引擎：大纲由对话模型生成，配图用图片引擎（见 chat/ppt.ts）。
 */

export type MediaEngineTool = 'image' | 'video' | 'music';

/** 输入的图片（改图的参考图、视频的首帧） */
export interface MediaImage {
  mime: string;
  /** base64 */
  data: string;
}

export interface ImageReq {
  tool: 'image';
  prompt: string;
  aspect: string;
  count: number;
  images?: MediaImage[];
}
export interface VideoReq {
  tool: 'video';
  prompt: string;
  seconds: number;
  aspect: '16:9' | '9:16';
  image?: MediaImage;
}
export interface MusicReq {
  tool: 'music';
  prompt: string;
  lyrics?: string;
  instrumental: boolean;
}
export type MediaReq = ImageReq | VideoReq | MusicReq;

/** 生成结果：文件字节、类型，以及附带的文字（如歌词） */
export interface MediaOut {
  bytes: Uint8Array;
  mime: string;
  kind: 'image' | 'video' | 'audio';
  duration_ms?: number;
  text?: string;
}

export interface MediaEngine {
  /** 英文标识（价格键 price:media:<id>），确定后不要改 */
  id: string;
  name: string;
  tool: MediaEngineTool;
  /** 音乐：song 完整歌曲、clip 30 秒片段 */
  variant?: 'song' | 'clip';
  provider: 'google' | 'dashscope' | 'mock';
  model: string;
  /** X 豆 / N 单位（张、秒、首、段） */
  price: BeanPrice | null;
  unit: MediaUnit;
  run(req: MediaReq, signal?: AbortSignal): Promise<MediaOut[]>;
}

export class MediaError extends Error {
  /** 内容被安全策略拦截（不换引擎重试，直接告诉用户） */
  blocked?: boolean;
}

const GOOGLE_BASE = 'https://generativelanguage.googleapis.com';
const API_REVISION = '2026-05-20';
const DASHSCOPE_BASE = 'https://dashscope.aliyuncs.com';

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    const t = setTimeout(res, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), rej(new MediaError('已取消'))), { once: true });
  });

const b64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));

async function download(url: string, signal?: AbortSignal, headers: Record<string, string> = {}): Promise<{ bytes: Uint8Array; mime: string }> {
  const res = await fetch(url, { signal: AbortSignal.any([AbortSignal.timeout(180_000), ...(signal ? [signal] : [])]), headers });
  if (!res.ok) throw new MediaError(`下载生成结果失败（${res.status}）`);
  return { bytes: new Uint8Array(await res.arrayBuffer()), mime: (res.headers.get('content-type') ?? '').split(';')[0]! };
}

// ---------------- Google（Interactions 接口） ----------------

interface Block {
  type?: string;
  text?: string;
  data?: string;
  uri?: string;
  mime_type?: string;
}

/** 从 Interaction 返回里取出所有内容块（steps[].content[]，以及 output_* 便捷字段） */
export function interactionBlocks(j: unknown): Block[] {
  const out: Block[] = [];
  const o = (j ?? {}) as { steps?: { type?: string; content?: Block[] | Block }[]; outputs?: Block[] };
  for (const s of o.steps ?? []) {
    if (s.type && s.type !== 'model_output') continue;
    const c = s.content;
    if (Array.isArray(c)) out.push(...c);
    else if (c) out.push(c);
  }
  for (const b of o.outputs ?? []) out.push(b);
  return out;
}

function googleCall(apiKey: string, baseUrl = GOOGLE_BASE) {
  return async (body: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<Block[]> => {
    let res: Response;
    try {
      res = await fetch(`${baseUrl.replace(/\/$/, '')}/v1beta/interactions`, {
        method: 'POST',
        signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]),
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey, 'api-revision': API_REVISION },
        body: JSON.stringify(body),
      });
    } catch (e) {
      throw new MediaError(e instanceof Error && e.name === 'TimeoutError' ? '生成超时' : '无法连接 Google 生成服务');
    }
    const text = await res.text();
    let j: { status?: string; errors?: { message?: string }[]; error?: { message?: string; status?: string } } = {};
    try {
      j = JSON.parse(text);
    } catch {
      /* 非 JSON */
    }
    if (!res.ok || j.status === 'failed') {
      const msg = j.error?.message ?? j.errors?.[0]?.message ?? text.slice(0, 200);
      const err = new MediaError(`Google 生成服务返回错误（${res.status}）：${msg}`);
      err.blocked = /safety|blocked|policy|prohibited/i.test(msg);
      throw err;
    }
    return interactionBlocks(j);
  };
}

/** 视频较大时以文件地址返回：等文件就绪后下载 */
async function googleFile(apiKey: string, uri: string, baseUrl: string, signal?: AbortSignal): Promise<Uint8Array> {
  const id = /files\/([^/:?]+)/.exec(uri)?.[1];
  const head = { 'x-goog-api-key': apiKey };
  if (id) {
    for (let i = 0; i < 60; i++) {
      const r = await fetch(`${baseUrl}/v1beta/files/${id}`, { headers: head, signal });
      const s = r.ok ? ((await r.json()) as { state?: string }).state : undefined;
      if (s === 'ACTIVE') break;
      if (s === 'FAILED') throw new MediaError('视频文件处理失败');
      await sleep(3000, signal);
    }
    return (await download(`${baseUrl}/v1beta/files/${id}:download?alt=media`, signal, head)).bytes;
  }
  return (await download(uri, signal, head)).bytes;
}

function googleEngine(base: Omit<MediaEngine, 'run'>, apiKey: string, baseUrl = GOOGLE_BASE): MediaEngine {
  const call = googleCall(apiKey, baseUrl);
  const parts = (prompt: string, images: MediaImage[] = []) => [{ type: 'text', text: prompt }, ...images.map((i) => ({ type: 'image', mime_type: i.mime, data: i.data }))];
  return {
    ...base,
    async run(req, signal) {
      if (req.tool === 'image') {
        // 一次请求出一张；多张时并行
        const one = async () => {
          const blocks = await call(
            { model: base.model, input: parts(req.prompt, req.images), response_format: { type: 'image', mime_type: 'image/jpeg', aspect_ratio: req.aspect, image_size: '2K' } },
            150_000,
            signal,
          );
          const img = blocks.filter((b) => b.type === 'image' && b.data).at(-1);
          if (!img) {
            const why = blocks.find((b) => b.type === 'text')?.text;
            const err = new MediaError(why ? `没有生成图片：${why.slice(0, 200)}` : '没有生成图片');
            err.blocked = true;
            throw err;
          }
          return { bytes: b64(img.data!), mime: img.mime_type ?? 'image/jpeg', kind: 'image' as const };
        };
        return Promise.all(Array.from({ length: Math.max(1, req.count) }, one));
      }
      if (req.tool === 'video') {
        const blocks = await call(
          {
            model: base.model,
            input: req.image ? [{ type: 'image', mime_type: req.image.mime, data: req.image.data }, { type: 'text', text: req.prompt }] : req.prompt,
            response_format: { type: 'video', duration: `${req.seconds}s`, aspect_ratio: req.aspect, resolution: '720p' },
          },
          600_000,
          signal,
        );
        const v = blocks.find((b) => b.type === 'video' && (b.data || b.uri));
        if (!v) throw new MediaError('没有生成视频');
        const bytes = v.data ? b64(v.data) : await googleFile(apiKey, v.uri!, baseUrl, signal);
        return [{ bytes, mime: v.mime_type ?? 'video/mp4', kind: 'video', duration_ms: req.seconds * 1000 }];
      }
      const blocks = await call({ model: base.model, input: req.lyrics ? `${req.prompt}\n\nLyrics:\n${req.lyrics}` : `${req.prompt}${req.instrumental ? '\n(Instrumental only, no vocals.)' : ''}` }, 300_000, signal);
      const a = blocks.find((b) => b.type === 'audio' && b.data);
      if (!a) throw new MediaError('没有生成音乐');
      const lyrics = blocks.filter((b) => b.type === 'text' && b.text).map((b) => b.text!.trim()).join('\n\n');
      return [{ bytes: b64(a.data!), mime: a.mime_type ?? 'audio/mpeg', kind: 'audio', ...(lyrics ? { text: lyrics } : {}) }];
    },
  };
}

// ---------------- 阿里云百炼 ----------------

/** 千问图像的推荐尺寸（总像素 512² ~ 2048²） */
const QWEN_SIZE: Record<string, string> = { '16:9': '2688*1536', '9:16': '1536*2688', '1:1': '2048*2048', '4:3': '2368*1728', '3:4': '1728*2368' };

function dashscopeEngine(base: Omit<MediaEngine, 'run'>, cfg: { apiKey: string; baseUrl?: string; imageModel?: string }): MediaEngine {
  const root = (cfg.baseUrl || DASHSCOPE_BASE).replace(/\/$/, '');
  const auth = { authorization: `Bearer ${cfg.apiKey}`, 'content-type': 'application/json' };
  const post = async (path: string, body: unknown, signal: AbortSignal | undefined, extra: Record<string, string> = {}) => {
    let res: Response;
    try {
      res = await fetch(`${root}${path}`, { method: 'POST', headers: { ...auth, ...extra }, body: JSON.stringify(body), signal: AbortSignal.any([AbortSignal.timeout(180_000), ...(signal ? [signal] : [])]) });
    } catch (e) {
      throw new MediaError(e instanceof Error && e.name === 'TimeoutError' ? '生成超时' : '无法连接阿里云百炼');
    }
    const j = (await res.json().catch(() => ({}))) as { code?: string; message?: string; output?: Record<string, unknown> };
    if (!res.ok || j.code) {
      const err = new MediaError(`阿里云百炼返回错误（${res.status}）：${j.message ?? j.code ?? ''}`);
      err.blocked = /DataInspection|inappropriate|green/i.test(`${j.code} ${j.message}`);
      throw err;
    }
    return j.output ?? {};
  };
  return {
    ...base,
    async run(req, signal) {
      if (req.tool === 'image') {
        const content = [...(req.images ?? []).slice(0, 3).map((i) => ({ image: `data:${i.mime};base64,${i.data}` })), { text: req.prompt }];
        const out = (await post(
          '/api/v1/services/aigc/multimodal-generation/generation',
          { model: base.model, input: { messages: [{ role: 'user', content }] }, parameters: { n: Math.min(Math.max(req.count, 1), 4), ...(req.images?.length ? {} : { size: QWEN_SIZE[req.aspect] ?? QWEN_SIZE['1:1'] }), prompt_extend: true, watermark: false } },
          signal,
        )) as { choices?: { message?: { content?: { image?: string }[] } }[] };
        const urls = (out.choices ?? []).flatMap((c) => c.message?.content ?? []).map((c) => c.image).filter((u): u is string => !!u);
        if (!urls.length) throw new MediaError('没有生成图片');
        return Promise.all(urls.map(async (u) => ({ ...(await download(u, signal)), kind: 'image' as const }))).then((list) => list.map((x) => ({ ...x, mime: x.mime.startsWith('image/') ? x.mime : 'image/png' })));
      }
      if (req.tool === 'video') {
        const model = req.image ? (cfg.imageModel ?? base.model.replace('-t2v', '-i2v')) : base.model;
        const out = (await post(
          '/api/v1/services/aigc/video-generation/video-synthesis',
          {
            model,
            input: { prompt: req.prompt, ...(req.image ? { img_url: `data:${req.image.mime};base64,${req.image.data}` } : {}) },
            parameters: { resolution: '720P', duration: req.seconds, prompt_extend: true, watermark: false, ...(req.image ? {} : { ratio: req.aspect }) },
          },
          signal,
          { 'X-DashScope-Async': 'enable' },
        )) as { task_id?: string };
        if (!out.task_id) throw new MediaError('视频任务创建失败');
        // 轮询：一般 1–5 分钟，最多等 10 分钟
        for (let i = 0; i < 60; i++) {
          await sleep(10_000, signal);
          const r = await fetch(`${root}/api/v1/tasks/${out.task_id}`, { headers: auth, signal });
          const j = (await r.json().catch(() => ({}))) as { output?: { task_status?: string; video_url?: string; message?: string; code?: string } };
          const s = j.output?.task_status;
          if (s === 'SUCCEEDED' && j.output?.video_url) return [{ ...(await download(j.output.video_url, signal)), mime: 'video/mp4', kind: 'video', duration_ms: req.seconds * 1000 }];
          if (s === 'FAILED' || s === 'CANCELED' || s === 'UNKNOWN') {
            const err = new MediaError(`视频生成失败：${j.output?.message ?? s}`);
            err.blocked = /DataInspection|inappropriate/i.test(`${j.output?.code} ${j.output?.message}`);
            throw err;
          }
        }
        throw new MediaError('视频生成超时');
      }
      throw new MediaError('阿里云百炼暂不提供音乐生成');
    },
  };
}

// ---------------- 模拟实现 ----------------

/** 8×8 的蓝色 PNG */
const MOCK_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGOQq7iDFTEMLQkA9VVcgUEvJ4sAAAAASUVORK5CYII=';

export function mockMediaEngine(base: Omit<MediaEngine, 'run'>, delayMs = 0): MediaEngine {
  return {
    ...base,
    async run(req, signal) {
      if (delayMs) await sleep(delayMs, signal);
      if (req.prompt.includes('[mock-fail]')) throw new MediaError('模拟失败');
      if (req.prompt.includes('[mock-block]')) {
        const e = new MediaError('内容不符合安全规范');
        e.blocked = true;
        throw e;
      }
      if (req.tool === 'image') return Array.from({ length: req.count }, () => ({ bytes: b64(MOCK_PNG), mime: 'image/png', kind: 'image' as const }));
      if (req.tool === 'video') return [{ bytes: new TextEncoder().encode('mock-video'), mime: 'video/mp4', kind: 'video', duration_ms: req.seconds * 1000 }];
      return [{ bytes: new TextEncoder().encode('mock-audio'), mime: 'audio/mpeg', kind: 'audio', text: req.instrumental ? undefined : '（模拟歌词）' }];
    },
  };
}

// ---------------- 配置 ----------------

type MediaCfg = NonNullable<NonNullable<MeshWikiConfig['ai']>['media']>;
type EngineCfg = NonNullable<MediaCfg['engines']>[number];

/** 缺省引擎：价格 = 官方 API 价格 × 2，按 1 豆 = 1 元、1 美元 = 7 元折算（见 docs/MeshChat-多模态功能实施方案.md） */
export const DEFAULT_MEDIA_ENGINES: EngineCfg[] = [
  { id: 'nano-banana-pro', name: 'Nano Banana Pro', tool: 'image', provider: 'google', model: 'gemini-3-pro-image', price: { beans: 47, uses: 25 } },
  { id: 'qwen-image', name: '千问图像 2.0 Pro', tool: 'image', provider: 'dashscope', model: 'qwen-image-2.0-pro', price: { beans: 28, uses: 25 } },
  { id: 'omni-flash', name: 'Gemini Omni Flash', tool: 'video', provider: 'google', model: 'gemini-omni-1.2-flash', price: { beans: 49, uses: 50 } },
  { id: 'wan-video', name: '万相 2.7', tool: 'video', provider: 'dashscope', model: 'wan2.7-t2v', imageModel: 'wan2.7-i2v', price: { beans: 6, uses: 5 } },
  { id: 'lyria-song', name: 'Lyria 3.5', tool: 'music', variant: 'song', provider: 'google', model: 'lyria-3.5', price: { beans: 28, uses: 25 } },
  { id: 'lyria-clip', name: 'Lyria 3 Clip', tool: 'music', variant: 'clip', provider: 'google', model: 'lyria-3-clip-preview', price: { beans: 14, uses: 25 } },
];

const UNIT: Record<MediaEngineTool, MediaUnit> = { image: 'image', video: 'second', music: 'song' };

export interface MediaSetup {
  engines: MediaEngine[];
  /** 文件目录（空为数据目录下的 media） */
  dir?: string;
  /** 每个群的文件总容量（MB） */
  groupQuotaMB: number;
  /** 全站同时进行的生成任务上限 */
  maxJobs: number;
  /** PPT 每页的价格（配置 ai.media.pptPrice，缺省 0.1 豆 / 页；null 为免费）；undefined 为没有 PPT 功能（多模态未配置） */
  pptPrice?: BeanPrice | null;
}

/**
 * ai.media：多模态生成。不配置时没有生成功能（上传图片与看图照常）。
 * engines 不填时用内置的缺省列表（Google 在前、阿里备用）；密钥：引擎的 apiKey，或 media.google.apiKey / GEMINI_API_KEY / AI_KEY_GEMINI / ai.models 里 id 为 gemini 的模型；
 * 阿里为 media.dashscope.apiKey / DASHSCOPE_API_KEY（baseUrl 为业务空间地址，缺省 https://dashscope.aliyuncs.com）。缺少密钥的引擎不启用。
 */
export function createMedia(cfg: MeshWikiConfig['ai'], env: Record<string, string | undefined> = process.env): { media: MediaSetup; note: string } {
  const c = cfg?.media;
  const base = { dir: c?.dir || undefined, groupQuotaMB: c?.groupQuotaMB ?? 500, maxJobs: c?.maxJobs ?? 4 };
  if (env.AI_MOCK === '1') {
    const engines = DEFAULT_MEDIA_ENGINES.map((e) => mockMediaEngine({ id: e.id, name: `${e.name}（模拟）`, tool: e.tool, variant: e.variant, provider: 'mock', model: e.model, price: normalizePrice(e.price), unit: e.tool === 'music' && e.variant === 'clip' ? 'clip' : UNIT[e.tool] }, 800));
    return { media: { ...base, engines, pptPrice: { ...PPT_PAGE_PRICE } }, note: '多模态生成：模拟实现（AI_MOCK=1）' };
  }
  if (!c || c.enabled === false) return { media: { ...base, engines: [] }, note: '多模态生成：未配置' };
  const googleKey = c.google?.apiKey || env.GEMINI_API_KEY || env.AI_KEY_GEMINI || cfg?.models?.find((m) => m.id === 'gemini')?.apiKey;
  const dashKey = c.dashscope?.apiKey || env.DASHSCOPE_API_KEY;
  const engines: MediaEngine[] = [];
  const notes: string[] = [];
  for (const e of c.engines?.length ? c.engines : DEFAULT_MEDIA_ENGINES) {
    const id = String(e.id ?? '').trim();
    if (!/^[a-z0-9_-]{1,40}$/i.test(id) || engines.some((x) => x.id === id) || !['image', 'video', 'music'].includes(e.tool)) {
      notes.push(`生成引擎配置无效：${id || '（空）'}`);
      continue;
    }
    if (e.enabled === false) continue;
    const b: Omit<MediaEngine, 'run'> = {
      id,
      name: e.name || id,
      tool: e.tool,
      variant: e.tool === 'music' ? (e.variant ?? 'song') : undefined,
      provider: e.provider ?? 'google',
      model: e.model,
      price: normalizePrice(e.price),
      unit: e.tool === 'music' && e.variant === 'clip' ? 'clip' : UNIT[e.tool],
    };
    if (b.provider === 'mock') engines.push(mockMediaEngine(b));
    else if (b.provider === 'google') {
      const key = e.apiKey || googleKey;
      if (key) engines.push(googleEngine(b, key, e.baseUrl || c.google?.baseUrl));
      else notes.push(`${b.name}：缺少 Google 的密钥，未启用`);
    } else if (b.provider === 'dashscope') {
      const key = e.apiKey || dashKey;
      if (key) engines.push(dashscopeEngine(b, { apiKey: key, baseUrl: e.baseUrl || c.dashscope?.baseUrl, imageModel: e.imageModel }));
      else notes.push(`${b.name}：缺少阿里云百炼的密钥，未启用`);
    }
  }
  const list = (t: MediaEngineTool) => engines.filter((x) => x.tool === t).map((x) => x.name).join(' → ') || '无';
  const pptPrice = c.pptPrice === null ? null : (normalizePrice(c.pptPrice) ?? { ...PPT_PAGE_PRICE });
  return { media: { ...base, engines, pptPrice }, note: [`多模态生成：图片 ${list('image')}；视频 ${list('video')}；音乐 ${list('music')}；PPT ${pptPrice ? `${pptPrice.beans} 豆 / ${pptPrice.uses} 页` : '免费'}（配图另计）`, ...notes].join('；') };
}
