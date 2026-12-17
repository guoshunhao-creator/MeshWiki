import { AsrError, tidyTranscript, type AsrOpts, type AsrPart, type AsrProvider, type AsrStream, type AsrStreamOpts } from './asr';
import { parseWav } from './speaker';
import { Mp3Stream, samplesToMp3 } from './mp3';

/**
 * 阿里云百炼（DashScope）实时语音识别：Fun-ASR（fun-asr-realtime，缺省）、Paraformer（paraformer-realtime-v2）等，WebSocket 接口，两者协议相同。
 * 一次任务：连接 → run-task → 等 task-started → 持续发音频（每帧约 0.2 秒）→ finish-task → 收齐结果 → task-finished。
 * 两种用法：
 * - 流式（openStream，会议听写的“实时”方式）：边录边发，断句交给服务端（max_sentence_silence），每说完一句回调一次；
 * - 整段（transcribe / transcribeTimed）：一段录音一次任务（服务端按接近实时的速度处理，一段 20 秒的录音要等 20 秒左右）。
 * 每句都有起止时间和每个字词的时间（区分发言人可用）。只在北京地域提供。
 * 热词：Fun-ASR 每次任务可以带上下文（群的热词和上一段文字）；另外百炼的热词表要先建好（每个账号最多 10 个），配置 vocabularyId 后对所有群生效。
 */
export const DASHSCOPE_WS = 'wss://dashscope.aliyuncs.com/api-ws/v1/inference';

/** 最小的 WebSocket 接口（Node 自带的 WebSocket 即可；测试时注入模拟实现） */
export interface WsLike {
  binaryType: string;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
}
export type WsFactory = (url: string, headers: Record<string, string>) => WsLike;
const nodeWs: WsFactory = (url, headers) => new (WebSocket as unknown as new (u: string, o: { headers: Record<string, string> }) => WsLike)(url, { headers });

/** 每次发送的音频字节数（16kHz 16 位单声道 0.2 秒，官方推荐） */
const CHUNK = 6400;

const FORMAT: Record<string, string> = { 'audio/mpeg': 'mp3', 'audio/aac': 'aac', 'audio/ogg': 'opus', 'audio/amr': 'amr' };

interface Sentence {
  begin_time?: number | null;
  end_time?: number | null;
  text?: string;
  sentence_end?: boolean;
  heartbeat?: boolean;
  words?: { begin_time?: number; end_time?: number; text?: string; punctuation?: string }[];
}

/** 服务端的一句 → AsrPart（秒，相对这个任务收到的第一个采样） */
function toPart(s: Sentence, fallbackEnd: number): AsrPart | null {
  if (!(s.text ?? '').trim()) return null;
  const words = (s.words ?? []).map((w) => ({ start: (w.begin_time ?? 0) / 1000, end: (w.end_time ?? 0) / 1000, text: `${w.text ?? ''}${w.punctuation ?? ''}`.trim() })).filter((w) => w.text);
  const start = s.begin_time != null ? s.begin_time / 1000 : (words[0]?.start ?? 0);
  const endMs = s.end_time ?? (words.length ? words.at(-1)!.end * 1000 : null);
  return { start, end: endMs != null ? endMs / 1000 : fallbackEnd, text: tidyTranscript(s.text ?? ''), ...(words.length ? { words } : {}) };
}

/**
 * Fun-ASR 实时识别的上下文（只有 fun-asr-realtime 及其快照支持）：一条 user 消息，放热词和上一段的结尾，
 * 总长不超过 400 字（接口上限，超出从后面截掉，所以热词放前面、限 150 字）。
 */
export function funContext(model: string, opts: Pick<AsrOpts, 'hotwords' | 'prev'>): { role: 'user'; content: { type: 'input_text'; text: string }[] }[] | null {
  if (!/^fun-asr-realtime(-\d{4}-\d{2}-\d{2})?$/.test(model)) return null;
  let words = '';
  for (const w of opts.hotwords ?? []) {
    if (words.length + w.length + 1 > 150) break;
    words += (words ? '、' : '') + w;
  }
  const head = words ? `相关的人名和术语：${words}` : '';
  const room = 400 - head.length - 6;
  const prev = (opts.prev ?? '').trim().slice(-Math.max(0, room));
  const text = [head, prev ? `上文：${prev}` : ''].filter(Boolean).join('\n');
  return text ? [{ role: 'user', content: [{ type: 'input_text', text }] }] : null;
}

