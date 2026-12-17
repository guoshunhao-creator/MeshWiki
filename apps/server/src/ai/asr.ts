import * as OpenCC from 'opencc-js/t2cn';
/**
 * 语音识别接口（按住说话 → 文字）：
 * - openai：OpenAI 兼容的 /audio/transcriptions（OpenAI Whisper、SiliconFlow SenseVoice 等）；
 * - local：自建的识别服务（deploy/asr/asr_server.py，sherpa-onnx + SenseVoice / Paraformer），POST /transcribe 原始音频；
 * - mock：模拟实现（开发与测试；未配置时使用）。
 * 录音只在内存中转交识别服务，不落盘。
 */
/**
 * context：给能理解指令的模型（Gemini）的上下文说明；
 * prompt：给 Whisper 类接口的提示文字（被当作“前面说过的话”，放热词和前文结尾）；不填时取 context 的最后一小段；
 * hotwords / prev：热词和上一段文字（Fun-ASR 的上下文）
 */
export type AsrOpts = {
  language?: string;
  seconds: number;
  signal?: AbortSignal;
  context?: string;
  prompt?: string;
  /** 热词（人名、术语）与上一段文字：给支持结构化上下文的服务（如 Fun-ASR） */
  hotwords?: string[];
  prev?: string;
};
/** 带时间的一句（秒，相对这段录音的开头） */
export interface AsrPart {
  start: number;
  end: number;
  text: string;
  /** 这句里每个词的时间（有的服务商才有；用来在换人的地方切开文字） */
  words?: { start: number; end: number; text: string }[];
}
/** 流式识别的参数：音频为 16 位单声道 PCM（小端）；每说完一句回调一次（时间为秒，相对这次流收到的第一个采样） */
export interface AsrStreamOpts {
  sampleRate: number;
  language?: string;
  hotwords?: string[];
  prev?: string;
  onSentence: (p: AsrPart) => void;
  /** 连接断开、服务端报错（之后这个流不能再用） */
  onError: (e: Error) => void;
}
export interface AsrStream {
  push(pcm: Uint8Array): void;
  /** 发完了：等最后的结果回来（resolve 之前会把剩下的句子都回调完） */
  finish(): Promise<void>;
  abort(): void;
}

export interface AsrProvider {
  readonly name: string;
  /** 会议听写分段方式时用短分段、同时传 2 段（一段一次请求、能带上下文的引擎） */
  readonly shortSegments?: boolean;
  /** 流式识别（边录边发，服务端断句）：会议听写的“实时”方式；不支持的服务商没有这个方法 */
  openStream?(opts: AsrStreamOpts): AsrStream;
  transcribe(audio: Uint8Array<ArrayBuffer>, mime: string, opts: AsrOpts): Promise<string>;
  /** 按句返回文字与起止时间（会议听写区分发言人用）；不支持的服务商没有这个方法 */
  transcribeTimed?(audio: Uint8Array<ArrayBuffer>, mime: string, opts: AsrOpts): Promise<{ text: string; parts: AsrPart[] }>;
}

export class AsrError extends Error {}

