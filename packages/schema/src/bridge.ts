import type { ShareSnapshot } from './share';

/**
 * MeshChat ↔ MeshWiki 知识接口（单一事实来源）。两个模块只通过这个接口交换知识：
 * - MeshChat → MeshWiki：纪要、讨论片段沉淀到 MeshWiki（create / update / remove）；
 * - MeshWiki → MeshChat：检索授权范围内的知识作为 AI 的上下文（search / get / list，后续阶段接入）；
 * - 纠错：讨论中被否定的知识标记为“有争议 / 过期”（flag）。
 * 同进程部署时由服务器直接读写数据库实现；拆开部署时换成 HTTP 实现，接口不变。
 * 个人知识库在用户本地（扩展），服务器拿不到：只有本人主动投递的内容才会进入 MeshChat。
 */

/**
 * 知识所在范围：团队工作区；或 personal（个人知识库在扩展本地，服务器只能写进本人的收件箱 wiki_inbox，
 * 扩展登录后同步到本地，按 tags 归类；撤销时留下删除标记，扩展同步时删掉本地副本）
 */
export type KnowledgeScope = { kind: 'workspace'; id: string } | { kind: 'personal' };

export interface KnowledgeRef {
  system: 'meshwiki';
  scope: KnowledgeScope;
  id: string;
  version: number;
}

export type KnowledgeKind = 'chat-notes' | 'chat-excerpt' | 'conversation' | 'topic';

/** 来源：谁、从哪个系统产生的这条知识 */
export interface KnowledgeProvenance {
  system: 'meshchat' | 'meshwiki';
  group_id?: string;
  group_name?: string;
  notes_id?: string;
  from_seq?: number;
  to_seq?: number;
  authors: string[];
}

export interface KnowledgeItem {
  ref?: KnowledgeRef;
  kind: KnowledgeKind;
  title: string;
  /** 内容沿用分享快照格式（MeshWiki 的网页与扩展都能直接显示） */
  snapshot: ShareSnapshot;
  /** 来源方的稳定标识：同一标识再次 create 视为更新（如 chat-notes:<纪要 ID>） */
  local_key?: string;
  provenance: KnowledgeProvenance;
  /** 标签（MeshWiki 里的主题名）：存入个人知识库时扩展按它归类，如 MeshChat */
  tags?: string[];
  author?: string;
  updated_at?: number;
  /** 被标记的争议 / 过期原因 */
  flags?: { reason: string; at: number }[];
}

export interface KnowledgeHit {
  ref: KnowledgeRef;
  kind: KnowledgeKind | null;
  title: string;
  excerpt: string;
  updated_at: number;
}

/** 调用者身份（权限按 MeshWiki 的工作区成员关系检查） */
export interface KnowledgeActor {
  account_id: string;
}

export type BridgeErrorCode = 'forbidden' | 'not_found' | 'conflict' | 'plan_limit' | 'invalid';

export class BridgeError extends Error {
  constructor(
    message: string,
    readonly code: BridgeErrorCode,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export interface KnowledgeBridge {
  search(actor: KnowledgeActor, query: string, opts: { scopes: KnowledgeScope[]; limit?: number }): Promise<KnowledgeHit[]>;
  get(actor: KnowledgeActor, ref: Pick<KnowledgeRef, 'scope' | 'id'>): Promise<KnowledgeItem | null>;
  list(actor: KnowledgeActor, scope: KnowledgeScope, opts?: { kind?: KnowledgeKind; limit?: number }): Promise<KnowledgeHit[]>;
  create(actor: KnowledgeActor, scope: KnowledgeScope, item: KnowledgeItem): Promise<KnowledgeRef>;
  /** ifVersion 不一致时抛出 conflict */
  update(actor: KnowledgeActor, ref: KnowledgeRef, item: KnowledgeItem, ifVersion: number): Promise<KnowledgeRef>;
  remove(actor: KnowledgeActor, ref: Pick<KnowledgeRef, 'scope' | 'id'>): Promise<void>;
  flag(actor: KnowledgeActor, ref: Pick<KnowledgeRef, 'scope' | 'id'>, reason: string): Promise<void>;
}
