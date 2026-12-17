import type { Lang, PlanInfo } from '@meshwiki/schema';
import { t, tx } from '../i18n';
/** 云端网页的接口调用：同源 Cookie 登录；写请求带 x-mw-csrf 头（防跨站请求伪造） */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', ...(method === 'GET' ? {} : { 'x-mw-csrf': '1' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(t('网络错误，请稍后重试'), 0);
  }
  const data = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new ApiError(data.error ? tx(data.error) : t`服务器错误（${r.status}）`, r.status);
  return data as T;
}

export interface Me {
  /** ui_lang：账号保存的界面语言（null 为未设置）；ai_lang：AI 回复与纪要语言（群里按群主的设置） */
  account: { id: string; email: string; display_name: string; avatar?: string | null; ui_lang: string | null; ai_lang: Lang; ui_theme: string | null; ui_mode: string | null; mesh_id?: number | null; is_admin?: boolean; op_contactable?: boolean };
  /** 个人套餐 */
  plan: PlanInfo;
  /** 我管理的组织（企业套餐） */
  orgs: Array<{ id: string; name: string; role: 'owner' | 'admin'; plan: PlanInfo }>;
  workspaces: Array<{ id: string; name: string; role: Role; member_count: number; contribution_count: number; org_id: string | null; org_name: string | null }>;
}
export type Role = 'owner' | 'editor' | 'viewer';
export const ROLE_NAME: Record<Role, string> = {
  get owner() {
    return t('所有者');
  },
  get editor() {
    return t('编辑者');
  },
  get viewer() {
    return t('只读');
  },
};
