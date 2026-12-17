import { Mp3Encoder } from '@breezystack/lamejs';

/**
 * 把发给识别服务的录音压成 MP3（16kHz 单声道 32kbps，每秒约 4KB，原始 PCM 是 32KB）：
 * 跨境线路带宽有限（实测到阿里云每秒十几 KB），压缩后实时推送跟得上、整段上传也快很多；语音识别的准确度基本不受影响。
 * 纯 JS 编码（lamejs），每秒录音只要几毫秒 CPU。
 */
export const MP3_KBPS = 32;

const toU8 = (b: ArrayLike<number> & { buffer?: ArrayBufferLike; byteOffset?: number; byteLength?: number }) =>
  b instanceof Uint8Array ? b : b.buffer ? new Uint8Array(b.buffer, b.byteOffset ?? 0, b.byteLength ?? b.length) : Uint8Array.from(b);

/** 16 位小端 PCM 字节 → Int16Array（字节位置不对齐时复制一份） */
export function pcmView(pcm: Uint8Array): Int16Array {
  const n = pcm.length >> 1;
  if (pcm.byteOffset % 2 === 0) return new Int16Array(pcm.buffer, pcm.byteOffset, n);
  const out = new Int16Array(n);
  new Uint8Array(out.buffer).set(pcm.subarray(0, n * 2));
  return out;
}

/** 边录边压（实时方式）：每次放进一块 PCM，拿到已经编好的 MP3 帧；结束时 flush 取出剩下的 */
export class Mp3Stream {
  private enc: Mp3Encoder;
  private odd: number | null = null;
  constructor(rate: number, kbps = MP3_KBPS) {
    this.enc = new Mp3Encoder(1, rate, kbps);
  }
  push(pcm: Uint8Array): Uint8Array {
    // 上一块剩下的半个采样拼到这一块前面
    let data = pcm;
    if (this.odd !== null) {
      data = new Uint8Array(pcm.length + 1);
      data[0] = this.odd;
      data.set(pcm, 1);
      this.odd = null;
    }
    if (data.length % 2) {
      this.odd = data[data.length - 1]!;
      data = data.subarray(0, data.length - 1);
    }
    if (!data.length) return new Uint8Array(0);
    return toU8(this.enc.encodeBuffer(pcmView(data)));
  }
  flush(): Uint8Array {
    return toU8(this.enc.flush());
  }
}

/** 一整段（分段方式）：Float32 采样 → MP3 */
export function samplesToMp3(samples: Float32Array, rate: number, kbps = MP3_KBPS): Uint8Array {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]!));
    pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  const enc = new Mp3Encoder(1, rate, kbps);
  const parts: Uint8Array[] = [];
  const BLOCK = 1152 * 20;
  for (let i = 0; i < pcm.length; i += BLOCK) parts.push(toU8(enc.encodeBuffer(pcm.subarray(i, i + BLOCK))));
  parts.push(toU8(enc.flush()));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) out.set(p, o), (o += p.length);
  return out;
}
