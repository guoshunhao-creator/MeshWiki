import { createContext, useContext, useEffect, useState, type DependencyList, type ReactNode } from 'react';
import type { AttemptOutcome, DomainMember, KnowledgeDomain, KnowledgeTopic, QAUnit, SourceRecord, TopicMember } from '@meshwiki/schema';

/**
 * 知识库数据来源。界面只依赖这个接口：
 * - 本地实现（扩展知识库页面）：直接读本地数据库，数据变化时自动刷新；
 * - 远程实现（云端网页，M3 起）：调服务器接口。
 * 写操作：本地实现经消息总线交给后台；不支持的实现（如只读的远程页面）不提供，界面相应隐藏按钮。
 */
export interface KnowledgeStore {
  readonly mode: 'local' | 'remote';
  listSources(): Promise<SourceRecord[]>;
  getSource(id: string): Promise<SourceRecord | undefined>;
  getUnits(sourceId: string): Promise<QAUnit[]>;
  /** 每个来源的提问数（网页为摘录段数） */
  unitCounts(): Promise<Map<string, number>>;
  /** 标记回答结果（用户）；unknown 为取消标记 */
  setOutcome?(unitIds: string[], outcome: AttemptOutcome): Promise<number>;
  /** 知识组织（领域 → 主题 → 会话）；不支持时界面不显示 */
  orgSnapshot?(): Promise<OrgSnapshot>;
  /** 执行组织操作；create 返回新建的 ID */
  orgRun?(op: OrgOp): Promise<string | null>;
  /** 全文 + 语义搜索；不支持时界面退回按标题筛选 */
  search?(q: string, limit?: number, kind?: SearchKind): Promise<SearchResult[]>;
  /** 修改来源标题；null 恢复平台原来的标题 */
  renameSource?(id: string, title: string | null): Promise<unknown>;
  /** 删除整个来源；stoppedCapture 表示同时设为了“不采集此对话” */
  deleteSource?(id: string): Promise<{ stoppedCapture: boolean }>;
  /** 删除若干问答单元，返回删除数量 */
  deleteUnits?(ids: string[]): Promise<number>;
  /** 订阅一个查询：本地实现在数据变化时重新执行；远程实现执行一次。返回取消订阅函数 */
  live<T>(query: () => Promise<T>, onValue: (value: T) => void, onError?: (e: unknown) => void): () => void;
}

/** semantic：理解意思（全文 + 语义混合）；exact：原文逐字包含搜索词 */
export type SearchKind = 'semantic' | 'exact';

/** 搜索结果：定位到具体某一问 */
export interface SearchResult {
  source_id: string;
  /** 检索单位 ID（该问的提问单元；网页摘录为摘录单元） */
  doc_id: string;
  unit_ids: string[];
  source_title: string;
  platform: SourceRecord['platform'];
  /** 是否为收到的分享 */
  received: boolean;
  question: string;
  /** 摘要：[前文, 命中词, 后文] */
  snippet: [string, string, string];
  score: number;
}

/** 知识组织的当前状态（领域、主题及多对多成员关系） */
export interface OrgSnapshot {
  topics: KnowledgeTopic[];
  domains: KnowledgeDomain[];
  topicMembers: TopicMember[];
  domainMembers: DomainMember[];
}

/** 组织操作：level=topic 时成员是会话，level=domain 时成员是主题 */
export type OrgOp =
  | { level: 'topic' | 'domain'; op: 'create'; name: string }
  | { level: 'topic' | 'domain'; op: 'rename'; id: string; name: string }
  | { level: 'topic' | 'domain'; op: 'remove'; id: string }
  | { level: 'topic' | 'domain'; op: 'add' | 'exclude'; id: string; member: string };

const StoreContext = createContext<KnowledgeStore | null>(null);

export function StoreProvider({ store, children }: { store: KnowledgeStore; children: ReactNode }) {
  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}

export function useStore(): KnowledgeStore {
  const s = useContext(StoreContext);
  if (!s) throw new Error('缺少 StoreProvider');
  return s;
}

/** 订阅查询结果；加载中为 undefined */
export function useLive<T>(query: (store: KnowledgeStore) => Promise<T>, deps: DependencyList): T | undefined {
  const store = useStore();
  const [value, setValue] = useState<T | undefined>(undefined);
  useEffect(() => {
    setValue(undefined);
    return store.live(
      () => query(store),
      (v) => setValue(() => v),
      (e) => console.error('[MeshWiki] 查询失败', e),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, ...deps]);
  return value;
}