export interface DashscopeCfg {
  apiKey: string;
  model: string;
  baseUrl?: string;
  vocabularyId?: string;
  languageHints?: string[];
  /** 流式时一句话结束的静音时长（毫秒，200–6000，缺省 1000：会议里边想边说，太短会把一句话腰斩，太长出字慢） */
  sentenceSilenceMs?: number;
  /** 流式时把 PCM 压成 MP3 再推（缺省开启：跨境线路带宽不够推原始音频） */
  compress?: boolean;
  ws?: WsFactory;
  timeoutMs?: number;
}

interface TaskOpts {
  format: string;
  rate: number;
  language?: string;
  hotwords?: string[];
  prev?: string;
  /** 流式：一句结束的静音时长 */
  silenceMs?: number;
  onSentence: (p: AsrPart) => void;
  /** 任务结束：err 为 null 时正常结束 */
  onDone: (err: Error | null) => void;
}

/** 一次识别任务：返回发送音频、结束和中止的方法；连接建立前发的音频先缓存 */
function openTask(cfg: DashscopeCfg, o: TaskOpts) {
  const open = cfg.ws ?? nodeWs;
  const taskId = crypto.randomUUID().replace(/-/g, '');
  const lang = o.language ?? 'zh';
  // Fun-ASR 只认第一个语种提示（中文模型本身能识别夹杂的英文）；Paraformer 可以给多个
  const fun = /^fun-asr/.test(cfg.model);
  const hints = cfg.languageHints ?? (lang === 'zh' && !fun ? ['zh', 'en'] : [lang]);
  const context = fun ? funContext(cfg.model, o) : null;
  let started = false;
  let finishing = false;
  let done = false;
  let pending: Uint8Array[] = [];
  let bytes = 0;
  let ws: WsLike | null = null;
  const header = (action: string) => ({ action, task_id: taskId, streaming: 'duplex' });
  const sendFinish = () => ws!.send(JSON.stringify({ header: header('finish-task'), payload: { input: {} } }));
  const end = (err: Error | null) => {
    if (done) return;
    done = true;
    try {
      ws?.close();
    } catch {
      /* 已关闭 */
    }
    o.onDone(err);
  };
  const sendAudio = (a: Uint8Array) => {
    for (let i = 0; i < a.length; i += CHUNK) ws!.send(a.subarray(i, Math.min(a.length, i + CHUNK)));
  };
  try {
    ws = open(cfg.baseUrl || DASHSCOPE_WS, { authorization: `bearer ${cfg.apiKey}` });
  } catch {
    queueMicrotask(() => end(new AsrError('无法连接语音识别服务')));
    return { send() {}, finish() {}, abort() {} };
  }
  const w = ws;
  w.binaryType = 'arraybuffer';
  w.onopen = () => {
    w.send(
      JSON.stringify({
        header: header('run-task'),
        payload: {
          task_group: 'audio',
          task: 'asr',
          function: 'recognition',
          model: cfg.model,
          parameters: {
            format: o.format,
            sample_rate: o.rate,
            language_hints: hints,
            ...(o.silenceMs ? { max_sentence_silence: o.silenceMs } : {}),
            ...(cfg.vocabularyId ? { vocabulary_id: cfg.vocabularyId } : {}),
          },
          input: context ? { context } : {},
        },
      }),
    );
  };
  w.onmessage = (ev) => {
    if (typeof ev.data !== 'string') return;
    let msg: { header?: { event?: string; error_code?: string; error_message?: string }; payload?: { output?: { sentence?: Sentence } } };
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    const event = msg.header?.event;
    if (event === 'task-started') {
      started = true;
      for (const a of pending) sendAudio(a);
      pending = [];
      if (finishing) sendFinish();
    } else if (event === 'result-generated') {
      const s = msg.payload?.output?.sentence;
      if (s?.sentence_end && !s.heartbeat) {
        const p = toPart(s, bytes / (o.rate * 2));
        if (p) o.onSentence(p);
      }
    } else if (event === 'task-finished') end(null);
    else if (event === 'task-failed') {
      const code = msg.header?.error_code ?? '';
      console.warn('[asr] dashscope 失败：', code, msg.header?.error_message);
      end(new AsrError(/auth|key|access/i.test(code) ? '语音识别服务的密钥无效' : '语音识别服务返回错误'));
    }
  };
  w.onerror = () => end(new AsrError('无法连接语音识别服务'));
  w.onclose = () => end(new AsrError('语音识别服务连接中断'));
  return {
    /** pcmBytes：这块对应的原始 PCM 字节数（压缩后发送时用来算时长） */
    send(a: Uint8Array, pcmBytes = a.length) {
      if (done || finishing) return;
      bytes += pcmBytes;
      if (!a.length) return;
      if (started) sendAudio(a);
      else pending.push(a);
    },
    finish() {
      if (done || finishing) return;
      finishing = true;
      if (started) sendFinish();
    },
    abort() {
      end(new AsrError('语音识别已取消'));
    },
  };
}