const EXT: Record<string, string> = { 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac' };

export function openAiAsr(cfg: { baseUrl: string; apiKey: string; model: string; language?: string }): AsrProvider {
  const url = `${cfg.baseUrl.replace(/\/$/, '')}/audio/transcriptions`;
  async function call(audio: Uint8Array<ArrayBuffer>, mime: string, opts: AsrOpts, timed: boolean) {
    const base = mime.split(';')[0]!.trim();
    const form = new FormData();
    form.append('file', new Blob([audio], { type: base }), `voice.${EXT[base] ?? 'webm'}`);
    form.append('model', cfg.model);
    const lang = opts.language ?? cfg.language;
    if (lang) form.append('language', lang);
    form.append('response_format', timed ? 'verbose_json' : 'json');
    if (timed) {
      form.append('timestamp_granularities[]', 'segment');
      form.append('timestamp_granularities[]', 'word');
    }
    // Whisper 类接口的 prompt（上限约 224 个 token，取最后一小段）：帮助识别专有名词、保持简体与前后一致
    const prompt = opts.prompt ?? opts.context?.slice(-150);
    if (prompt) form.append('prompt', prompt);
    let res: Response;
    try {
      res = await fetch(url, { method: 'POST', body: form, headers: { authorization: `Bearer ${cfg.apiKey}` }, signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(opts.signal ? [opts.signal] : [])]) });
    } catch (e) {
      throw new AsrError(e instanceof Error && e.name === 'TimeoutError' ? '语音识别超时' : '无法连接语音识别服务');
    }
    if (!res.ok) throw new AsrError(`语音识别服务返回错误（${res.status}）`);
    return (await res.json().catch(() => ({}))) as {
      text?: string;
      segments?: { start?: number; end?: number; text?: string; no_speech_prob?: number }[];
      words?: { start?: number; end?: number; word?: string }[];
    };
  }
  return {
    name: 'openai',
    async transcribe(audio, mime, opts) {
      const j = await call(audio, mime, opts, false);
      return dropHallucination(tidyTranscript(j.text ?? ''));
    },
    async transcribeTimed(audio, mime, opts) {
      const j = await call(audio, mime, opts, true);
      // 每句单独过滤套话；接口没有返回分句时整段作为一句
      const raw = j.segments?.length ? j.segments : [{ start: 0, end: opts.seconds, text: j.text ?? '' }];
      const parts = raw
        .filter((x) => (x.no_speech_prob ?? 0) < 0.9)
        .map((x) => ({ start: Math.max(0, Number(x.start) || 0), end: Math.max(0, Number(x.end) || 0), text: dropHallucination(tidyTranscript(x.text ?? '')) }))
        .filter((x) => x.text);
      // 词的时间分到各句（按词的中点落在哪句）
      const words = (j.words ?? []).map((w) => ({ start: Number(w.start) || 0, end: Number(w.end) || 0, text: String(w.word ?? '').trim() })).filter((w) => w.text);
      if (words.length)
        for (const p of parts as AsrPart[]) {
          const mine = words.filter((w) => (w.start + w.end) / 2 >= p.start && (w.start + w.end) / 2 < p.end + 0.01);
          if (mine.length) p.words = mine;
        }
      return { text: tidyTranscript(parts.map((x) => x.text).join(' ')), parts };
    },
  };
}

/**
 * Whisper 在静音、噪音或音乐时常凭空输出训练数据里的字幕套话（“请不吝点赞订阅”“字幕由 Amara.org 社区提供”等）。
 * 整段只有这类话时当作没有说话。
 */
const HALLUCINATIONS = [
  /请不吝点赞|点赞.{0,6}订阅.{0,6}(转发|打赏)|订阅我的频道|明镜与点点栏目/,
  /字幕(由|提供|制作)|Amara\.org|中文字幕|字幕组/i,
  /^(谢谢|感谢)(大家|您|你们)?(的)?(收看|观看|观赏|聆听)[。！!.]*$/,
  /优优独播剧场|YoYo Television Series/i,
  /^(\s*(嗯|啊|哦|呃)[。！，,.!]*)+$/,
];
export function dropHallucination(s: string): string {
  return HALLUCINATIONS.some((r) => r.test(s)) && s.length < 60 ? '' : s;
}

/** 自建识别服务（deploy/asr）：请求体为原始音频，返回 { text }；不支持上下文提示（context 忽略） */
export function localAsr(cfg: { baseUrl: string; apiKey?: string }): AsrProvider {
  const url = `${cfg.baseUrl.replace(/\/$/, '')}/transcribe`;
  return {
    name: 'local',
    async transcribe(audio, mime, opts) {
      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          body: audio,
          headers: { 'content-type': mime.split(';')[0]!.trim() || 'audio/webm', ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) },
          signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(opts.signal ? [opts.signal] : [])]),
        });
      } catch (e) {
        throw new AsrError(e instanceof Error && e.name === 'TimeoutError' ? '语音识别超时' : '无法连接语音识别服务');
      }
      if (!res.ok) throw new AsrError(`语音识别服务返回错误（${res.status}）`);
      const j = (await res.json().catch(() => ({}))) as { text?: string };
      return tidyTranscript(j.text ?? '');
    },
  };
}

export function mockAsr(): AsrProvider {
  const text = (seconds: number) => `（模拟转写：尚未配置语音识别）这是一段约 ${Math.max(1, Math.round(seconds))} 秒的语音。`;
  return {
    name: 'mock',
    async transcribe(_audio, _mime, opts) {
      return text(opts.seconds);
    },
    // 前后两半各一句
    async transcribeTimed(_audio, _mime, opts) {
      const half = opts.seconds / 2;
      const parts = [
        { start: 0, end: half, text: `前半段（约 ${Math.round(half)} 秒）。` },
        { start: half, end: opts.seconds, text: `后半段（约 ${Math.round(opts.seconds - half)} 秒）。` },
      ];
      return { text: parts.map((p) => p.text).join(''), parts };
    },
  };
}

/**
 * 模拟的流式识别（测试与冒烟）：每收到 3 秒音频出一句，结束时剩下的超过 0.5 秒也出一句；
 * 句子内容带序号和时长，便于检查。
 */
