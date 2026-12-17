import { OpError } from './actions';
import { basicAuth, fetchFollow, safeFetch, type NetDeps } from './net';

/**
 * CalDAV（日历）与 WebDAV（网盘）：
 * - CalDAV：从服务器地址找到本人的日历（current-user-principal → calendar-home-set → 日历列表），把日程以 .ics 写进去，撤销时删除；
 * - WebDAV：在指定文件夹下逐级建目录，把纪要存成 .md 文件，撤销时删除。
 * XML 只做够用的解析（容忍各种命名空间前缀）。
 */
export interface DavAuth {
  user: string;
  pass: string;
}

const PRINCIPAL = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>';
const HOME = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>';
const LIST =
  '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:resourcetype/><d:displayname/><c:supported-calendar-component-set/></d:prop></d:propfind>';

/** multistatus 里的各个 response */
export function responses(xml: string): string[] {
  return [...xml.matchAll(/<(?:[\w-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?response>/gi)].map((m) => m[1]!);
}
const hrefIn = (xml: string, prop: string) => new RegExp(`<(?:[\\w-]+:)?${prop}\\b[^>]*>\\s*<(?:[\\w-]+:)?href[^>]*>\\s*([^<]+?)\\s*</`, 'i').exec(xml)?.[1];
const tagText = (xml: string, tag: string) => new RegExp(`<(?:[\\w-]+:)?${tag}\\b[^>]*>([^<]*)</`, 'i').exec(xml)?.[1]?.trim();
const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

async function propfind(url: string, body: string, depth: 0 | 1, auth: DavAuth, net: NetDeps) {
  const r = await fetchFollow(url, { method: 'PROPFIND', headers: { authorization: basicAuth(auth.user, auth.pass), depth: String(depth), 'content-type': 'application/xml; charset=utf-8' }, body }, net);
  if (r.status === 401 || r.status === 403) throw new OpError('登录失败：用户名或应用密码不对');
  return { status: r.status, text: r.status === 207 ? await r.text() : '' };
}

export interface CalendarInfo {
  url: string;
  name: string;
}

/** 从服务器地址找到本人的日历（只列能放日程的） */
export async function findCalendars(server: string, auth: DavAuth, net: NetDeps = {}): Promise<CalendarInfo[]> {
  const base = new URL(server);
  let principal: string | null = null;
  for (const start of [base.toString(), new URL('/.well-known/caldav', base).toString()]) {
    const r = await propfind(start, PRINCIPAL, 0, auth, net);
    const href = r.status === 207 ? hrefIn(r.text, 'current-user-principal') : undefined;
    if (href) {
      principal = new URL(decode(href), start).toString();
      break;
    }
  }
  if (!principal) throw new OpError('这个地址不是 CalDAV 日历服务器，请检查地址');
  const h = await propfind(principal, HOME, 0, auth, net);
  const homeHref = h.status === 207 ? hrefIn(h.text, 'calendar-home-set') : undefined;
  if (!homeHref) throw new OpError('找不到日历，请检查地址');
  const home = new URL(decode(homeHref), principal).toString();
  const l = await propfind(home, LIST, 1, auth, net);
  const out: CalendarInfo[] = [];
  for (const r of responses(l.text)) {
    const type = /<(?:[\w-]+:)?resourcetype\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?resourcetype>/i.exec(r)?.[1] ?? '';
    if (!/<(?:[\w-]+:)?calendar\b/i.test(type)) continue;
    const comps = /<(?:[\w-]+:)?supported-calendar-component-set\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?supported-calendar-component-set>/i.exec(r)?.[1];
    // 属性值可能是单引号（iCloud）或双引号
    if (comps && !/name\s*=\s*["']VEVENT["']/i.test(comps)) continue;
    const href = tagText(r, 'href');
    if (!href) continue;
    const url = new URL(decode(href), home).toString();
    out.push({ url, name: decode(tagText(r, 'displayname') || decodeURIComponent(url.replace(/\/$/, '').split('/').pop() ?? '')) });
  }
  if (!out.length) {
    // 诊断：服务器返回了什么（只有路径、类型、名称，不含密码），方便适配各家的格式
    const brief = (x: string) => x.replace(/\s+/g, ' ').slice(0, 400);
    console.warn(`[caldav] 没有找到可放日程的日历。日历主目录 ${home}，状态 ${l.status}，共 ${responses(l.text).length} 项：`);
    for (const r of responses(l.text).slice(0, 12)) console.warn(`[caldav]   ${brief(r)}`);
    if (!responses(l.text).length) console.warn(`[caldav]   原文开头：${brief(l.text) || '（空）'}`);
    throw new OpError('这个账号下没有可以放日程的日历');
  }
  return out;
}

/** 检查日历地址能访问（保存连接时） */
export async function checkCalendar(url: string, auth: DavAuth, net: NetDeps = {}) {
  const r = await propfind(url, LIST, 0, auth, net);
  if (r.status !== 207) throw new OpError(`日历地址不可用（${r.status}）`);
}

const slash = (u: string) => (u.endsWith('/') ? u : `${u}/`);

/** 写入日程（.ics 对象），返回它的地址 */
export async function putEvent(calendarUrl: string, uid: string, ics: string, auth: DavAuth, net: NetDeps = {}): Promise<string> {
  const url = `${slash(calendarUrl)}${encodeURIComponent(uid)}.ics`;
  const r = await safeFetch(url, { method: 'PUT', headers: { authorization: basicAuth(auth.user, auth.pass), 'content-type': 'text/calendar; charset=utf-8' }, body: ics }, net);
  if (r.status === 401 || r.status === 403) throw new OpError('登录失败：用户名或应用密码不对');
  if (r.status < 200 || r.status >= 300) throw new OpError(`写入日历失败（${r.status}）`);
  return url;
}

/** 删除资源（日程或文件）；已经不在了也算成功 */
export async function davDelete(url: string, auth: DavAuth, net: NetDeps = {}) {
  const r = await safeFetch(url, { method: 'DELETE', headers: { authorization: basicAuth(auth.user, auth.pass) } }, net);
  if (r.status === 401 || r.status === 403) throw new OpError('登录失败：用户名或应用密码不对');
  if (r.status !== 404 && (r.status < 200 || r.status >= 300)) throw new OpError(`删除失败（${r.status}）`);
}

/** 检查网盘文件夹能访问（保存连接时） */
export async function checkFolder(base: string, auth: DavAuth, net: NetDeps = {}) {
  const r = await propfind(slash(base), PRINCIPAL, 0, auth, net);
  if (r.status === 404) throw new OpError('找不到这个文件夹，请检查地址');
  if (r.status !== 207) throw new OpError(`网盘地址不可用（${r.status}）`);
}

/** 逐级建目录后写入文件，返回文件地址 */
export async function putFile(base: string, path: string[], name: string, content: string, mime: string, auth: DavAuth, net: NetDeps = {}): Promise<string> {
  let cur = slash(base);
  const headers = { authorization: basicAuth(auth.user, auth.pass) };
  for (const seg of path) {
    cur = `${cur}${encodeURIComponent(seg)}/`;
    const r = await safeFetch(cur, { method: 'MKCOL', headers }, net);
    // 201 新建；405 / 301 已存在
    if (r.status === 401 || r.status === 403) throw new OpError('登录失败：用户名或应用密码不对');
    if (!(r.status === 201 || r.status === 405 || r.status === 301 || r.status === 200)) throw new OpError(`建文件夹失败（${r.status}）`);
  }
  const url = `${cur}${encodeURIComponent(name)}`;
  const r = await safeFetch(url, { method: 'PUT', headers: { ...headers, 'content-type': `${mime}; charset=utf-8` }, body: content }, net);
  if (r.status === 401 || r.status === 403) throw new OpError('登录失败：用户名或应用密码不对');
  if (r.status < 200 || r.status >= 300) throw new OpError(`写入网盘失败（${r.status}）`);
  return url;
}
