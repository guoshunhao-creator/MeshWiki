import {
  BridgeError,
  type KnowledgeActor,
  type KnowledgeBridge,
  type KnowledgeHit,
  type KnowledgeItem,
  type KnowledgeKind,
  type KnowledgeProvenance,
  type KnowledgeRef,
  type KnowledgeScope,
  type ShareSnapshot,
} from '@meshwiki/schema';
import { validateSnapshot } from '@meshwiki/share';
import { canContribute, type Role } from '../accounts';
import { shareId } from '../crypto';
import type { Db } from '../db';
import { contributionCount, overLimit, workspacePlan } from '../plans';

/**
 * 知识接口的同进程实现：直接读写 MeshWiki 的工作区内容表（contributions）。
 * 权限与限额规则与 MeshWiki 自身的接口一致：成员可读；editor / owner 可写；新增内容计入工作区套餐限额。
 */
interface Row {
  id: string;
  workspace_id: string;
  account_id: string;
  local_key: string;
  title: string;
  snapshot: ShareSnapshot | string;
  version: number;
  updated_at: string | number;
  kind: KnowledgeKind | null;
  provenance: KnowledgeProvenance | string | null;
  author?: string;
}

const json = <T,>(v: T | string | null): T | null => (typeof v === 'string' ? (JSON.parse(v) as T) : v);
const KEY = /^[A-Za-z0-9:_-]{1,100}$/;
/** 个人收件箱每个账号最多保留的条目（不含删除标记） */
const INBOX_MAX = 5000;

/** 个人 MeshWiki 收件箱（wiki_inbox）的一行：扩展按 rev 增量同步 */
export interface InboxRow {
  id: string;
  account_id: string;
  local_key: string;
  kind: KnowledgeKind;
  title: string;
  snapshot: ShareSnapshot | string | null;
  tags: string[] | string;
  provenance: KnowledgeProvenance | string | null;
  version: number;
  rev: number | string;
  deleted: boolean;
  created_at: number | string;
  updated_at: number | string;
}

/** 扩展同步：rev 大于 after 的条目（含删除标记），按 rev 升序 */
export async function inboxSince(db: Db, accountId: string, after: number, limit = 100) {
  const rows = (await db.query<InboxRow>(`SELECT * FROM wiki_inbox WHERE account_id = $1 AND rev > $2 ORDER BY rev LIMIT $3`, [accountId, after, limit])).rows;
  return rows.map((r) => ({
    id: r.id,
    local_key: r.local_key,
    kind: r.kind,
    title: r.title,
    snapshot: json<ShareSnapshot>(r.snapshot),
    tags: json<string[]>(r.tags) ?? [],
    provenance: json<KnowledgeProvenance>(r.provenance),
    version: r.version,
    rev: Number(r.rev),
    deleted: r.deleted,
    updated_at: Number(r.updated_at),
  }));
}
export type InboxItem = Awaited<ReturnType<typeof inboxSince>>[number];

