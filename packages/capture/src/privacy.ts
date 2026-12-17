/**
 * 域名黑名单（设计文档 M01“单域名黑名单”）。
 * 规则：黑名单里的 bank.com 同时匹配 bank.com 与它的全部子域名（www.bank.com、a.b.bank.com）。
 */

/** 把用户输入（域名或网址）规范化为域名；无效时返回 null */
export function normalizeDomain(input: string): string | null {
  let s = input.trim().toLowerCase();
  if (!s) return null;
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//.test(s)) s = new URL(s).hostname;
  } catch {
    return null;
  }
  s = s.replace(/^\*\./, '').split(/[/?#:]/)[0]!.replace(/\.$/, '').replace(/^www\./, '');
  if (s === 'localhost') return s;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return s; // IPv4
  return /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/.test(s) ? s : null;
}

/** 网址的主机名是否命中黑名单；返回命中的黑名单项 */
export function matchBlockedDomain(url: string | null | undefined, blocked: readonly string[]): string | null {
  if (!url || !blocked.length) return null;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return null;
  }
  return blocked.find((d) => host === d || host.endsWith(`.${d}`)) ?? null;
}

/** 网址的可读域名（去掉 www.），用于界面显示与一键加入黑名单 */
export function siteDomain(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return normalizeDomain(u.hostname);
  } catch {
    return null;
  }
}
