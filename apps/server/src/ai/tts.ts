import { AZURE_VOICES, CLOUD_VOICES, GOOGLE_VOICES, type CloudVoice } from '@meshwiki/schema';

/**
 * 云端语音合成（MeshChat 的“AI 声音”朗读）：
 * - gemini：Gemini 原生接口 generateContent（responseModalities: AUDIO），预置音色 + 语气说明，返回 WAV；
 * - google：Google Cloud Text-to-Speech（Chirp 3 HD，按字符计费，不支持语气），返回 MP3；
 * - azure：Azure 神经语音（SSML，部分音色支持语气），返回 MP3；
 * - mock：模拟实现（测试与 AI_MOCK），返回一小段静音 WAV。
 */
export interface TtsProvider {
  readonly name: string;
  readonly model: string;
  /** 可选的音色（第一个为缺省）；不填为 Gemini 的音色 */
  readonly voices?: CloudVoice[];
  /** style：给 Gemini 的英文语气说明；styleId：语气 ID（TTS_STYLES），其他服务商按它换成自己的语气 */
  synthesize(text: string, opts: { voice: string; style?: string; styleId?: string; signal?: AbortSignal }): Promise<{ audio: Uint8Array<ArrayBuffer>; mime: string }>;
}

export class TtsError extends Error {}

/** 给 16 位单声道 PCM 加上 WAV 文件头 */
export function pcmToWav(pcm: Uint8Array, sampleRate = 24_000): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(44 + pcm.length);
  const v = new DataView(out.buffer);
  const str = (o: number, s: string) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + pcm.length, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // 单声道
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}

/** 服务商返回的音频 → 浏览器可播放的音频：原始 PCM（audio/L16、audio/pcm）补 WAV 头，其他格式原样返回 */
export function toPlayable(data: Uint8Array<ArrayBuffer>, mime: string): { audio: Uint8Array<ArrayBuffer>; mime: string } {
  const m = mime.toLowerCase();
  if (/^audio\/(l16|pcm)/.test(m) || (!m && !(data[0] === 0x52 && data[1] === 0x49))) {
    const rate = Number(/rate=(\d+)/.exec(m)?.[1]) || 24_000;
    return { audio: pcmToWav(data, rate), mime: 'audio/wav' };
  }
  return { audio: data, mime: m.split(';')[0] || 'audio/wav' };
}

type Part = { text?: string; inlineData?: { mimeType?: string; data?: string }; inline_data?: { mime_type?: string; data?: string } };

/**
 * Gemini 语音合成。语气优先放在 speech_metadata.style（新模型的写法，不会被念出来）；
 * 接口不认这个字段（返回 400）时改为在文字前加一句英文说明（旧模型的写法），之后都用这种写法。
 */
export function geminiTts(cfg: { apiKey: string; model: string; baseUrl?: string }): TtsProvider {
  const base = (cfg.baseUrl ?? 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
  let legacyStyle = false;
  // asText：内容很短时（如“你好”）2.5 Flash 会以为要它回答而报错；按 Google 示例的写法“Say: …”明确要求朗读（实测可行）
  const bodyOf = (text: string, voice: string, style: string | undefined, legacy: boolean, asText = false) =>
    JSON.stringify({
      contents: [
        {
          parts: [
            legacy || !style
              ? { text: style ? `Read the following aloud ${style}:\n\n${text}` : asText ? `Say: ${text}` : text }
              : { text, speech_metadata: { style } },
          ],
        },
      ],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
    });
  return {
    name: 'gemini',
    model: cfg.model,
    voices: CLOUD_VOICES,
    async synthesize(text, opts) {
      let asText = false;
      for (let attempt = 0; ; attempt++) {
        const legacy = legacyStyle;
        let res: Response;
        try {
          res = await fetch(`${base}/models/${cfg.model}:generateContent`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-goog-api-key': cfg.apiKey },
            body: bodyOf(text, opts.voice, opts.style, legacy, asText),
            signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(opts.signal ? [opts.signal] : [])]),
          });
        } catch (e) {
          throw new TtsError(e instanceof Error && e.name === 'TimeoutError' ? '语音合成超时' : '无法连接语音合成服务');
        }
        if (res.status === 400 && attempt < 3) {
          const msg = ((await res.json().catch(() => ({}))) as { error?: { message?: string } }).error?.message ?? '';
          // 模型不支持单独传语气（如 2.5 Flash）：改为把语气写进文字说明，之后都这样发
          if (opts.style && !legacy) {
            legacyStyle = true;
            continue;
          }
          // 模型把内容当成了提问（内容很短时）：明确要求朗读
          if (!asText && /only be used for TTS|generate text/i.test(msg)) {
            asText = true;
            continue;
          }
          throw new TtsError('语音合成服务返回错误（400）');
        }
        if ((res.status === 429 || res.status === 503) && attempt < 2) {
          await new Promise((r) => setTimeout(r, 800));
          continue;
        }
        if (!res.ok) throw new TtsError(res.status === 429 || res.status === 503 ? '语音合成服务繁忙，请稍后再试' : `语音合成服务返回错误（${res.status}）`);
        const j = (await res.json().catch(() => ({}))) as { candidates?: { content?: { parts?: Part[] } }[] };
        const part = (j.candidates?.[0]?.content?.parts ?? []).find((p) => p.inlineData?.data || p.inline_data?.data);
        const data = part?.inlineData?.data ?? part?.inline_data?.data;
        if (!data) throw new TtsError('语音合成服务没有返回音频');
        return toPlayable(new Uint8Array(Buffer.from(data, 'base64')), part?.inlineData?.mimeType ?? part?.inline_data?.mime_type ?? '');
      }
    },
  };
}

