import {
  BACKUP_SCHEMA,
  type KnowledgeBackup,
  DEFAULT_WORKSPACE,
  LOCAL_OWNER,
  uuidv7,
  type AttemptOutcome,
  type CaptureLogEntry,
  type CapturedConversation,
  type OutboxEntry,
  type QAUnit,
  type SourceRecord,
  type SyncEntity,
  type UpsertResult,
} from '@meshwiki/schema';
import { MeshDB } from './db';
import { OrgStore } from './org';
import { sha256Hex } from './hash';

/** 仓储接口：业务代码只依赖它，底层可替换为 SQLite WASM 等实现 */
export interface Repository {
  /** 采集入库（幂等）：同一份数据重复提交不会产生新版本 */
  upsertConversation(c: CapturedConversation, raw?: unknown): Promise<UpsertResult>;
  listSources(limit?: number): Promise<SourceRecord[]>;
  getSource(id: string): Promise<SourceRecord | undefined>;
  getUnits(sourceId: string): Promise<QAUnit[]>;
  /** 当前分支：从 current_leaf 回溯到根 */
  getCurrentPath(sourceId: string): Promise<QAUnit[]>;
  log(entry: Omit<CaptureLogEntry, 'id'>): Promise<void>;
  recentLogs(limit?: number): Promise<CaptureLogEntry[]>;
  pendingOutbox(limit?: number): Promise<OutboxEntry[]>;
}

const LOG_KEEP = 500;

export class DexieRepository implements Repository {
  /** 知识组织（领域 → 主题 → 会话） */
  readonly org: OrgStore;

  constructor(readonly db: MeshDB = new MeshDB()) {
    this.org = new OrgStore(db);
  }

