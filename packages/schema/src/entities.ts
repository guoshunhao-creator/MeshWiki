/**
 * MeshWiki 逻辑数据模型（单一事实来源）。
 * 个人版映射到本地 IndexedDB；二期服务器端映射到 PostgreSQL，字段保持一致。
 * 依据：docs/产品需求分析与系统设计.md §4，docs/总体开发计划.md §2.5、§3.3。
 */

export const DEFAULT_WORKSPACE = 'personal';
export const LOCAL_OWNER = 'local_user';

export type Visibility = 'private' | 'shared' | 'public';

/** 同步元数据：所有可同步实体都带（§3.3 预埋） */
export interface SyncMeta {
  /** UUIDv7 */
  id: string;
  workspace_id: string;
  owner_id: string;
  visibility: Visibility;
  created_at: number;
  updated_at: number;
  /** 每次内容变化 +1，用于同步冲突检测 */
  version: number;
  /** 软删除墓碑；null 表示未删除 */
  deleted_at: number | null;
}

/** meshchat：MeshChat 群聊纪要（经分享链接或工作区进入知识库） */
export type Platform = 'chatgpt' | 'claude' | 'gemini' | 'deepseek' | 'github' | 'web' | 'meshchat';
export type SourceType = 'ai_chat' | 'web_clip';
export type CaptureMethod = 'api' | 'dom' | 'import';

/**
 * 知识的出处。自己采集的（AI 对话、网页摘录、导出包）为 self，具体方式见 source_type 与 last_capture_method；
 * 别人通过链接分享、由本人保存进来的为 share，记录分享链接与原始来源。
 */
export interface ShareOrigin {
  kind: 'share';
  share_id: string;
  share_url: string;
  /** 分享内容生成的时间（分享者发布或最近一次更新） */
  shared_at: number;
  /** 首次保存到本知识库的时间 */
  received_at: number;
  /** 分享者原会话 / 原网页的标题与地址（分享者可能隐藏地址） */
  original_title: string;
  original_url: string | null;
}
export type SourceOrigin = { kind: 'self' } | ShareOrigin;

/** 1. 来源：一个 AI 会话或一个网页 */
export interface SourceRecord extends SyncMeta {
  source_type: SourceType;
  platform: Platform;
  /** 平台会话 ID 或规范化 URL 哈希；与 platform 组成唯一键 */
  external_id: string;
  title: string;
  /** user：用户改过标题，重新采集时不再覆盖；没有此字段表示沿用平台的标题 */
  title_source?: 'user';
  /** 用户改过标题时，平台（或分享者）最近一次给出的标题，用于“恢复原标题” */
  captured_title?: string;
  source_url: string;
  /** 用户在平台上当前看到的分支末端 */
  current_leaf_unit_id: string | null;
  last_captured_at: number;
  last_capture_method: CaptureMethod;
  /** 出处；旧数据没有此字段，按 self 处理 */
  origin?: SourceOrigin;
}

/** 来源的出处（兼容没有 origin 字段的旧数据） */
export const originOf = (s: Pick<SourceRecord, 'origin'>): SourceOrigin => s.origin ?? { kind: 'self' };

export type UnitRole = 'user' | 'assistant' | 'web_excerpt' | 'system';
/** markdown+chatgpt-ui：含 ChatGPT 生成式 UI 组件语法，渲染/分享时需降级（M0 发现） */
export type ContentFormat = 'markdown' | 'markdown+chatgpt-ui';
/** replaced：平台已不再返回（如 Gemini 重新生成替换整轮），本地留存（M0 发现） */
export type PlatformStatus = 'live' | 'replaced';
export type AttemptOutcome = 'unknown' | 'excluded_attempt' | 'effective_solution';
export type ConfidenceStatus = 'unverified' | 'verified' | 'deprecated';
export type PriorityTier = 'P0' | 'P1' | 'P2' | 'P3' | 'P4';

/**
 * 2. 问答单元：一条用户提问，或一个完整回答。
 * 一个回答可能由多个平台节点合并而成（思考模型的工具调用、思考、正文、续写段），
 * 全部平台节点 ID 记录在 external_ids 中。树形关系（编辑/重新生成的分支）用 parent_unit_id 表达。
 */
export interface QAUnit extends SyncMeta {
  source_id: string;
  /** 单元在来源内的稳定键（用户提问 = 平台消息 ID；回答 = 首个正文段 ID），与 source_id 组成唯一键 */
  external_key: string;
  external_ids: string[];
  parent_unit_id: string | null;
  role: UnitRole;
  model_name: string | null;
  /** 网页摘录的作者（如 GitHub 楼层作者）；AI 对话为 null */
  author: string | null;
  content_md: string;
  content_format: ContentFormat;
  /** sha256(role + content)，用于幂等去重 */
  content_hash: string;
  platform_status: PlatformStatus;
  platform_created_at: number | null;
  cluster_id: string | null;
  attempt_outcome: AttemptOutcome;
  /** 结果标记的来源：auto 由后续追问自动判断；user 用户标记（自动判断不再覆盖）。旧数据无此字段 */
  outcome_source?: 'auto' | 'user';
  confidence_status: ConfidenceStatus;
  /** 价值预过滤结果（M3 计算），未计算时为 null */
  priority_tier: PriorityTier | null;
}

