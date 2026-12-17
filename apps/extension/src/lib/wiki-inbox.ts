import { OP_NOTES_TAG, type ShareSnapshot } from '@meshwiki/schema';
import { snapshotToCaptured, validateSnapshot } from '@meshwiki/share';
import type { DexieRepository } from '@meshwiki/storage';
import { getSession } from './account';
import { getSettings } from './settings';

/**
 * 个人收件箱同步（MeshOperat 存纪要 → 本地知识库）：
 * 服务器写不了扩展本地的知识库，MeshChat 里“存入我的 MeshWiki”的纪要先放在服务器收件箱；
 * 登录后由后台按 rev 增量拉取：新的 / 更新的入库（平台 meshchat，出处为自己），放进标签对应的主题（缺省“MeshChat”）；
 * 服务器上撤销的（删除标记）删掉本地副本。进度按账号记在扩展本地存储。
 */
interface InboxItem {
  local_key: string;
  title: string;
  snapshot: ShareSnapshot | null;
  tags: string[];
  rev: number;
  deleted: boolean;
}

const cursorKey = (account: string) => `wikiInbox.rev:${account}`;
const externalId = (key: string) => `inbox:${key}`;

let running: Promise<{ added: number; removed: number }> | null = null;

export function syncInbox(repo: DexieRepository) {
  return (running ??= run(repo).finally(() => (running = null)));
}

async function run(repo: DexieRepository): Promise<{ added: number; removed: number }> {
  const s = await getSession();
  if (!s) return { added: 0, removed: 0 };
  const base = (await getSettings()).shareServer.replace(/\/+$/, '');
  const key = cursorKey(s.account.id);
  let after = Number((await browser.storage.local.get(key))[key] ?? 0);
  let added = 0;
  let removed = 0;
  for (let page = 0; page < 20; page++) {
    const r = await fetch(`${base}/v1/wiki/inbox?after=${after}`, { headers: { authorization: `Bearer ${s.token}` } });
    if (!r.ok) break;
    const data = (await r.json()) as { items: InboxItem[]; last_rev: number; more: boolean };
    for (const it of data.items) {
      const ext = externalId(it.local_key);
      const old = await repo.db.sources.where('[platform+external_id]').equals(['meshchat', ext]).first();
      if (it.deleted) {
        if (old) {
          await repo.deleteSource(old.id);
          removed++;
        }
        continue;
      }
      const v = validateSnapshot(it.snapshot);
      if (!v.ok) continue;
      const c = snapshotToCaptured(v.snapshot, { id: `inbox-${it.local_key}`, url: `${base}/chat` });
      const res = await repo.upsertConversation({ ...c, external_id: ext, origin: { kind: 'self' }, normalizer_version: 'inbox@1' });
      // 第一次入库时放进标签主题；之后更新不再改动（用户可能已手动移出）
      if (res.created_source) {
        added++;
        await tagSource(repo, res.source_id, it.tags.length ? it.tags : [OP_NOTES_TAG]);
      }
    }
    after = data.last_rev;
    await browser.storage.local.set({ [key]: after });
    if (!data.more) break;
  }
  if (added || removed) await repo.log({ at: Date.now(), platform: 'meshchat', level: 'info', message: `同步 MeshChat 纪要：新增 ${added} 份${removed ? `，删除 ${removed} 份` : ''}`, url: `${base}/chat` });
  return { added, removed };
}

/** 把来源放进同名主题（没有就新建，用户建的主题不会被自动聚类改动） */
async function tagSource(repo: DexieRepository, sourceId: string, tags: string[]) {
  const topics = await repo.org.topics.list();
  for (const name of tags) {
    const id = topics.find((x) => x.name === name)?.id ?? (await repo.org.topics.create(name));
    await repo.org.topics.add(id, sourceId);
  }
}
