import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * 声音特征提取（会议听写区分发言人用）：把一小段人声变成一个向量（已归一化），同一个人的向量方向相近。
 * - sherpa：sherpa-onnx 的 Node 版（npm 包 sherpa-onnx-node）+ 3D-Speaker CAM++ 中文模型，在服务器进程内计算；
 * - mock：测试用，按音量大小给出不同方向的向量（音量相近的算同一个人）。
 * 向量只在听写进行中临时使用，不长期保存。
 */
export interface SpeakerEmbedder {
  readonly name: string;
  /** samples 为 -1–1 的单声道采样 */
  embed(samples: Float32Array, sampleRate: number): Float32Array;
}

export const SPEAKER_MODEL_FILE = '3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx';
export const SPEAKER_MODEL_URL = `https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/${SPEAKER_MODEL_FILE}`;
export const defaultSpeakerModel = () => join(process.env.MESHWIKI_MODELS ?? join(homedir(), '.cache', 'meshwiki', 'models'), 'speaker', SPEAKER_MODEL_FILE);

/** 归一化为单位向量 */
export function normalize(v: ArrayLike<number>): Float32Array {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i]! * v[i]!;
  n = Math.sqrt(n) || 1;
  return Float32Array.from(v, (x) => x / n);
}

/** 余弦相似度（两个都已归一化时就是点积） */
export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) s += a[i]! * b[i]!;
  return s;
}

interface SherpaModule {
  SpeakerEmbeddingExtractor: new (cfg: { model: string; numThreads?: number; debug?: boolean | number; provider?: string }) => {
    createStream(): { acceptWaveform(w: { sampleRate: number; samples: Float32Array }): void; inputFinished?(): void };
    compute(stream: unknown, enableExternalBuffer?: boolean): Float32Array;
  };
}

/**
 * sherpa-onnx 的声音特征提取。依赖或模型缺失时返回 null 和原因（会议听写照常，只是不区分发言人）。
 * 计算是同步的（CAM++ 很快，一句话几十毫秒）；并发多时再改到 worker 线程。
 */
export async function sherpaEmbedder(model = defaultSpeakerModel(), threads = 1): Promise<{ embedder: SpeakerEmbedder | null; note: string }> {
  if (!existsSync(model)) return { embedder: null, note: `没有声纹模型（${model}；用 pnpm --filter @meshwiki/server fetch-speaker-model 下载）` };
  let mod: SherpaModule;
  try {
    const name = 'sherpa-onnx-node';
    const m = (await import(name)) as SherpaModule & { default?: SherpaModule };
    mod = m.SpeakerEmbeddingExtractor ? m : m.default!;
  } catch (e) {
    const err = e as { code?: string; message?: string };
    // 没装，和装了但原生库加载失败（系统库版本不对等）分开提示
    if (err.code === 'ERR_MODULE_NOT_FOUND' && /sherpa-onnx-node/.test(err.message ?? '') && !/sherpa-onnx-(linux|darwin|win)/.test(err.message ?? ''))
      return { embedder: null, note: '没有安装 sherpa-onnx-node' };
    return { embedder: null, note: `sherpa-onnx-node 加载失败：${(err.message ?? String(e)).split('\n')[0]!.slice(0, 200)}` };
  }
  try {
    const ex = new mod.SpeakerEmbeddingExtractor({ model, numThreads: threads, debug: 0 });
    return {
      embedder: {
        name: 'sherpa',
        embed(samples, sampleRate) {
          const stream = ex.createStream();
          stream.acceptWaveform({ sampleRate, samples });
          stream.inputFinished?.();
          return normalize(ex.compute(stream));
        },
      },
      note: 'CAM++',
    };
  } catch (e) {
    return { embedder: null, note: `声纹模型加载失败：${e instanceof Error ? e.message : String(e)}` };
  }
}

/** 测试用：按音量（均方根）分档，同一档方向相同 */
export function mockEmbedder(): SpeakerEmbedder {
  return {
    name: 'mock',
    embed(samples) {
      let s = 0;
      for (const x of samples) s += x * x;
      const rms = Math.sqrt(s / Math.max(1, samples.length));
      const theta = Math.round(rms * 20) * 0.6;
      return normalize([Math.cos(theta), Math.sin(theta), 0.05]);
    },
  };
}

/** 解析 16 位 PCM 的 WAV（前端上传的就是 16kHz 单声道）；多声道取第一个声道；其他格式返回 null */
export function parseWav(buf: Uint8Array): { sampleRate: number; samples: Float32Array } | null {
  if (buf.length < 44) return null;
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tag = (o: number) => String.fromCharCode(buf[o]!, buf[o + 1]!, buf[o + 2]!, buf[o + 3]!);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  let o = 12;
  let rate = 0;
  let channels = 0;
  let bits = 0;
  let format = 0;
  while (o + 8 <= buf.length) {
    const id = tag(o);
    const size = v.getUint32(o + 4, true);
    const body = o + 8;
    if (id === 'fmt ') {
      format = v.getUint16(body, true);
      channels = v.getUint16(body + 2, true);
      rate = v.getUint32(body + 4, true);
      bits = v.getUint16(body + 14, true);
    } else if (id === 'data') {
      if (format !== 1 || bits !== 16 || !channels || !rate) return null;
      const end = Math.min(buf.length, body + size);
      const n = Math.floor((end - body) / (2 * channels));
      const samples = new Float32Array(n);
      for (let i = 0; i < n; i++) samples[i] = v.getInt16(body + i * 2 * channels, true) / 32768;
      return { sampleRate: rate, samples };
    }
    o = body + size + (size % 2);
  }
  return null;
}