export function mockStreamAsr(name = 'mock-stream'): AsrProvider {
  const base = mockAsr();
  return {
    ...base,
    name,
    openStream(o) {
      const per = o.sampleRate * 2 * 3;
      let total = 0;
      let emitted = 0;
      let n = 0;
      let closed = false;
      const emit = (end: number) => {
        const start = emitted / (o.sampleRate * 2);
        const sec = end / (o.sampleRate * 2);
        n++;
        o.onSentence({ start, end: sec, text: `模拟实时第${n}句（约 ${Math.round(sec - start)} 秒）` });
        emitted = end;
      };
      return {
        push(pcm) {
          if (closed) return;
          total += pcm.length;
          while (total - emitted >= per) emit(emitted + per);
        },
        async finish() {
          if (closed) return;
          closed = true;
          if (total - emitted >= o.sampleRate) emit(total);
        },
        abort() {
          closed = true;
        },
      };
    },
  };
}

/** 去掉中文字符之间多余的空格（部分模型逐字输出时会夹空格） */
/**
 * 繁体 → 简体（OpenCC，只换字形、不换词：台湾 / 香港用字都转成大陆规范字，“軟體”成“软体”而不改成“软件”，忠于原话）：Whisper、Gemini 有时不管提示，输出繁体中文；
 * 产品面向简体中文用户，识别结果统一转成简体（英文不受影响）。
 */
const toSimplified = OpenCC.Converter({ from: 'hk', to: 'cn' });
const toSimplifiedTw = OpenCC.Converter({ from: 'tw', to: 'cn' });
export const simplify = (s: string) => (/[\u4e00-\u9fff]/.test(s) ? toSimplified(toSimplifiedTw(s)) : s);

export function tidyTranscript(s: string): string {
  return simplify(s)
    .replace(/\s+/g, ' ')
    .replace(/(?<=[　-〿一-鿿＀-￯]) (?=[　-〿一-鿿＀-￯])/g, '')
    .replace(/ (?=[，。！？、；：,.!?])/g, '')
    .trim();
}

/**
 * Gemini 原生接口转写（generateContent + 内联音频）：Gemini 没有 OpenAI 的 /audio/transcriptions，
 * 但可以直接理解音频。浏览器录音格式（webm / mp4）都能识别。高峰期偶尔返回繁忙，自动重试一次。
 */
export function geminiAsr(cfg: { apiKey: string; model: string; baseUrl?: string; language?: string }): AsrProvider {
  const base = (cfg.baseUrl ?? 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
  return {
    name: 'gemini',
    async transcribe(audio, mime, opts) {
      // 中英文混用的群：按说话人实际使用的语言转写（中文统一为简体）；指定了非中文语言时只转写为该语言
      const want = opts.language ?? cfg.language ?? 'zh';
      const target = want.startsWith('zh') || want === 'auto' ? '说话人实际使用的语言（中文用简体中文，英文保持英文）' : want;
      const body = JSON.stringify({
        contents: [
          {
            parts: [
              { inline_data: { mime_type: mime.split(';')[0]!.trim(), data: Buffer.from(audio).toString('base64') } },
              {
                text:
                  `把这段语音逐字转写成${target}，加上标点；中文必须用简体字，不要用繁体字；只输出转写的文字，不要翻译，不要加任何说明，中文字与字之间不要加空格。听不清或没有说话时输出空字符串。` +
                  (opts.context ? `\n\n背景（只用来理解上下文、专有名词和人名，不要输出这些内容，也不要接着续写）：\n${opts.context}` : ''),
              },
            ],
          },
        ],
        generationConfig: { temperature: 0, thinkingConfig: { thinkingBudget: 0 } },
      });
      for (let attempt = 0; ; attempt++) {
        let res: Response;
        try {
          res = await fetch(`${base}/models/${cfg.model}:generateContent`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-goog-api-key': cfg.apiKey },
            body,
            signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(opts.signal ? [opts.signal] : [])]),
          });
        } catch (e) {
          throw new AsrError(e instanceof Error && e.name === 'TimeoutError' ? '语音识别超时' : '无法连接语音识别服务');
        }
        if ((res.status === 429 || res.status === 503) && attempt === 0) {
          await new Promise((r) => setTimeout(r, 800));
          continue;
        }
        if (!res.ok) throw new AsrError(res.status === 429 || res.status === 503 ? '语音识别服务繁忙，请稍后再试' : `语音识别服务返回错误（${res.status}）`);
        const j = (await res.json().catch(() => ({}))) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
        return tidyTranscript((j.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join(''));
      }
    },
  };
}
