/**
 * 本机的分享记录：每个会话发布过哪些分享，以及发布时的选择（勾选的单元、标题、说明）。
 * 只存在扩展本地（服务器不知道分享来自哪个会话），用于再次分享时选择“更新旧分享”并恢复当时的选择。
 */
const KEY = 'share.history';

export interface ShareRecord {
  id: string;
  url: string;
  title: string;
  note: string;
  show_url: boolean;
  /** 发布时勾选的单元 ID */
  unit_ids: string[];
  has_password: boolean;
  created_at: number;
  updated_at: number;
}

type History = Record<string, ShareRecord[]>;

async function load(): Promise<History> {
  const r = await browser.storage.local.get(KEY);
  return (r[KEY] as History | undefined) ?? {};
}

/** 某个会话的分享记录，最新的在前 */
export async function getSourceShares(sourceId: string): Promise<ShareRecord[]> {
  return [...((await load())[sourceId] ?? [])].sort((a, b) => b.updated_at - a.updated_at);
}

/** 新增或更新一条记录（按分享 ID） */
export async function saveShareRecord(sourceId: string, rec: ShareRecord): Promise<void> {
  const h = await load();
  const list = (h[sourceId] ?? []).filter((x) => x.id !== rec.id);
  h[sourceId] = [rec, ...list];
  await browser.storage.local.set({ [KEY]: h });
}

/** 在“我的分享”中改了标题：同步到本机记录，之后“更新分享”时不会用回旧标题 */
export async function renameShareRecord(id: string, title: string): Promise<void> {
  const h = await load();
  for (const k of Object.keys(h)) h[k] = h[k]!.map((x) => (x.id === id ? { ...x, title } : x));
  await browser.storage.local.set({ [KEY]: h });
}

/** 删除已撤销 / 不存在的分享记录 */
export async function removeShareRecords(ids: ReadonlySet<string>): Promise<void> {
  if (!ids.size) return;
  const h = await load();
  for (const k of Object.keys(h)) {
    h[k] = (h[k] ?? []).filter((x) => !ids.has(x.id));
    if (!h[k]!.length) delete h[k];
  }
  await browser.storage.local.set({ [KEY]: h });
}

/** 按分享 ID 查本机记录（用于判断分享页是否是本人的分享） */
export async function findShareRecord(id: string): Promise<{ sourceId: string; record: ShareRecord } | null> {
  for (const [sourceId, list] of Object.entries(await load())) {
    const record = list.find((x) => x.id === id);
    if (record) return { sourceId, record };
  }
  return null;
}
