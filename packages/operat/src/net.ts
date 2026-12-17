import { OpError } from './actions';

/**
 * 访问用户填写的外部地址（CalDAV、WebDAV、Webhook）：
 * - 只允许 https（调试台 / 测试可放开）；
 * - 拒绝本机、内网、链路本地等地址（防止借服务器探测内网，SSRF）；
 * - 超时 15 秒，不跟随跳到其他主机的重定向以外的处理交给 fetch。
 */
export interface NetDeps {
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** 域名 → IP（测试时替换） */
  lookup?: (host: string) => Promise<string[]>;
  /** 允许 http 与内网地址（只用于测试和本机调试台） */
  allowPrivate?: boolean;
  timeoutMs?: number;
}

const V4_PRIVATE = [/^0\./, /^10\./, /^127\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, /^198\.1[89]\./, /^22[4-9]\./, /^2[3-5]\d\./];
export function isPrivateIp(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^::ffff:/, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v)) return V4_PRIVATE.some((re) => re.test(v));
  return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('ff');
}

async function defaultLookup(host: string): Promise<string[]> {
  const dns = await import('node:dns/promises');
  return (await dns.lookup(host, { all: true })).map((a) => a.address);
}

/** 检查地址能否访问；返回规范化的 URL */
export async function checkUrl(raw: string, deps: NetDeps = {}): Promise<URL> {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new OpError('地址格式不对');
  }
  if (u.username || u.password) throw new OpError('地址里不要带用户名和密码');
  if (u.protocol !== 'https:' && !(deps.allowPrivate && u.protocol === 'http:')) throw new OpError('地址必须以 https:// 开头');
  if (!deps.allowPrivate) {
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) throw new OpError('不能使用内网地址');
    const ips = /^[\d.]+$|:/.test(host) ? [host] : await (deps.lookup ?? defaultLookup)(host).catch(() => {
      throw new OpError('找不到这个地址的服务器');
    });
    if (!ips.length || ips.some(isPrivateIp)) throw new OpError('不能使用内网地址');
  }
  return u;
}

/** 带超时与安全检查的请求 */
export async function safeFetch(url: string, init: RequestInit, deps: NetDeps = {}): Promise<Response> {
  const u = await checkUrl(url, deps);
  const f = deps.fetch ?? ((x: string, i: RequestInit) => fetch(x, i));
  try {
    return await f(u.toString(), { ...init, redirect: 'manual', signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000) });
  } catch (e) {
    if (e instanceof OpError) throw e;
    throw new OpError(`连不上 ${u.host}：${e instanceof Error ? e.message : String(e)}`.slice(0, 200));
  }
}

/** 跟随同一协议的重定向（最多 3 次，每次都重新检查地址） */
export async function fetchFollow(url: string, init: RequestInit, deps: NetDeps = {}): Promise<Response> {
  let cur = url;
  for (let i = 0; i < 4; i++) {
    const r = await safeFetch(cur, init, deps);
    const loc = r.headers.get('location');
    if (r.status >= 300 && r.status < 400 && loc) {
      cur = new URL(loc, cur).toString();
      continue;
    }
    return r;
  }
  throw new OpError('重定向次数太多');
}

export const basicAuth = (user: string, pass: string) => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
