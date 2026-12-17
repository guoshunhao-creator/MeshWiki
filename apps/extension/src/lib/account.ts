import { useEffect, useState } from 'react';
import { t, tx } from './i18n';
import type { Appearance, Lang, PlanInfo, ShareSnapshot } from '@meshwiki/schema';
import { signRequest } from '@meshwiki/share';
import { getDeviceKey } from './device-key';
import { getSettings } from './settings';

/**
 * 云端账号（M6）：扩展内登录，令牌保存在扩展本地存储。
 * 登录 / 注册请求带设备签名：服务器把本设备绑定到账号，并把本设备此前发布的分享迁入账号。
 * 未登录时一切照常（离线可用，分享走设备身份）。
 */
const KEY = 'account.session';

export interface AccountSession {
  token: string;
  /** 登录时的服务器地址；地址变了需要重新登录 */
  server: string;
  account: { id: string; email: string; display_name: string; ui_lang?: string | null; ai_lang?: string; ui_theme?: string | null; ui_mode?: string | null };
}

export interface Workspace {
  id: string;
  name: string;
  role: 'owner' | 'editor' | 'viewer';
  member_count: number;
  contribution_count: number;
  org_id: string | null;
  org_name: string | null;
}

const serverBase = async () => (await getSettings()).shareServer.replace(/\/+$/, '');

export async function getSession(): Promise<AccountSession | null> {
  const s = (await browser.storage.local.get(KEY))[KEY] as AccountSession | undefined;
  if (!s) return null;
  return s.server === (await serverBase()) ? s : null;
}

/** 已登录时的认证头（分享等请求附带，使新分享归入账号） */
export async function authHeader(): Promise<Record<string, string>> {
  const s = await getSession();
  return s ? { authorization: `Bearer ${s.token}` } : {};
}

async function cloud<T>(method: string, path: string, body?: unknown, opts: { sign?: boolean } = {}): Promise<T> {
  const base = await serverBase();
  const text = body === undefined ? '' : JSON.stringify(body);
  const headers: Record<string, string> = { 'content-type': 'application/json', ...(await authHeader()) };
  if (opts.sign) Object.assign(headers, await signRequest(await getDeviceKey(), method, path, text));
  let r: Response;
  try {
    r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : text });
  } catch {
    throw new Error(t`无法连接服务器（${base}）`);
  }
  const data = (await r.json().catch(() => ({}))) as { error?: string };
  if (r.status === 401 && path !== '/v1/auth/login' && path !== '/v1/auth/register') {
    await browser.storage.local.remove(KEY); // 令牌失效
  }
  if (!r.ok) throw new Error(data.error ? tx(data.error) : t`服务器错误（${r.status}）`);
  return data as T;
}

/** 登录或注册；返回迁入账号的分享数 */
export async function signIn(mode: 'login' | 'register', email: string, password: string, displayName?: string): Promise<number> {
  const deviceName = /Mac/i.test(navigator.userAgent) ? t('Mac 上的 Chrome') : /Windows/i.test(navigator.userAgent) ? t('Windows 上的 Chrome') : t('Chrome 扩展');
  const r = await cloud<{ token: string; account: AccountSession['account']; migrated_shares: number }>(
    'POST',
    `/v1/auth/${mode}`,
    { email, password, client: 'device', device_name: deviceName, ...(displayName ? { display_name: displayName } : {}) },
    { sign: true },
  );
  await browser.storage.local.set({ [KEY]: { token: r.token, account: r.account, server: await serverBase() } satisfies AccountSession });
  return r.migrated_shares;
}

export async function signOut() {
  try {
    await cloud('POST', '/v1/auth/logout');
  } catch {
    /* 服务器不可用时也在本地退出 */
  }
  await browser.storage.local.remove(KEY);
}

export const getMe = () =>
  cloud<{ account: AccountSession['account']; plan: PlanInfo; orgs: Array<{ id: string; name: string; plan: PlanInfo }>; workspaces: Workspace[] }>('GET', '/v1/me');
/** 把界面语言保存到账号（云端网页、MeshChat 也会采用） */
export const saveUiLang = (lang: Lang) => cloud('PUT', '/v1/me', { ui_lang: lang });
/** 把页面风格与明暗保存到账号 */
export const saveAppearanceToAccount = (patch: Partial<Appearance>) =>
  cloud('PUT', '/v1/me', { ...(patch.theme ? { ui_theme: patch.theme } : {}), ...(patch.mode ? { ui_mode: patch.mode } : {}) });
/** AI 回复与纪要语言（你建的 MeshChat 群） */
export const saveAiLang = (lang: Lang) => cloud('PUT', '/v1/me', { ai_lang: lang });
export const createWorkspace = (name: string) => cloud<{ id: string }>('POST', '/v1/workspaces', { name });
export const createInvite = (ws: string, role: 'editor' | 'viewer') => cloud<{ url: string; expires_at: number }>('POST', `/v1/workspaces/${ws}/invites`, { role });

/** 共享到工作区（同一内容再次共享即为更新） */
export const putContribution = (ws: string, localKey: string, snapshot: ShareSnapshot) =>
  cloud<{ id: string; version: number }>('PUT', `/v1/w/${ws}/contributions/${encodeURIComponent(localKey)}`, { snapshot });
export const deleteContribution = (ws: string, localKey: string) => cloud('DELETE', `/v1/w/${ws}/contributions/${encodeURIComponent(localKey)}`);
/** 本地内容已共享到哪些工作区 */
export const contributionsOf = (localKey: string) =>
  cloud<{ contributions: Array<{ workspace_id: string; workspace_name: string; title?: string; version: number; updated_at: number }> }>('GET', `/v1/contributions?local_key=${encodeURIComponent(localKey)}`);

/** 订阅登录状态 */
export function useSession(): AccountSession | null | undefined {
  const [s, setS] = useState<AccountSession | null | undefined>(undefined);
  useEffect(() => {
    void getSession().then(setS);
    const on = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && (KEY in changes || 'settings.capture' in changes)) void getSession().then(setS);
    };
    browser.storage.onChanged.addListener(on);
    return () => browser.storage.onChanged.removeListener(on);
  }, []);
  return s;
}

/**
 * 打开云端网页的某一页（#/w/… 等）、“我的账号”（/account#plan 等）或 MeshChat（/chat…）。已登录时先换一次性跳转码，网页直接是登录状态，不必再登录。
 */
export async function openCloud(next = '#/account') {
  const base = await serverBase();
  let url = next.startsWith('/') ? `${base}${next}` : `${base}/app${next}`;
  if (await getSession()) {
    try {
      url = (await cloud<{ url: string }>('POST', '/v1/auth/handoff', { next })).url;
    } catch {
      /* 换码失败时直接打开，网页会提示登录 */
    }
  }
  await browser.tabs.create({ url });
}
