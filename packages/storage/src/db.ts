import Dexie, { type EntityTable } from 'dexie';
import type {
  CaptureLogEntry,
  ChunkEmbedding,
  DomainMember,
  KnowledgeDomain,
  KnowledgeTopic,
  OutboxEntry,
  QAUnit,
  RawSnapshot,
  SourceRecord,
  TopicMember,
  UsageEvent,
} from '@meshwiki/schema';

export const DB_NAME = 'meshwiki';

/**
 * 本地数据库（IndexedDB / Dexie）。
 * 索引说明：
 * - sources：[platform+external_id] 唯一，按平台会话 ID 去重
 * - units：[source_id+external_key] 唯一，按来源内稳定键去重
 */
export class MeshDB extends Dexie {
  sources!: EntityTable<SourceRecord, 'id'>;
  units!: EntityTable<QAUnit, 'id'>;
  topics!: EntityTable<KnowledgeTopic, 'id'>;
  domains!: EntityTable<KnowledgeDomain, 'id'>;
  topicMembers!: EntityTable<TopicMember, 'id'>;
  domainMembers!: EntityTable<DomainMember, 'id'>;
  chunkEmbeddings!: EntityTable<ChunkEmbedding, 'id'>;
  usageEvents!: EntityTable<UsageEvent, 'id'>;
  rawSnapshots!: EntityTable<RawSnapshot, 'id'>;
  outbox!: EntityTable<OutboxEntry, 'seq'>;
  captureLog!: EntityTable<CaptureLogEntry, 'id'>;

  constructor(name = DB_NAME) {
    super(name);
    this.version(1).stores({
      sources: 'id, &[platform+external_id], workspace_id, updated_at, last_captured_at',
      units: 'id, &[source_id+external_key], source_id, parent_unit_id, cluster_id, content_hash, updated_at',
      clusters: 'id, topic_id, workspace_id, last_active_at',
      topics: 'id, workspace_id, name',
      embeddings: 'unit_id, model',
      usageEvents: 'id, event_type, target_id, created_at',
      rawSnapshots: 'id, platform, captured_at',
      outbox: '++seq, entity, entity_id, created_at',
      captureLog: '++id, at, platform, level',
    });
    // v2：语义检索按“段”存向量（原 embeddings 表从未使用，直接删除）
    this.version(2).stores({
      embeddings: null,
      chunkEmbeddings: 'id, model, doc_id, source_id',
    });
    // v3：知识组织改为 领域 → 主题 → 会话（多对多）；原 clusters / topics 表从未使用，直接替换
    this.version(3).stores({
      clusters: null,
      topics: 'id, updated_at',
      domains: 'id, updated_at',
      topicMembers: 'id, topic_id, source_id',
      domainMembers: 'id, domain_id, topic_id',
    });
  }
}