  async upsertConversation(c: CapturedConversation, raw?: unknown): Promise<UpsertResult> {
    // 哈希是异步的 Web Crypto 调用，必须在事务外算好（Dexie 事务内不能等待非 Dexie 的 Promise）
    const hashes = await Promise.all(c.units.map((u) => sha256Hex(`${u.role}\n${u.content_md}`)));
    const now = Date.now();
    const result: UpsertResult = { source_id: '', created_source: false, inserted: 0, updated: 0, unchanged: 0, replaced: 0 };

    await this.db.transaction('rw', [this.db.sources, this.db.units, this.db.outbox, this.db.rawSnapshots], async () => {
      const outbox: OutboxEntry[] = [];
      const track = (entity: SyncEntity, id: string, version: number) =>
        outbox.push({ entity, entity_id: id, op: 'upsert', version, created_at: now });

      // 1) 来源
      let source = await this.db.sources.where('[platform+external_id]').equals([c.platform, c.external_id]).first();
      if (!source) {
        result.created_source = true;
        source = {
          id: uuidv7(now),
          workspace_id: DEFAULT_WORKSPACE,
          owner_id: LOCAL_OWNER,
          visibility: 'private',
          created_at: now,
          updated_at: now,
          version: 0,
          deleted_at: null,
          source_type: c.source_type,
          platform: c.platform,
          external_id: c.external_id,
          title: c.title,
          source_url: c.source_url,
          current_leaf_unit_id: null,
          last_captured_at: now,
          last_capture_method: c.method,
          origin: c.origin ?? { kind: 'self' },
        };
      }
      result.source_id = source.id;
      // 整个来源被用户删除后又重新采集（用户已重新允许采集）：恢复来源，以及随来源一起删除的单元；
      // 用户单独删除的单元保持删除
      const revivedAt = source.deleted_at;

      // 2) 单元：按 external_key 匹配已有记录
      const existing = await this.db.units.where('source_id').equals(source.id).toArray();
      const byKey = new Map(existing.map((u) => [u.external_key, u]));
      const keyToId = new Map(existing.map((u) => [u.external_key, u.id]));
      const seen = new Set<string>();

      for (const [i, u] of c.units.entries()) {
        const hash = hashes[i]!; // 与 c.units 一一对应
        seen.add(u.external_key);
        const old = byKey.get(u.external_key);
        const id = old?.id ?? uuidv7(now);
        keyToId.set(u.external_key, id);
        // DOM 兜底采集只补缺不覆盖：保真度低于接口，且看不到完整树（父节点未知）
        if (c.method === 'dom' && old && !(old.deleted_at !== null && old.deleted_at === revivedAt)) {
          result.unchanged++;
          continue;
        }
        // 用户删除的单元：重新采集时不恢复
        if (old && old.deleted_at !== null && old.deleted_at !== revivedAt) {
          result.unchanged++;
          continue;
        }
        let parentId = u.parent_external_key ? (keyToId.get(u.parent_external_key) ?? null) : null;
        // 没取全时，最早一条的父节点未知：保留已有的父节点，不断开前后文
        if (!c.complete && !u.parent_external_key && old) parentId = old.parent_unit_id;
        const externalIds = [...new Set([...(old?.external_ids ?? []), ...u.external_ids])];

        if (
          old &&
          old.content_hash === hash &&
          old.parent_unit_id === parentId &&
          old.platform_status === 'live' &&
          old.external_ids.length === externalIds.length &&
          // 页面兜底采集时没有原始时间，之后接口采集到了要补上
          (old.platform_created_at !== null || u.platform_created_at === null) &&
          old.deleted_at === null
        ) {
          result.unchanged++;
          continue;
        }

        const next: QAUnit = {
          // 用户维护的字段（聚类、试错标记、可信状态）在内容更新时保留
          cluster_id: old?.cluster_id ?? null,
          attempt_outcome: old?.attempt_outcome ?? 'unknown',
          ...(old?.outcome_source ? { outcome_source: old.outcome_source } : {}),
          confidence_status: old?.confidence_status ?? 'unverified',
          priority_tier: old?.priority_tier ?? null,
          id,
          workspace_id: source.workspace_id,
          owner_id: source.owner_id,
          visibility: old?.visibility ?? 'private',
          created_at: old?.created_at ?? now,
          updated_at: now,
          version: (old?.version ?? 0) + 1,
          deleted_at: null,
          source_id: source.id,
          external_key: u.external_key,
          external_ids: externalIds,
          parent_unit_id: parentId,
          role: u.role,
          model_name: u.model_name,
          author: u.author ?? null,
          content_md: u.content_md,
          content_format: u.content_format,
          content_hash: hash,
          platform_status: 'live',
          platform_created_at: u.platform_created_at ?? old?.platform_created_at ?? null,
        };
        await this.db.units.put(next);
        track('units', id, next.version);
        if (old) result.updated++;
        else result.inserted++;
      }

      // 3) 本地留存：完整采集中平台不再返回的单元标记为 replaced，绝不删除
      if (c.complete) {
        for (const old of existing) {
          if (seen.has(old.external_key) || old.platform_status === 'replaced' || old.deleted_at !== null) continue;
          const next = { ...old, platform_status: 'replaced' as const, updated_at: now, version: old.version + 1 };
          await this.db.units.put(next);
          track('units', old.id, next.version);
          result.replaced++;
        }
      }

      // 4) 来源元数据
      const leafId = c.current_leaf_key ? (keyToId.get(c.current_leaf_key) ?? null) : source.current_leaf_unit_id;
      // 用户改过的标题不被平台标题覆盖，只记下平台的最新标题供恢复
      const renamed = source.title_source === 'user';
      const captured = c.title || (renamed ? source.captured_title : source.title) || '';
      const changed =
        result.created_source ||
        revivedAt !== null ||
        result.inserted + result.updated + result.replaced > 0 ||
        (renamed ? (source.captured_title ?? '') : source.title) !== captured ||
        source.current_leaf_unit_id !== leafId;
      // 出处：再次保存同一分享时更新分享信息，但保留首次保存时间
      const prevOrigin = source.origin;
      const origin =
        c.origin?.kind === 'share' && prevOrigin?.kind === 'share' ? { ...c.origin, received_at: prevOrigin.received_at } : (c.origin ?? prevOrigin ?? { kind: 'self' as const });
      const nextSource: SourceRecord = {
        ...source,
        origin,
        deleted_at: null,
        ...(renamed ? { captured_title: captured } : { title: captured }),
        source_url: c.source_url || source.source_url,
        current_leaf_unit_id: leafId,
        last_captured_at: now,
        last_capture_method: c.method,
        updated_at: changed ? now : source.updated_at,
        version: changed ? source.version + 1 : source.version,
      };
      await this.db.sources.put(nextSource);
      if (changed) track('sources', source.id, nextSource.version);

      // 5) 原始数据：每个来源只保留最近一次
      if (raw !== undefined) {
        await this.db.rawSnapshots.put({ id: source.id, platform: c.platform, captured_at: now, normalizer_version: c.normalizer_version, payload: raw });
      }
      if (outbox.length) await this.db.outbox.bulkAdd(outbox);
    });
    return result;
  }