export function dashscopeAsr(cfg: DashscopeCfg): AsrProvider {
  function run(audio: Uint8Array<ArrayBuffer>, mime: string, opts: AsrOpts): Promise<{ text: string; parts: AsrPart[] }> {
    const base = mime.split(';')[0]!.trim();
    let format: string;
    let rate = 16000;
    if (base === 'audio/wav' || base === 'audio/x-wav' || base === 'audio/wave') {
      const w = parseWav(audio);
      if (!w) return Promise.reject(new AsrError('不支持的音频格式'));
      format = 'wav';
      rate = w.sampleRate;
    } else if (FORMAT[base]) format = FORMAT[base]!;
    else return Promise.reject(new AsrError('不支持的音频格式'));
    return new Promise((resolve, reject) => {
      const parts: AsrPart[] = [];
      let timedOut = false;
      const onAbort = () => task.abort();
      const timer = setTimeout(() => {
        timedOut = true;
        task.abort();
      }, cfg.timeoutMs ?? 60_000);
      const task = openTask(cfg, {
        format,
        rate,
        language: opts.language,
        hotwords: opts.hotwords,
        prev: opts.prev,
        onSentence: (p) => parts.push(p),
        onDone: (err) => {
          clearTimeout(timer);
          opts.signal?.removeEventListener('abort', onAbort);
          if (err) return reject(timedOut ? new AsrError('语音识别超时') : err);
          resolve({ text: tidyTranscript(parts.map((p) => p.text).join(' ')), parts });
        },
      });
      opts.signal?.addEventListener('abort', onAbort);
      task.send(audio);
      task.finish();
    });
  }

  return {
    name: 'dashscope',
    async transcribe(audio, mime, opts) {
      return (await run(audio, mime, opts)).text;
    },
    transcribeTimed: run,
    openStream(o: AsrStreamOpts): AsrStream {
      let finished: (() => void) | null = null;
      let closed = false;
      const mp3 = cfg.compress === false ? null : new Mp3Stream(o.sampleRate);
      const task = openTask(cfg, {
        format: mp3 ? 'mp3' : 'pcm',
        rate: o.sampleRate,
        language: o.language,
        hotwords: o.hotwords,
        prev: o.prev,
        silenceMs: cfg.sentenceSilenceMs ?? 1000,
        onSentence: o.onSentence,
        onDone: (err) => {
          closed = true;
          // 主动结束或中止时的错误不再上报
          if (err && !finished) o.onError(err);
          finished?.();
        },
      });
      return {
        push: (pcm) => (mp3 ? task.send(mp3.push(pcm), pcm.length) : task.send(pcm)),
        finish: () =>
          new Promise<void>((resolve) => {
            if (closed) return resolve();
            // 最多等 15 秒收尾（服务端没回 task-finished 时中止）
            const t = setTimeout(() => task.abort(), 15_000);
            finished = () => {
              clearTimeout(t);
              resolve();
            };
            if (mp3) task.send(mp3.flush(), 0);
            task.finish();
          }),
        abort: () => {
          finished ??= () => {};
          task.abort();
        },
      };
    },
  };
}

