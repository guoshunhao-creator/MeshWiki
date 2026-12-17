import { SHARE_SCHEMA, type ShareItem, type ShareSnapshot, type ShareSource } from '@meshwiki/schema';
import { docToMarkdown, snapshotDoc } from '@meshwiki/ui/export';

export const PLATFORM_NAME: Record<string, string> = { chatgpt: 'ChatGPT', gemini: 'Gemini', claude: 'Claude', deepseek: 'DeepSeek', github: 'GitHub', web: '网页' };

export interface BuildInput {
  title: string;
  note: string;
  /** 来源（会话 / 网页）；从主题分享时有多个 */
  sources: ShareSource[];
  /** 已按顺序勾选、已打码的内容；source_index 指向 sources（单个来源时可省略） */
  items: Array<Omit<ShareItem, 'source_index'> & { source_index?: number }>;
  now?: number;
}

export const TITLE_MAX = 200;
export const NOTE_MAX = 5000;

/** 生成分享快照（只在出站网关内调用：内容必须已经过勾选与打码） */
export function buildSnapshot(input: BuildInput): ShareSnapshot {
  const items = input.items.filter((i) => i.content_md.trim());
  if (!items.length) throw new Error('没有选中任何内容');
  // 只保留有选中内容的来源，并按出现顺序重新编号
  const used: number[] = [];
  for (const i of items) {
    const k = i.source_index ?? 0;
    if (!used.includes(k)) used.push(k);
  }
  const sources = used.map((k) => input.sources[k]).filter((s): s is ShareSource => !!s);
  if (sources.length !== used.length) throw new Error('来源下标无效');
  return {
    schema: SHARE_SCHEMA,
    title: (input.title.trim() || sources[0]?.title || '未命名分享').slice(0, TITLE_MAX),
    note_md: input.note.trim().slice(0, NOTE_MAX),
    sources,
    // 旧数据可能缺少 model_name / author 字段，统一为 null
    items: items.map((i) => ({ ...i, model_name: i.model_name ?? null, author: i.author ?? null, source_index: used.indexOf(i.source_index ?? 0) })),
    created_at: input.now ?? Date.now(),
  };
}

/** 校验用户填写的新标题：去掉首尾空白，长度 1–200；不合格返回 null */
export function parseTitle(x: unknown): string | null {
  const s = typeof x === 'string' ? x.trim() : '';
  return s && s.length <= TITLE_MAX ? s : null;
}

/** 只改标题，内容不变。单段对话的来源标题若与旧标题相同则一并修改，避免旧标题仍出现在“来源”中 */
export function renameSnapshot(snap: ShareSnapshot, title: string): ShareSnapshot {
  const only = snap.sources.length === 1 ? snap.sources[0] : undefined;
  const same = only?.source_type === 'ai_chat' && only.title === snap.title;
  return { ...snap, title, sources: same ? [{ ...only!, title }] : snap.sources };
}

/** 该条内容是否可能含 ChatGPT 生成式 UI 组件（旧数据的格式标记可能缺失，按平台兜底） */
export function itemHasGenUi(item: ShareItem, snap: ShareSnapshot): boolean {
  return item.content_format !== 'markdown' || (item.role === 'assistant' && snap.sources[item.source_index]?.platform === 'chatgpt');
}

/** 导出为标准 Markdown（兼容 Obsidian / Notion / GitHub）；接收者“复制为 Markdown”也用它。版式见 @meshwiki/ui 的 export-doc */
export function snapshotToMarkdown(snap: ShareSnapshot, opts: { link?: string } = {}): string {
  return docToMarkdown(snapshotDoc(snap, opts));
}