/**
 * 3. 知识组织：领域 → 主题 → 会话（2026-12-03 用户确认）。
 * - 主题类似标签：一组语义相近的会话，会话与主题多对多；领域同理，主题与领域多对多。
 * - 自动聚类只按高阈值、达到最少数量才成组（宁可不聚），用户手动加入 / 移出优先：
 *   用户移出的成员记为 excluded，自动聚类不再加回；用户加入的、改过的名称不被覆盖。
 */
export type OrgSource = 'auto' | 'user';

/** 主题 */
export interface KnowledgeTopic extends SyncMeta {
  name: string;
  /** auto：按特征词自动生成，聚类时随内容更新；user：用户改过，不再自动覆盖 */
  name_source: OrgSource;
  /** 自动提取的特征词 */
  keywords: string[];
  /** auto：自动聚类产生（失去全部成员且未被用户改动时自动清理）；user：用户新建 */
  created_by: OrgSource;
  /** 用户删除时的成员：自动聚类不再重建与之大体相同的分组 */
  rejected_members?: string[];
}

/** 领域（结构与主题相同，成员是主题） */
export interface KnowledgeDomain extends SyncMeta {
  name: string;
  name_source: OrgSource;
  keywords: string[];
  created_by: OrgSource;
  rejected_members?: string[];
}

/** 成员状态：in 在内；excluded 被用户移出（自动聚类不再加回） */
export type MemberState = 'in' | 'excluded';

/** 会话 ↔ 主题；id = `${topic_id}|${source_id}` */
export interface TopicMember {
  id: string;
  topic_id: string;
  source_id: string;
  added_by: OrgSource;
  state: MemberState;
  updated_at: number;
}

/** 主题 ↔ 领域；id = `${domain_id}|${topic_id}` */
export interface DomainMember {
  id: string;
  domain_id: string;
  topic_id: string;
  added_by: OrgSource;
  state: MemberState;
  updated_at: number;
}

/** 5. 跨会话上下文恢复包（M3，按需生成，不落库） */
export interface ContextPackage {
  cluster_id: string;
  topic_title: string;
  user_objective: string;
  environment_constraints: string[];
  excluded_attempts: Array<{ summary: string; source_unit_id: string }>;
  confirmed_conclusions: Array<{ summary: string; source_unit_id: string }>;
  open_questions: string[];
}

/** 6. 行为反馈事件 */
export type UsageEventType =
  | 'query_hit'
  | 'cluster_merge'
  | 'cluster_split'
  | 'context_inject'
  | 'share_export'
  | 'fork_import'
  | 'mark_verified';

export interface UsageEvent {
  id: string;
  event_type: UsageEventType;
  target_id: string;
  metadata?: Record<string, unknown>;
  created_at: number;
}

/**
 * 段落向量（语义检索）：检索单位为“一问”，长回答切成多段，每段一个向量。
 * 与单元分表存放；model 记录生成它的模型，换模型后按 model 区分并重算（§3.3）。
 */
export interface ChunkEmbedding {
  /** 段落 ID：<检索单位 ID>#<序号> */
  id: string;
  model: string;
  /** 检索单位 ID（该问提问单元的 ID；网页摘录为摘录单元 ID） */
  doc_id: string;
  source_id: string;
  /** 段落文本的哈希：内容变化时重算 */
  text_hash: string;
  dims: number;
  vector: Float32Array;
  created_at: number;
}

/** 原始接口数据：每个来源保留最近一次，解析规则升级后可重新归一化（M0 发现） */
export interface RawSnapshot {
  /** = source_id */
  id: string;
  platform: Platform;
  captured_at: number;
  normalizer_version: string;
  payload: unknown;
}

/** 本地变更日志：一期只写不传，二期同步直接消费（§3.3） */
export type SyncEntity = 'sources' | 'units' | 'topics' | 'domains' | 'topicMembers' | 'domainMembers';
export interface OutboxEntry {
  seq?: number;
  entity: SyncEntity;
  entity_id: string;
  op: 'upsert' | 'delete';
  version: number;
  created_at: number;
}

/** 采集日志：用于在侧边栏展示采集健康状况 */
export interface CaptureLogEntry {
  id?: number;
  at: number;
  platform: Platform;
  level: 'info' | 'warn' | 'error';
  message: string;
  url?: string;
}

/** 知识库导出（备份 / 迁移 / 检索评测）：只含未删除的来源与单元 */
export const BACKUP_SCHEMA = 'meshwiki.backup/1';
export interface KnowledgeBackup {
  schema: typeof BACKUP_SCHEMA;
  exported_at: number;
  sources: SourceRecord[];
  units: QAUnit[];
}