/**
 * Fun-ASR 极速版（fun-asr-flash-*）与千问录音识别（qwen-audio-3.1-asr-flash，北京地域，热词效果更好）：一段录音一次 HTTP 请求、直接返回结果（同步，不用上传 OSS、不用轮询），单段最长 5 分钟；
 * 会议听写走“停顿切段上传”方式（没有 openStream），每句、每词带时间（区分发言人可用），上下文放热词和上一段。
 * 地址：业务空间的地址（如 https://ws-xxx.ap-southeast-1.maas.aliyuncs.com，配置里写到 /compatible-mode/v1 也行，只取域名），
 * 不填时用国际站的通用地址。
 */
export const FLASH_PATH = '/api/v1/services/aigc/multimodal-generation/generation';
export const isFlashModel = (model: string) => /^fun-asr-flash/.test(model) || isQwenAsr(model);
/** 通义千问录音识别（qwen-audio-3.1-asr-flash 等，同一个接口；不含异步的 -filetrans）：另外支持每次请求带“即时热词” */
export const isQwenAsr = (model: string) => /^qwen[\w.-]*-asr-flash(?!.*filetrans)/.test(model);

/** 即时热词（千问）：{ 词: 权重 }，权重 1–5，人名、术语用 4；最多 30 个 */
export function qwenVocabulary(hotwords: string[] | undefined): Record<string, number> | null {
  const out: Record<string, number> = {};
  for (const w of hotwords ?? []) {
    const t = w.trim();
    if (!t || t.length > 20 || t in out) continue;
    out[t] = 4;
    if (Object.keys(out).length >= 30) break;
  }
  return Object.keys(out).length ? out : null;
}

export function flashUrl(baseUrl?: string) {
  if (!baseUrl) return `https://dashscope-intl.aliyuncs.com${FLASH_PATH}`;
  const u = new URL(baseUrl);
  return u.pathname.includes('/services/') ? u.toString() : `${u.origin}${FLASH_PATH}`;
}

type Msg = { role: 'user' | 'assistant'; content: Record<string, unknown>[] };

/** 请求里的消息：有上下文时先放“用户：热词”“助手：上一段文字”（接口要求的轮次），最后一条是录音 */
export function flashMessages(dataUri: string, opts: Pick<AsrOpts, 'hotwords' | 'prev'>): Msg[] {
  let words = '';
  for (const w of opts.hotwords ?? []) {
    if (words.length + w.length + 1 > 150) break;
    words += (words ? '、' : '') + w;
  }
  const prev = (opts.prev ?? '').trim().slice(-300);
  const msgs: Msg[] = [];
  if (words || prev) {
    msgs.push({ role: 'user', content: [{ type: 'input_text', text: words ? `相关的人名和术语：${words}` : '请转写会议录音' }] });
    msgs.push({ role: 'assistant', content: [{ type: 'text', text: prev || '好的' }] });
  }
  msgs.push({ role: 'user', content: [{ type: 'input_audio', input_audio: { data: dataUri } }] });
  return msgs;
}

/** 返回结果 → 各句（output.sentence 可能是一句或多句；没有句子时用 output.text） */
export function parseFlash(body: unknown, seconds: number): { text: string; parts: AsrPart[] } {
  const out = (body as { output?: { sentence?: Sentence | Sentence[]; sentences?: Sentence[]; text?: string } })?.output ?? {};
  const list = out.sentences ?? (Array.isArray(out.sentence) ? out.sentence : out.sentence ? [out.sentence] : []);
  const parts = list.map((s) => toPart(s, seconds)).filter((p): p is AsrPart => !!p);
  const text = tidyTranscript(parts.length ? parts.map((p) => p.text).join(' ') : (out.text ?? ''));
  if (!parts.length && text) parts.push({ start: 0, end: seconds, text });
  return { text, parts };
}

