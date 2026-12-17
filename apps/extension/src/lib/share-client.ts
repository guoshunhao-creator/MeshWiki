import type { ShareSnapshot } from '@meshwiki/schema';
import { t, tx } from './i18n';
import { signRequest } from '@meshwiki/share';
import { authHeader } from './account';
import { getDeviceKey } from './device-key';
import { getSettings } from './settings';

export interface MyShare {
  id: string;
  url: string;
  title: string;
  item_count: number;
  has_password: boolean;
  status: 'active' | 'revoked' | 'expired';
  expires_at: number | null;
  view_count: number;
  /** 接收者转化：继续追问、保存到知识库、点击安装引导 */
  followup_count: number;
  save_count: number;
  install_click_count: number;
  version: number;
  created_at: number;
  updated_at: number;
}

export interface PublishOptions {
  /** null 表示永久 */
  expiresInDays: number | null;
  /** null 表示不设密码 */
  password: string | null;
}

/** 调用分享服务器；需要身份的请求都带设备签名 */
async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const base = (await getSettings()).shareServer.replace(/\/+$/, '');
  const text = body === undefined ? '' : JSON.stringify(body);
  // 已登录时附带账号令牌：新分享归入账号，“我的分享”包含同一账号其他设备的分享
  const headers = { 'content-type': 'application/json', ...(await authHeader()), ...(await signRequest(await getDeviceKey(), method, path, text)) };
  let r: Response;
  try {
    r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : text });
  } catch {
    throw new Error(t`无法连接分享服务器（${base}）。请确认服务器已启动，或在侧边栏底部“开发者选项”中检查服务器地址。`);
  }
  const data = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new Error(data.error ? tx(data.error) : t`服务器错误（${r.status}）`);
  return data as T;
}

export const createShare = (snapshot: ShareSnapshot, o: PublishOptions) =>
  request<{ id: string; url: string; expires_at: number | null }>('POST', '/v1/shares', { snapshot, expires_in_days: o.expiresInDays, password: o.password });

export const updateShare = (id: string, patch: { snapshot?: ShareSnapshot; expires_in_days?: number | null; password?: string | null }) =>
  request<{ id: string; url: string; version: number }>('PUT', `/v1/shares/${encodeURIComponent(id)}`, patch);

/** 只改标题：链接与内容不变 */
export const renameShare = (id: string, title: string) => request<{ id: string }>('PUT', `/v1/shares/${encodeURIComponent(id)}`, { title });

export const revokeShare = (id: string) => request<{ id: string }>('DELETE', `/v1/shares/${encodeURIComponent(id)}`);

export const listMyShares = () => request<{ shares: MyShare[] }>('GET', '/v1/shares');
