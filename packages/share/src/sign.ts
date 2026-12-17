/**
 * 设备身份与请求签名（设计文档 §3.3 第 8 条、§8.2“不要求登录”）。
 * - 扩展首次分享时生成 ECDSA P-256 密钥对；公钥（SPKI，base64url）即设备身份；
 * - 创建、更新、撤销分享与列出“我的分享”的请求都带签名，服务器据此确认是同一台设备；
 * - 扩展与服务器都使用 Web Crypto（浏览器与 Node 均内置），不依赖第三方库。
 */

const ALG = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const SIGN_ALG = { name: 'ECDSA', hash: 'SHA-256' } as const;
/** 签名时间与服务器时间允许的误差 */
export const SIGNATURE_MAX_SKEW_MS = 5 * 60_000;

export const HEADER_KEY = 'x-mw-key';
export const HEADER_TIME = 'x-mw-time';
export const HEADER_SIG = 'x-mw-sig';

export function toBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, '0')).join('');
}

export interface DeviceKey {
  /** 公钥 SPKI 的 base64url，作为设备身份 */
  publicKey: string;
  privateKey: CryptoKey;
}

export async function generateDeviceKey(): Promise<{ key: DeviceKey; privateJwk: JsonWebKey }> {
  const pair = await crypto.subtle.generateKey(ALG, true, ['sign', 'verify']);
  const spki = await crypto.subtle.exportKey('spki', pair.publicKey);
  const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { key: { publicKey: toBase64Url(spki), privateKey: pair.privateKey }, privateJwk };
}

export async function importDeviceKey(publicKey: string, privateJwk: JsonWebKey): Promise<DeviceKey> {
  const privateKey = await crypto.subtle.importKey('jwk', privateJwk, ALG, false, ['sign']);
  return { publicKey, privateKey };
}

/** 被签名的规范字符串：方法、路径（含查询串）、时间、请求体摘要 */
export async function canonicalRequest(method: string, path: string, time: string, body: string): Promise<string> {
  return `${method.toUpperCase()}\n${path}\n${time}\n${await sha256Hex(body)}`;
}

/** 生成签名请求头 */
export async function signRequest(key: DeviceKey, method: string, path: string, body = '', now = Date.now()): Promise<Record<string, string>> {
  const time = String(now);
  const data = new TextEncoder().encode(await canonicalRequest(method, path, time, body));
  const sig = await crypto.subtle.sign(SIGN_ALG, key.privateKey, data);
  return { [HEADER_KEY]: key.publicKey, [HEADER_TIME]: time, [HEADER_SIG]: toBase64Url(sig) };
}

/** 校验签名；通过时返回设备公钥，否则返回失败原因 */
export async function verifyRequest(
  headers: { key?: string | null; time?: string | null; sig?: string | null },
  method: string,
  path: string,
  body: string,
  now = Date.now(),
): Promise<{ ok: true; publicKey: string } | { ok: false; reason: string }> {
  const { key, time, sig } = headers;
  if (!key || !time || !sig) return { ok: false, reason: '缺少签名' };
  if (key.length > 200 || sig.length > 200) return { ok: false, reason: '签名格式无效' };
  const t = Number(time);
  if (!Number.isFinite(t) || Math.abs(now - t) > SIGNATURE_MAX_SKEW_MS) return { ok: false, reason: '签名已过期，请检查电脑时间' };
  try {
    const pub = await crypto.subtle.importKey('spki', fromBase64Url(key), ALG, false, ['verify']);
    const data = new TextEncoder().encode(await canonicalRequest(method, path, time, body));
    const ok = await crypto.subtle.verify(SIGN_ALG, pub, fromBase64Url(sig), data);
    return ok ? { ok: true, publicKey: key } : { ok: false, reason: '签名无效' };
  } catch {
    return { ok: false, reason: '签名无效' };
  }
}