/** 发请求；网络错误与超时换成中文提示 */
async function post(url: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]) });
  } catch (e) {
    throw new TtsError(e instanceof Error && e.name === 'TimeoutError' ? '语音合成超时' : '无法连接语音合成服务');
  }
}
/** 非 2xx 的统一提示（429 / 503 为繁忙） */
const httpError = (status: number) => new TtsError(status === 429 || status === 503 ? '语音合成服务繁忙，请稍后再试' : `语音合成服务返回错误（${status}）`);
/** 文字里有中文时按中文念，否则按英文 */
const hasCjk = (text: string) => /[\u3400-\u9fff\uf900-\ufaff]/.test(text);

/**
 * Google Cloud Text-to-Speech（v1 text:synthesize，API key）。model 为音色系列，缺省 Chirp3-HD：
 * 音色名为 <语言>-Chirp3-HD-<音色>，语言按文字内容选 cmn-CN 或 en-US。返回 MP3。
 */
export function googleTts(cfg: { apiKey: string; model?: string; baseUrl?: string }): TtsProvider {
  const base = (cfg.baseUrl ?? 'https://texttospeech.googleapis.com/v1').replace(/\/$/, '');
  const family = cfg.model || 'Chirp3-HD';
  return {
    name: 'google',
    model: family,
    voices: GOOGLE_VOICES,
    async synthesize(text, opts) {
      const languageCode = hasCjk(text) ? 'cmn-CN' : 'en-US';
      for (let attempt = 0; ; attempt++) {
        const res = await post(
          `${base}/text:synthesize`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-goog-api-key': cfg.apiKey },
            body: JSON.stringify({ input: { text }, voice: { languageCode, name: `${languageCode}-${family}-${opts.voice}` }, audioConfig: { audioEncoding: 'MP3' } }),
          },
          opts.signal,
        );
        if ((res.status === 429 || res.status === 503) && attempt < 2) {
          await new Promise((r) => setTimeout(r, 800));
          continue;
        }
        if (!res.ok) throw httpError(res.status);
        const j = (await res.json().catch(() => ({}))) as { audioContent?: string };
        if (!j.audioContent) throw new TtsError('语音合成服务没有返回音频');
        return { audio: new Uint8Array(Buffer.from(j.audioContent, 'base64')), mime: 'audio/mpeg' };
      }
    },
  };
}

const xmlEscape = (s: string) => s.replace(/[<>&'"]/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[ch]!);

/** Azure 的 SSML：中文音色 zh-CN-<音色>Neural，语气用 mstts:express-as（音色不支持的语气不加） */
export function azureSsml(text: string, voice: string, styleId?: string): string {
  const v = AZURE_VOICES.find((x) => x.id === voice);
  const style = styleId ? v?.azure[styleId] : undefined;
  const body = style ? `<mstts:express-as style="${style}">${xmlEscape(text)}</mstts:express-as>` : xmlEscape(text);
  return (
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="zh-CN">` +
    `<voice name="zh-CN-${voice}Neural">${body}</voice></speak>`
  );
}

/** Azure 神经语音（REST：https://<区域>.tts.speech.microsoft.com/cognitiveservices/v1，密钥 + 区域）。返回 MP3 */
export function azureTts(cfg: { apiKey: string; region: string; baseUrl?: string }): TtsProvider {
  const base = (cfg.baseUrl ?? `https://${cfg.region}.tts.speech.microsoft.com`).replace(/\/$/, '');
  return {
    name: 'azure',
    model: 'Azure Neural',
    voices: AZURE_VOICES,
    async synthesize(text, opts) {
      for (let attempt = 0; ; attempt++) {
        const res = await post(
          `${base}/cognitiveservices/v1`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/ssml+xml',
              'ocp-apim-subscription-key': cfg.apiKey,
              'x-microsoft-outputformat': 'audio-24khz-48kbitrate-mono-mp3',
              'user-agent': 'MeshWiki',
            },
            body: azureSsml(text, opts.voice, opts.styleId),
          },
          opts.signal,
        );
        if ((res.status === 429 || res.status === 503) && attempt < 2) {
          await new Promise((r) => setTimeout(r, 800));
          continue;
        }
        if (!res.ok) throw httpError(res.status);
        const audio = new Uint8Array(await res.arrayBuffer());
        if (!audio.length) throw new TtsError('语音合成服务没有返回音频');
        return { audio, mime: 'audio/mpeg' };
      }
    },
  };
}

export function mockTts(): TtsProvider {
  return {
    name: 'mock',
    model: 'mock',
    async synthesize(text) {
      // 每字 0.02 秒静音，最多 2 秒
      const samples = Math.min(48_000, Math.max(2_400, text.length * 480));
      return { audio: pcmToWav(new Uint8Array(samples * 2)), mime: 'audio/wav' };
    },
  };
}