export function localBridge(db: Db, now: () => number): KnowledgeBridge {
  async function roleIn(ws: string, accountId: string): Promise<Role | null> {
    return (await db.query<{ role: Role }>(`SELECT role FROM memberships WHERE workspace_id = $1 AND account_id = $2`, [ws, accountId])).rows[0]?.role ?? null;
  }

  async function workspaceOf(actor: KnowledgeActor, scope: KnowledgeScope, write: boolean): Promise<string> {
    if (scope.kind !== 'workspace') throw new BridgeError('个人知识库在本地扩展中，服务器不能直接读写', 'invalid');
    const role = await roleIn(scope.id, actor.account_id);
    if (!role) throw new BridgeError('工作区不存在或你不是成员', 'forbidden');
    if (write && !canContribute(role)) throw new BridgeError('只读成员不能共享内容', 'forbidden');
    return scope.id;
  }

  // ---- 个人知识库：写进本人的收件箱，扩展同步到本地 ----
  const nextRev = async (accountId: string) => Number((await db.query<{ n: string }>(`SELECT COALESCE(MAX(rev), 0) + 1 AS n FROM wiki_inbox WHERE account_id = $1`, [accountId])).rows[0]?.n ?? 1);
  const inboxRef = (r: InboxRow): KnowledgeRef => ({ system: 'meshwiki', scope: { kind: 'personal' }, id: r.id, version: r.version });
  const cleanTags = (tags: unknown) => (Array.isArray(tags) ? tags : []).filter((t): t is string => typeof t === 'string').map((t) => t.trim().slice(0, 40)).filter(Boolean).slice(0, 5);
  async function inboxPut(actor: KnowledgeActor, item: KnowledgeItem, snap: ShareSnapshot): Promise<KnowledgeRef> {
    const key = item.local_key ?? `${item.kind}:${shareId(12)}`;
    const old = (await db.query<InboxRow>(`SELECT * FROM wiki_inbox WHERE account_id = $1 AND local_key = $2`, [actor.account_id, key])).rows[0];
    if (!old || old.deleted) {
      const n = Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM wiki_inbox WHERE account_id = $1 AND NOT deleted`, [actor.account_id])).rows[0]?.n ?? 0);
      if (n >= INBOX_MAX) throw new BridgeError('个人知识库收件箱已满，请先在 MeshWiki 扩展里同步', 'plan_limit');
    }
    const t = now();
    const r = (
      await db.query<InboxRow>(
        `INSERT INTO wiki_inbox (id, account_id, local_key, kind, title, snapshot, tags, provenance, rev, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9, $10, $10)
         ON CONFLICT (account_id, local_key)
         DO UPDATE SET kind = $4, title = $5, snapshot = $6::jsonb, tags = $7::jsonb, provenance = $8::jsonb, rev = $9, updated_at = $10, deleted = FALSE, version = wiki_inbox.version + 1
         RETURNING *`,
        [shareId(12), actor.account_id, key, item.kind, snap.title, JSON.stringify(snap), JSON.stringify(cleanTags(item.tags)), JSON.stringify(item.provenance), await nextRev(actor.account_id), t],
      )
    ).rows[0]!;
    return inboxRef(r);
  }
  async function inboxRow(actor: KnowledgeActor, id: string) {
    return (await db.query<InboxRow>(`SELECT * FROM wiki_inbox WHERE account_id = $1 AND id = $2 AND NOT deleted`, [actor.account_id, id])).rows[0];
  }

  const refOf = (r: Row): KnowledgeRef => ({ system: 'meshwiki', scope: { kind: 'workspace', id: r.workspace_id }, id: r.id, version: r.version });

  function excerpt(s: ShareSnapshot | null, q?: string): string {
    const text = (s?.items ?? []).map((i) => i.content_md).join('\n');
    if (!q) return text.slice(0, 200);
    const i = text.toLowerCase().indexOf(q.toLowerCase());
    return (i < 0 ? text.slice(0, 200) : text.slice(Math.max(0, i - 60), i + 140)).replace(/\s+/g, ' ').trim();
  }

  const hit = (r: Row, q?: string): KnowledgeHit => ({ ref: refOf(r), kind: r.kind, title: r.title, excerpt: excerpt(json<ShareSnapshot>(r.snapshot), q), updated_at: Number(r.updated_at) });

  function check(item: KnowledgeItem): ShareSnapshot {
    const v = validateSnapshot(item.snapshot);
    if (!v.ok) throw new BridgeError(v.error, 'invalid');
    if (item.local_key !== undefined && !KEY.test(item.local_key)) throw new BridgeError('local_key 格式无效', 'invalid');
    return v.snapshot;
  }

  async function rowOf(ws: string, id: string): Promise<Row | undefined> {
    return (await db.query<Row>(`SELECT * FROM contributions WHERE workspace_id = $1 AND id = $2`, [ws, id])).rows[0];
  }

  return {
    async search(actor, query, opts) {
      const q = query.trim().slice(0, 100);
      if (!q) return [];
      const out: KnowledgeHit[] = [];
      for (const scope of opts.scopes) {
        if (scope.kind !== 'workspace' || !(await roleIn(scope.id, actor.account_id))) continue;
        const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
        const rows = (
          await db.query<Row>(`SELECT * FROM contributions WHERE workspace_id = $1 AND (title ILIKE $2 OR snapshot::text ILIKE $2) ORDER BY updated_at DESC LIMIT $3`, [scope.id, like, opts.limit ?? 10])
        ).rows;
        out.push(...rows.map((r) => hit(r, q)));
      }
      return out.sort((a, b) => b.updated_at - a.updated_at).slice(0, opts.limit ?? 10);
    },

    async get(actor, ref) {
      if (ref.scope.kind === 'personal') {
        const r = await inboxRow(actor, ref.id);
        if (!r) return null;
        return {
          ref: inboxRef(r),
          kind: r.kind,
          title: r.title,
          snapshot: json<ShareSnapshot>(r.snapshot)!,
          local_key: r.local_key,
          provenance: json<KnowledgeProvenance>(r.provenance) ?? { system: 'meshchat', authors: [] },
          tags: json<string[]>(r.tags) ?? [],
          updated_at: Number(r.updated_at),
        };
      }
      const ws = await workspaceOf(actor, ref.scope, false);
      const r = (
        await db.query<Row>(`SELECT k.*, a.display_name AS author FROM contributions k JOIN accounts a ON a.id = k.account_id WHERE k.workspace_id = $1 AND k.id = $2`, [ws, ref.id])
      ).rows[0];
      if (!r) return null;
      const flags = (await db.query<{ reason: string; created_at: string | number }>(`SELECT reason, created_at FROM knowledge_flags WHERE contribution_id = $1 ORDER BY created_at`, [r.id])).rows;
      return {
        ref: refOf(r),
        kind: r.kind ?? 'conversation',
        title: r.title,
        snapshot: json<ShareSnapshot>(r.snapshot)!,
        local_key: r.local_key,
        provenance: json<KnowledgeProvenance>(r.provenance) ?? { system: 'meshwiki', authors: r.author ? [r.author] : [] },
        author: r.author,
        updated_at: Number(r.updated_at),
        flags: flags.map((f) => ({ reason: f.reason, at: Number(f.created_at) })),
      };
    },

    async list(actor, scope, opts = {}) {
      if (scope.kind === 'personal') {
        const rows = (
          await db.query<InboxRow>(`SELECT * FROM wiki_inbox WHERE account_id = $1 AND NOT deleted ${opts.kind ? 'AND kind = $3' : ''} ORDER BY updated_at DESC LIMIT $2`, opts.kind ? [actor.account_id, opts.limit ?? 50, opts.kind] : [actor.account_id, opts.limit ?? 50])
        ).rows;
        return rows.map((r) => ({ ref: inboxRef(r), kind: r.kind, title: r.title, excerpt: excerpt(json<ShareSnapshot>(r.snapshot)), updated_at: Number(r.updated_at) }));
      }
      const ws = await workspaceOf(actor, scope, false);
      const rows = (
        await db.query<Row>(`SELECT * FROM contributions WHERE workspace_id = $1 ${opts.kind ? 'AND kind = $3' : ''} ORDER BY updated_at DESC LIMIT $2`, opts.kind ? [ws, opts.limit ?? 50, opts.kind] : [ws, opts.limit ?? 50])
      ).rows;
      return rows.map((r) => hit(r));
    },

    async create(actor, scope, item) {
      if (scope.kind === 'personal') return inboxPut(actor, item, check(item));
      const ws = await workspaceOf(actor, scope, true);
      const snap = check(item);
      const key = item.local_key ?? `${item.kind}:${shareId(12)}`;
      const exists = (await db.query(`SELECT 1 FROM contributions WHERE workspace_id = $1 AND account_id = $2 AND local_key = $3`, [ws, actor.account_id, key])).rows.length > 0;
      if (!exists) {
        const over = overLimit((await workspacePlan(db, ws, now()))!, 'contributionsPerWorkspace', await contributionCount(db, ws));
        if (over) throw new BridgeError(over.error, 'plan_limit', over);
      }
      const t = now();
      const r = (
        await db.query<Row>(
          `INSERT INTO contributions (id, workspace_id, account_id, local_key, title, snapshot, created_at, updated_at, kind, provenance)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $7, $8, $9::jsonb)
           ON CONFLICT (workspace_id, account_id, local_key)
           DO UPDATE SET title = $5, snapshot = $6::jsonb, updated_at = $7, version = contributions.version + 1, kind = $8, provenance = $9::jsonb
           RETURNING *`,
          [shareId(12), ws, actor.account_id, key, snap.title, JSON.stringify(snap), t, item.kind, JSON.stringify(item.provenance)],
        )
      ).rows[0]!;
      return refOf(r);
    },

    async update(actor, ref, item, ifVersion) {
      if (ref.scope.kind === 'personal') {
        const cur = await inboxRow(actor, ref.id);
        if (!cur) throw new BridgeError('内容不存在', 'not_found');
        if (cur.version !== ifVersion) throw new BridgeError('内容已被修改，请刷新后再试', 'conflict', { version: cur.version });
        return inboxPut(actor, { ...item, local_key: cur.local_key }, check(item));
      }
      const ws = await workspaceOf(actor, ref.scope, true);
      const snap = check(item);
      const cur = await rowOf(ws, ref.id);
      if (!cur) throw new BridgeError('内容不存在', 'not_found');
      if (cur.account_id !== actor.account_id) throw new BridgeError('只能修改自己共享的内容', 'forbidden');
      const r = (
        await db.query<Row>(
          `UPDATE contributions SET title = $3, snapshot = $4::jsonb, updated_at = $5, version = version + 1, kind = $6, provenance = $7::jsonb
            WHERE workspace_id = $1 AND id = $2 AND version = $8 RETURNING *`,
          [ws, ref.id, snap.title, JSON.stringify(snap), now(), item.kind, JSON.stringify(item.provenance), ifVersion],
        )
      ).rows[0];
      if (!r) throw new BridgeError('内容已被修改，请刷新后再试', 'conflict', { version: cur.version });
      return refOf(r);
    },

    async remove(actor, ref) {
      if (ref.scope.kind === 'personal') {
        if (!(await inboxRow(actor, ref.id))) throw new BridgeError('内容不存在', 'not_found');
        await db.query(`UPDATE wiki_inbox SET deleted = TRUE, snapshot = NULL, rev = $3, updated_at = $4 WHERE account_id = $1 AND id = $2`, [actor.account_id, ref.id, await nextRev(actor.account_id), now()]);
        return;
      }
      const ws = await workspaceOf(actor, ref.scope, false);
      const cur = await rowOf(ws, ref.id);
      if (!cur) throw new BridgeError('内容不存在', 'not_found');
      const role = await roleIn(ws, actor.account_id);
      if (cur.account_id !== actor.account_id && role !== 'owner') throw new BridgeError('只能删除自己共享的内容', 'forbidden');
      await db.query(`DELETE FROM contributions WHERE id = $1`, [ref.id]);
    },

    async flag(actor, ref, reason) {
      const ws = await workspaceOf(actor, ref.scope, false);
      if (!(await rowOf(ws, ref.id))) throw new BridgeError('内容不存在', 'not_found');
      const r = reason.trim().slice(0, 500);
      if (!r) throw new BridgeError('请说明原因', 'invalid');
      await db.query(`INSERT INTO knowledge_flags (id, contribution_id, account_id, reason, created_at) VALUES ($1, $2, $3, $4, $5)`, [shareId(12), ref.id, actor.account_id, r, now()]);
    },
  };
}