  /**
   * 删除整个来源：来源与全部单元写删除标记（供以后同步传播删除）并清空内容；原始数据直接删除。
   * 返回被删来源的平台与会话 ID（调用方据此设为“不采集此对话”），不存在时返回 null。
   */
  async deleteSource(sourceId: string): Promise<Pick<SourceRecord, 'platform' | 'external_id' | 'source_type' | 'origin'> | null> {
    let info: Pick<SourceRecord, 'platform' | 'external_id' | 'source_type' | 'origin'> | null = null;
    await this.db.transaction('rw', [this.db.sources, this.db.units, this.db.outbox, this.db.rawSnapshots], async () => {
      const source = await this.db.sources.get(sourceId);
      if (!source || source.deleted_at !== null) return;
      info = { platform: source.platform, external_id: source.external_id, source_type: source.source_type, origin: source.origin };
      const outbox: OutboxEntry[] = [];
      const units = await this.db.units.where('source_id').equals(sourceId).toArray();
      // 重新采集时按“删除时间等于来源的删除时间”认出随来源一起删除的单元（upsertConversation 的 revivedAt），
      // 所以删除时间必须晚于之前单独删除的单元，否则同一毫秒内先后删除时会把单独删除的也恢复
      const now = Math.max(Date.now(), ...units.map((u) => (u.deleted_at ?? 0) + 1));
      for (const u of units) {
        if (u.deleted_at !== null) continue;
        const next = { ...tombstone(u, now), content_md: '', content_hash: '' };
        await this.db.units.put(next);
        outbox.push({ entity: 'units', entity_id: u.id, op: 'delete', version: next.version, created_at: now });
      }
      const { title_source: _s, captured_title: _t, ...rest } = source;
      const next = { ...tombstone(rest, now), title: '', current_leaf_unit_id: source.current_leaf_unit_id };
      await this.db.sources.put(next);
      outbox.push({ entity: 'sources', entity_id: source.id, op: 'delete', version: next.version, created_at: now });
      await this.db.rawSnapshots.delete(sourceId);
      await this.db.outbox.bulkAdd(outbox);
    });
    return info;
  }

  /**
   * 修改来源标题（用户）：之后重新采集不再覆盖。title 为 null 时恢复平台原来的标题。
   * 只改版本号、不改 updated_at，列表顺序不变。
   */
  async renameSource(sourceId: string, title: string | null): Promise<boolean> {
    const name = title?.trim().slice(0, 200);
    let done = false;
    await this.db.transaction('rw', [this.db.sources, this.db.outbox], async () => {
      const source = await this.db.sources.get(sourceId);
      if (!source || source.deleted_at !== null) return;
      const { title_source, captured_title, ...rest } = source;
      const original = title_source === 'user' ? (captured_title ?? '') : source.title;
      if (title === null ? title_source !== 'user' : !name || name === source.title) return;
      const next: SourceRecord =
        title === null ? { ...rest, title: original, version: source.version + 1 } : { ...rest, title: name!, title_source: 'user', captured_title: original, version: source.version + 1 };
      await this.db.sources.put(next);
      await this.db.outbox.add({ entity: 'sources', entity_id: sourceId, op: 'upsert', version: next.version, created_at: Date.now() });
      done = true;
    });
    return done;
  }

  /** 删除若干单元：写删除标记并清空内容，重新采集时不会恢复。返回实际删除的数量 */
  async deleteUnits(unitIds: string[]): Promise<number> {
    const now = Date.now();
    let n = 0;
    await this.db.transaction('rw', [this.db.sources, this.db.units, this.db.outbox], async () => {
      const outbox: OutboxEntry[] = [];
      const touched = new Set<string>();
      for (const u of await this.db.units.bulkGet(unitIds)) {
        if (!u || u.deleted_at !== null) continue;
        const next = { ...tombstone(u, now), content_md: '', content_hash: '' };
        await this.db.units.put(next);
        outbox.push({ entity: 'units', entity_id: u.id, op: 'delete', version: next.version, created_at: now });
        touched.add(u.source_id);
        n++;
      }
      // 来源版本 +1，界面据此刷新
      for (const id of touched) {
        const s = await this.db.sources.get(id);
        if (s) await this.db.sources.put({ ...s, version: s.version + 1, updated_at: now });
      }
      if (outbox.length) await this.db.outbox.bulkAdd(outbox);
    });
    return n;
  }

