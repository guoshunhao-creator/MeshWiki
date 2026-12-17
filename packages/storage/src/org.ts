import {
  DEFAULT_WORKSPACE,
  LOCAL_OWNER,
  uuidv7,
  type DomainMember,
  type KnowledgeDomain,
  type KnowledgeTopic,
  type OrgSource,
  type OutboxEntry,
  type SyncEntity,
  type TopicMember,
} from '@meshwiki/schema';
import type { Table } from 'dexie';
import type { MeshDB } from './db';

/**
 * 知识组织的读写（领域 → 主题 → 会话）。主题与领域结构相同（分组 + 成员），用同一套实现：
 * - 主题：分组 = topics，成员 = 会话（source_id）
 * - 领域：分组 = domains，成员 = 主题（topic_id）
 * 用户操作优先：用户加入的成员 added_by=user；用户移出的记为 excluded，自动聚类不再加回；
 * 用户改过的名称 name_source=user，自动聚类不再覆盖。
 */

type Group = KnowledgeTopic | KnowledgeDomain;
type Member = { id: string; added_by: OrgSource; state: 'in' | 'excluded'; updated_at: number };

/** 自动聚类结果中的一组 */
export interface AutoGroup {
  members: string[];
  keywords: string[];
}

/** 自动名称：特征词连接 */
export const autoName = (keywords: string[], fallback: string) => (keywords.length ? keywords.join(' · ') : fallback);

/** 匹配已有分组的最低重合度（Jaccard）：自动聚类结果变化不大时沿用原分组（保留 ID 与用户改的名称） */
const MATCH = 0.5;

class Level<G extends Group, M extends Member> {
  constructor(
    private db: MeshDB,
    private groups: Table<G, string>,
    private members: Table<M, string>,
    private groupKey: keyof M & string,
    private memberKey: keyof M & string,
    private entity: SyncEntity,
    private memberEntity: SyncEntity,
    private fallbackName: string,
  ) {}

  private mid = (groupId: string, memberId: string) => `${groupId}|${memberId}`;

  private row(groupId: string, memberId: string, by: OrgSource, state: 'in' | 'excluded'): M {
    return { id: this.mid(groupId, memberId), [this.groupKey]: groupId, [this.memberKey]: memberId, added_by: by, state, updated_at: Date.now() } as unknown as M;
  }

  private log(outbox: OutboxEntry[], entity: SyncEntity, id: string, op: 'upsert' | 'delete', version = 1) {
    outbox.push({ entity, entity_id: id, op, version, created_at: Date.now() });
  }

  private tx<T>(fn: (outbox: OutboxEntry[]) => Promise<T>): Promise<T> {
    return this.db.transaction('rw', [this.groups, this.members, this.db.outbox], async () => {
      const outbox: OutboxEntry[] = [];
      const r = await fn(outbox);
      if (outbox.length) await this.db.outbox.bulkAdd(outbox);
      return r;
    });
  }

  private newGroup(name: string, by: OrgSource, keywords: string[] = []): G {
    const now = Date.now();
    return {
      id: uuidv7(now),
      workspace_id: DEFAULT_WORKSPACE,
      owner_id: LOCAL_OWNER,
      visibility: 'private',
      created_at: now,
      updated_at: now,
      version: 1,
      deleted_at: null,
      name,
      name_source: by,
      keywords,
      created_by: by,
    } as G;
  }

  list() {
    return this.groups.filter((g) => g.deleted_at === null).toArray();
  }

  listMembers() {
    return this.members.toArray();
  }

  /** 新建（用户） */
  create(name: string): Promise<string> {
    return this.tx(async (outbox) => {
      const g = this.newGroup(name.trim() || this.fallbackName, 'user');
      await this.groups.add(g);
      this.log(outbox, this.entity, g.id, 'upsert');
      return g.id;
    });
  }

  /** 改名（用户）：之后不再被自动名称覆盖 */
  rename(id: string, name: string): Promise<void> {
    return this.tx(async (outbox) => {
      const g = await this.groups.get(id);
      if (!g || g.deleted_at !== null || !name.trim()) return;
      const next = { ...g, name: name.trim(), name_source: 'user' as const, updated_at: Date.now(), version: g.version + 1 };
      await this.groups.put(next);
      this.log(outbox, this.entity, id, 'upsert', next.version);
    });
  }

  /**
   * 删除分组（用户，软删除）及其成员关系。
   * 记下删除时的在内成员：自动聚类以后遇到大体相同的一组不再重建（用户已否定这个分组）。
   */
  remove(id: string): Promise<void> {
    return this.tx(async (outbox) => {
      const g = await this.groups.get(id);
      if (!g || g.deleted_at !== null) return;
      const now = Date.now();
      const rows = await this.members.where(this.groupKey).equals(id).toArray();
      const rejected = rows.filter((r) => r.state === 'in').map((r) => r[this.memberKey] as unknown as string);
      await this.groups.put({ ...g, deleted_at: now, updated_at: now, version: g.version + 1, rejected_members: rejected });
      this.log(outbox, this.entity, id, 'delete', g.version + 1);
      await this.members.bulkDelete(rows.map((r) => r.id));
      for (const r of rows) this.log(outbox, this.memberEntity, r.id, 'delete');
    });
  }

  /** 用户加入成员 */
  add(groupId: string, memberId: string): Promise<void> {
    return this.tx(async (outbox) => {
      const r = this.row(groupId, memberId, 'user', 'in');
      await this.members.put(r);
      this.log(outbox, this.memberEntity, r.id, 'upsert');
    });
  }

