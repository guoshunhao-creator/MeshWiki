import type { AttemptOutcome, CaptureLogEntry, CapturedConversation, Platform, UpsertResult } from '@meshwiki/schema';
import type { OrgOp, SearchKind, SearchResult } from '@meshwiki/ui';
import type { SearchStatus } from './search-status';
import type { CaptureTrigger } from './settings';

/**
 * 扩展内类型化消息总线。
 * - 内容脚本 / 侧边栏 → 后台：call()；后台用 serve() 注册处理器。
 * - 后台是数据库的唯一写入方；侧边栏可直接只读查询同一个 IndexedDB。
 */
export interface BusSpec {
  'capture.submit': { req: { conversation: CapturedConversation; raw?: unknown; trigger: CaptureTrigger }; res: UpsertResult };
  'capture.log': { req: Omit<CaptureLogEntry, 'id'>; res: void };
  /** 上报一次接口采集结果，用于健康告警 */
  'capture.health': { req: { platform: Platform; ok: boolean; error?: string }; res: void };
  /** 导入官方导出包：分批提交，按消息 ID 去重，只补缺不覆盖 */
  'import.batch': { req: { conversations: CapturedConversation[] }; res: ImportBatchResult };
  /** 网页摘录脚本提交摘录 */
  'clip.submit': { req: { conversation: CapturedConversation }; res: UpsertResult };
  /** 侧边栏请求后台摘录指定标签页（需已获得该站点权限） */
  'clip.run': { req: { tabId: number; mode: 'selection' | 'page' }; res: void };
  /** 分享页“保存到我的知识库”：后台从分享服务器重新读取并校验后入库（不信任页面传来的内容） */
  'share.import': { req: { id: string; password?: string }; res: { source_id: string; created: boolean } };
  /** 判断分享是否为本人发布（本机分享记录，或服务器上属于本设备） */
  'share.owner': { req: { id: string }; res: { own: boolean; sourceId: string | null } };
  /** 同步个人收件箱（MeshChat 里“存入我的 MeshWiki”的纪要）到本地知识库 */
  'inbox.sync': { req: void; res: { added: number; removed: number } };
  /** 修改会话 / 网页的标题（重新采集不再覆盖）；null 恢复平台原来的标题 */
  'knowledge.renameSource': { req: { sourceId: string; title: string | null }; res: boolean };
  /** 知识库删除整个来源；AI 会话同时设为“不采集此对话”，避免下次自动采集回来 */
  'knowledge.deleteSource': { req: { sourceId: string }; res: { stoppedCapture: boolean } };
  /** 知识库删除若干问答单元（重新采集时不恢复） */
  'knowledge.deleteUnits': { req: { unitIds: string[] }; res: number };
  /** 分享页请求打开知识库中的某个来源 */
  'knowledge.open': { req: { sourceId: string }; res: void };
  /** 用户标记回答结果（已排除的尝试 / 有效方案 / unknown 取消） */
  'units.setOutcome': { req: { unitIds: string[]; outcome: AttemptOutcome }; res: number };
  /** 知识组织操作（新建 / 改名 / 删除主题或领域，加入 / 移出成员） */
  'org.run': { req: OrgOp; res: string | null };
  /** 搜索知识库（页面 → 后台；后台确保检索隐藏页已启动后转发） */
  'search.query': { req: { q: string; limit?: number; kind?: SearchKind }; res: SearchResult[] };
  /** 检索隐藏页处理的搜索（后台 → 隐藏页） */
  'offscreen.query': { req: { q: string; limit?: number; kind?: SearchKind }; res: SearchResult[] };
  /** 检索隐藏页上报索引进度（隐藏页 → 后台，后台写入存储供界面显示） */
  'search.progress': { req: SearchStatus; res: void };
  /** 让后台向标签页补注入内容脚本（页面里没有脚本时） */
  'tab.ensureScript': { req: { tabId: number; url?: string }; res: boolean };
}

/** 检索隐藏页处理的消息 */
export type OffscreenSpec = Pick<BusSpec, 'offscreen.query'>;

/** 后台 / 侧边栏 → 内容脚本的命令 */
export interface TabCommandSpec {
  'capture.now': { req: void; res: { ok: boolean; message: string } };
}

export interface ImportBatchResult {
  conversations: number;
  /** 被“不采集此对话”设置排除的对话数 */
  excluded: number;
  inserted: number;
  updated: number;
  unchanged: number;
}

type Envelope = { type: string; req: unknown };
type Reply<T> = { ok: true; res: T } | { ok: false; error: string };

export async function call<K extends keyof BusSpec>(type: K, req: BusSpec[K]['req']): Promise<BusSpec[K]['res']> {
  const r = (await browser.runtime.sendMessage({ type, req } satisfies Envelope)) as Reply<BusSpec[K]['res']> | undefined;
  if (!r) throw new Error(`后台无响应：${type}`);
  if (!r.ok) throw new Error(r.error);
  return r.res;
}

export async function callTab<K extends keyof TabCommandSpec>(tabId: number, type: K): Promise<TabCommandSpec[K]['res']> {
  const r = (await browser.tabs.sendMessage(tabId, { type, req: undefined } satisfies Envelope)) as Reply<TabCommandSpec[K]['res']> | undefined;
  if (!r) throw new Error('页面无响应');
  if (!r.ok) throw new Error(r.error);
  return r.res;
}

/** 约束：每个键对应一个 { req, res }（用映射类型而非 Record，接口无需索引签名） */
type Spec<S> = { [K in keyof S]: { req: unknown; res: unknown } };

type Handlers<S extends Spec<S>> = {
  [K in keyof S]: (req: S[K]['req'], sender: unknown) => Promise<S[K]['res']> | S[K]['res'];
};

/** 注册处理器；返回注销函数 */
export function serve<S extends Spec<S>>(handlers: Handlers<S>): () => void {
  const listener = (msg: unknown, sender: unknown, sendResponse: (r: Reply<unknown>) => void) => {
    const m = msg as Envelope | undefined;
    const h = m && (handlers as Record<string, (req: unknown, sender: unknown) => unknown>)[m.type];
    if (!h) return;
    Promise.resolve()
      .then(() => h(m.req, sender))
      .then(
        (res) => sendResponse({ ok: true, res }),
        (e) => sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) }),
      );
    return true;
  };
  browser.runtime.onMessage.addListener(listener as never);
  return () => browser.runtime.onMessage.removeListener(listener as never);
}