export interface FlashCfg {
  apiKey: string;
  model: string;
  /** WAV 压成 MP3 再发（缺省开启：上传量约为原来的 1/8） */
  compress?: boolean;
  baseUrl?: string;
  vocabularyId?: string;
  languageHints?: string[];
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export function dashscopeFlashAsr(cfg: FlashCfg): AsrProvider {
  const url = flashUrl(cfg.baseUrl);
  const doFetch = cfg.fetch ?? fetch;
  async function run(audio: Uint8Array<ArrayBuffer>, mime: string, opts: AsrOpts): Promise<{ text: string; parts: AsrPart[] }> {
    const base = mime.split(';')[0]!.trim();
    let format: string;
    let rate: number | undefined;
    let data: Uint8Array = audio;
    let dataMime = base;
    if (base === 'audio/wav' || base === 'audio/x-wav' || base === 'audio/wave') {
      const w = parseWav(audio);
      if (!w) throw new AsrError('不支持的音频格式');
      rate = w.sampleRate;
      if (cfg.compress === false) (format = 'wav'), (dataMime = 'audio/wav');
      else (format = 'mp3'), (dataMime = 'audio/mpeg'), (data = samplesToMp3(w.samples, rate));
    } else if (FORMAT[base]) format = FORMAT[base]!;
    else throw new AsrError('不支持的音频格式');
    const dataUri = `data:${dataMime};base64,${Buffer.from(data).toString('base64')}`;
    const lang = opts.language ?? 'zh';
    const vocab = isQwenAsr(cfg.model) ? qwenVocabulary(opts.hotwords) : null;
    // 跨境上传一段 25 秒的录音有时要 20–35 秒，等久一点，免得超时后整段重传、反复失败被丢掉
    const timeout = AbortSignal.timeout(cfg.timeoutMs ?? 60_000);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    let res: Response;
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${cfg.apiKey}`, 'content-type': 'application/json', 'x-dashscope-sse': 'disable' },
        body: JSON.stringify({
          model: cfg.model,
          input: { messages: flashMessages(dataUri, opts) },
          parameters: {
            format,
            ...(rate ? { sample_rate: rate } : {}),
            language_hints: cfg.languageHints ?? [lang],
            ...(cfg.vocabularyId ? { vocabulary_id: cfg.vocabularyId } : {}),
            ...(vocab ? { vocabulary: vocab } : {}),
          },
        }),
        signal,
      });
    } catch (e) {
      if (timeout.aborted) throw new AsrError('语音识别超时');
      if (opts.signal?.aborted) throw new AsrError('语音识别已取消');
      console.warn('[asr] fun-asr-flash 连接失败：', e instanceof Error ? e.message : e);
      throw new AsrError('无法连接语音识别服务');
    }
    const raw = await res.text();
    let body: unknown = null;
    try {
      body = JSON.parse(raw);
    } catch {
      /* 不是 JSON */
    }
    if (!res.ok) {
      const b = body as { code?: string; message?: string } | null;
      // 这段没识别出字（噪音、咳嗽、翻纸）：千问当作错误返回，按“没有文字”处理，免得前端反复重传、堵住后面的段
      if (/HAVE_NO_WORDS|NO_VALID_AUDIO|SUCCESS_WITH_NO_VALID_FRAGMENT/i.test(`${b?.code ?? ''} ${b?.message ?? ''}`)) return { text: '', parts: [] };
      console.warn('[asr] fun-asr-flash 失败：', res.status, b?.code ?? '', b?.message ?? raw.slice(0, 200));
      throw new AsrError(res.status === 401 || res.status === 403 || /auth|key|access/i.test(b?.code ?? '') ? '语音识别服务的密钥无效' : '语音识别服务返回错误');
    }
    return parseFlash(body, opts.seconds);
  }
  return {
    name: 'dashscope-flash',
    shortSegments: true,
    async transcribe(audio, mime, opts) {
      return (await run(audio, mime, opts)).text;
    },
    transcribeTimed: run,
  };
}