  /** 用户移出成员：记为 excluded，自动聚类不再加回 */
  exclude(groupId: string, memberId: string): Promise<void> {
    return this.tx(async (outbox) => {
      const r = this.row(groupId, memberId, 'user', 'excluded');
      await this.members.put(r);
      this.log(outbox, this.memberEntity, r.id, 'upsert');
    });
  }

  /**
   * 应用自动聚类结果（与已有分组对齐，返回每组对应的分组 ID）：
   * - 与某个已有分组的在内成员重合度 ≥ 0.5 则沿用它，否则新建自动分组；
   * - 自动加入新成员（跳过用户移出的）；不再属于该组的“自动”成员移除，用户加入的保留；
   * - 没有对应结果的已有分组：移除其自动成员；若是自动建立、未改名且已无成员，则删除；
   * - 与用户删除过的分组大体相同（重合度 ≥ 0.5）的结果不再建立。
   * 返回每组对应的分组 ID（被用户否定而跳过的为 null）。
   */
  applyAuto(autoGroups: AutoGroup[]): Promise<Array<string | null>> {
    return this.tx(async (outbox) => {
      const groups = await this.list();
      const rejected = (await this.groups.filter((g) => g.deleted_at !== null && !!g.rejected_members?.length).toArray()).map((g) => new Set(g.rejected_members));
      const jaccard = (a: Set<string>, b: Set<string>) => {
        const inter = [...a].filter((m) => b.has(m)).length;
        return inter / (a.size + b.size - inter || 1);
      };
      const rows = await this.members.toArray();
      const byGroup = new Map<string, M[]>();
      for (const r of rows) {
        const gid = r[this.groupKey] as unknown as string;
        byGroup.set(gid, [...(byGroup.get(gid) ?? []), r]);
      }
      const memberOf = (r: M) => r[this.memberKey] as unknown as string;
      const inSet = (gid: string) => new Set((byGroup.get(gid) ?? []).filter((r) => r.state === 'in').map(memberOf));
      const used = new Set<string>();
      const ids: Array<string | null> = [];
      const now = Date.now();

      for (const ag of [...autoGroups].sort((a, b) => b.members.length - a.members.length)) {
        const want = new Set(ag.members);
        let best: G | undefined;
        let bestScore = 0;
        for (const g of groups) {
          if (used.has(g.id)) continue;
          const cur = inSet(g.id);
          const inter = [...want].filter((m) => cur.has(m)).length;
          const score = inter / (want.size + cur.size - inter || 1);
          if (score > bestScore) (best = g), (bestScore = score);
        }
        let g: G;
        if (best && bestScore >= MATCH) {
          g = best;
          const keywordsChanged = g.keywords.join('|') !== ag.keywords.join('|');
          if (keywordsChanged) {
            g = { ...g, keywords: ag.keywords, ...(g.name_source === 'auto' ? { name: autoName(ag.keywords, this.fallbackName) } : {}), updated_at: now, version: g.version + 1 };
            await this.groups.put(g);
            this.log(outbox, this.entity, g.id, 'upsert', g.version);
          }
        } else {
          if (rejected.some((r) => jaccard(want, r) >= MATCH)) {
            ids.push(null); // 用户删除过这个分组
            continue;
          }
          g = this.newGroup(autoName(ag.keywords, this.fallbackName), 'auto', ag.keywords);
          await this.groups.add(g);
          this.log(outbox, this.entity, g.id, 'upsert');
        }
        used.add(g.id);
        ids.push(g.id);
        const existing = new Map((byGroup.get(g.id) ?? []).map((r) => [memberOf(r), r]));
        for (const m of want) {
          if (existing.has(m)) continue; // 已在内，或被用户移出
          const r = this.row(g.id, m, 'auto', 'in');
          await this.members.put(r);
          this.log(outbox, this.memberEntity, r.id, 'upsert');
        }
        for (const [m, r] of existing) {
          if (r.added_by === 'auto' && r.state === 'in' && !want.has(m)) {
            await this.members.delete(r.id);
            this.log(outbox, this.memberEntity, r.id, 'delete');
          }
        }
      }

      for (const g of groups) {
        if (used.has(g.id)) continue;
        const own = byGroup.get(g.id) ?? [];
        const autoRows = own.filter((r) => r.added_by === 'auto' && r.state === 'in');
        for (const r of autoRows) {
          await this.members.delete(r.id);
          this.log(outbox, this.memberEntity, r.id, 'delete');
        }
        const userIn = own.some((r) => r.added_by === 'user' && r.state === 'in');
        if (g.created_by === 'auto' && g.name_source === 'auto' && !userIn) {
          await this.groups.put({ ...g, deleted_at: now, updated_at: now, version: g.version + 1 });
          this.log(outbox, this.entity, g.id, 'delete', g.version + 1);
          for (const r of own.filter((x) => x.state === 'excluded')) await this.members.delete(r.id);
        }
      }
      return ids;
    });
  }
}

/** 知识组织：topics（会话 → 主题）与 domains（主题 → 领域） */
export class OrgStore {
  readonly topics: Level<KnowledgeTopic, TopicMember>;
  readonly domains: Level<KnowledgeDomain, DomainMember>;
  constructor(db: MeshDB) {
    // EntityTable 的插入类型与泛型 Table 不兼容（id 可省略），这里按普通表使用
    const t = <T,>(x: unknown) => x as Table<T, string>;
    this.topics = new Level<KnowledgeTopic, TopicMember>(db, t(db.topics), t(db.topicMembers), 'topic_id', 'source_id', 'topics', 'topicMembers', '未命名主题');
    this.domains = new Level<KnowledgeDomain, DomainMember>(db, t(db.domains), t(db.domainMembers), 'domain_id', 'topic_id', 'domains', 'domainMembers', '未命名领域');
  }
}
