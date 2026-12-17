/**
 * IMA ADPCM（4 位）：会议听写从手机上传音频时用的压缩（16kHz 16 位 PCM 每秒 32KB → 每秒 8KB）。
 * 编码、解码都很简单（不用第三方库），语音识别和区分发言人都够用；网络慢时（如国内手机连海外服务器）上传快 4 倍。
 * 每块独立编码：开头 4 字节（起始采样 int16 小端 + 步长序号 + 最后半字节是否空着），之后每字节两个采样（低 4 位在前）；
 * 采样数 = 1 + (字节数 − 4) × 2 − 空着的半字节。
 */
export const ADPCM_MIME = 'audio/x-ima-adpcm';

const INDEX = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];
const STEP = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598,
  658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289,
  16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

function step(code: number, pred: number, index: number): [number, number] {
  const st = STEP[index]!;
  let diff = st >> 3;
  if (code & 4) diff += st;
  if (code & 2) diff += st >> 1;
  if (code & 1) diff += st >> 2;
  pred = clamp(code & 8 ? pred - diff : pred + diff, -32768, 32767);
  return [pred, clamp(index + INDEX[code]!, 0, 88)];
}

/** PCM（Int16）→ ADPCM 一块 */
export function adpcmEncode(pcm: Int16Array): Uint8Array {
  const out = new Uint8Array(4 + Math.ceil(Math.max(0, pcm.length - 1) / 2));
  // 空块：解码时按 1 − 1 = 0 个采样
  if (!pcm.length) return (out[3] = 1), out;
  let pred = pcm[0]!;
  let index = 0;
  // 先粗估起始步长：按开头一小段的平均变化
  let d = 0;
  for (let i = 1; i < Math.min(pcm.length, 64); i++) d += Math.abs(pcm[i]! - pcm[i - 1]!);
  const avg = d / Math.max(1, Math.min(pcm.length, 64) - 1);
  while (index < 88 && STEP[index]! < avg) index++;
  out[0] = pred & 0xff;
  out[1] = (pred >> 8) & 0xff;
  out[2] = index;
  out[3] = (pcm.length - 1) & 1;
  for (let i = 1; i < pcm.length; i++) {
    const st = STEP[index]!;
    let diff = pcm[i]! - pred;
    let code = 0;
    if (diff < 0) (code = 8), (diff = -diff);
    if (diff >= st) (code |= 4), (diff -= st);
    if (diff >= st >> 1) (code |= 2), (diff -= st >> 1);
    if (diff >= st >> 2) code |= 1;
    [pred, index] = step(code, pred, index);
    const k = i - 1;
    const b = 4 + (k >> 1);
    out[b] = k & 1 ? out[b]! | (code << 4) : code;
  }
  return out;
}

/** ADPCM 一块 → PCM（Int16） */
export function adpcmDecode(data: Uint8Array): Int16Array {
  if (data.length < 4) return new Int16Array(0);
  const n = Math.max(0, 1 + (data.length - 4) * 2 - (data[3]! & 1));
  const out = new Int16Array(n);
  let pred = (data[0]! | (data[1]! << 8)) << 16 >> 16;
  let index = clamp(data[2]!, 0, 88);
  out[0] = pred;
  for (let i = 1; i < n; i++) {
    const k = i - 1;
    const byte = data[4 + (k >> 1)]!;
    [pred, index] = step(k & 1 ? byte >> 4 : byte & 15, pred, index);
    out[i] = pred;
  }
  return out;
}