  /**
   * 设置回答的结果标记（已排除的尝试 / 有效方案 / 取消）。
   * source=user：用户标记，之后自动判断不再覆盖；source=auto：只修改未被用户标记过的单元。
   * 返回实际修改的数量。
   */
  async setOutcomes(changes: Array<{ unit_id: string; outcome: AttemptOutcome }>, source: 'auto' | 'user'): Promise<number> {
    const now = Date.now();
    let n = 0;
    await this.db.transaction('rw', [this.db.units, this.db.sources, this.db.outbox], async () => {
      const outbox: OutboxEntry[] = [];
      const touched = new Set<string>();
      for (const c of changes) {
        const u = await this.db.units.get(c.unit_id);
        if (!u || u.deleted_at !== null) continue;
        if (source === 'auto' && u.outcome_source === 'user') continue;
        if (u.attempt_outcome === c.outcome && (u.outcome_source ?? 'auto') === source) continue;
        const next: QAUnit = { ...u, attempt_outcome: c.outcome, outcome_source: source, updated_at: now, version: u.version + 1 };
        await this.db.units.put(next);
        outbox.push({ entity: 'units', entity_id: u.id, op: 'upsert', version: next.version, created_at: now });
        touched.add(u.source_id);
        n++;
      }
      // 来源版本 +1，界面据此刷新（检索内容不变，不会触发重算向量）
      for (const id of touched) {
        const s = await this.db.sources.get(id);
        if (s) await this.db.sources.put({ ...s, version: s.version + 1 });
      }
      if (outbox.length) await this.db.outbox.bulkAdd(outbox);
    });
    return n;
  }

  /** 导出全部未删除的来源与单元 */
  async exportAll(): Promise<KnowledgeBackup> {
    const sources = (await this.db.sources.toArray()).filter((x) => x.deleted_at === null);
    const ids = new Set(sources.map((x) => x.id));
    const units = (await this.db.units.toArray()).filter((u) => u.deleted_at === null && ids.has(u.source_id));
    return { schema: BACKUP_SCHEMA, exported_at: Date.now(), sources, units };
  }

  listSources(limit = 200) {
    return this.db.sources.orderBy('updated_at').reverse().filter((s) => s.deleted_at === null).limit(limit).toArray();
  }

  getSource(id: string) {
    return this.db.sources.get(id);
  }

  getUnits(sourceId: string) {
    return this.db.units.where('source_id').equals(sourceId).toArray();
  }

  async getCurrentPath(sourceId: string): Promise<QAUnit[]> {
    const source = await this.db.sources.get(sourceId);
    if (!source?.current_leaf_unit_id) return [];
    const byId = new Map((await this.getUnits(sourceId)).map((u) => [u.id, u]));
    const path: QAUnit[] = [];
    for (let u = byId.get(source.current_leaf_unit_id); u && !path.includes(u); u = u.parent_unit_id ? byId.get(u.parent_unit_id) : undefined) {
      path.unshift(u);
    }
    return path;
  }

  async log(entry: Omit<CaptureLogEntry, 'id'>) {
    await this.db.captureLog.add(entry);
    const count = await this.db.captureLog.count();
    if (count > LOG_KEEP * 1.2) {
      const cut = await this.db.captureLog.orderBy('id').offset(count - LOG_KEEP).first();
      if (cut?.id) await this.db.captureLog.where('id').below(cut.id).delete();
    }
  }

  recentLogs(limit = 50) {
    return this.db.captureLog.orderBy('id').reverse().limit(limit).toArray();
  }

  pendingOutbox(limit = 100) {
    return this.db.outbox.orderBy('seq').limit(limit).toArray();
  }
}

/** 删除标记：deleted_at 置为当前时间，版本 +1 */
function tombstone<T extends { deleted_at: number | null; version: number; updated_at: number }>(x: T, now: number): T {
  return { ...x, deleted_at: now, updated_at: now, version: x.version + 1 };
}
