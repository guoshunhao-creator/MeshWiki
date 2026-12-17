import type { Platform, QAUnit, SourceRecord } from '@meshwiki/schema';
import { contentToMarkdown } from '@meshwiki/ui/to-text';

/**
 * 检索单位：一问（提问 + 它的回答）；网页摘录每段一个。
 * 会话的每个分支上的提问都会成为检索单位（编辑过的提问也能搜到）。
 */
export interface SearchDoc {
  id: string;
  source_id: string;
  /** 组成这一问的单元（提问在前） */
  unit_ids: string[];
  source_title: string;
  platform: Platform;
  question: string;
  answer: string;
  /**
   * 原文（精确搜索用）：提问与该问下全部回答（含重新生成的各个版本）的 Markdown 原文，
   * 不做任何转换，避免精确搜索因格式处理而漏掉。
   */
  raw: string;
  created_at: number;
  received: boolean;
}

/** 一段用于向量化的文本 */
export interface Chunk {
  id: string;
  doc_id: string;
  text: string;
}

const alive = (u: QAUnit) => u.deleted_at === null && u.content_md.trim() !== '';

/** Markdown → 便于检索的纯文本：保留代码内容，去掉格式符号与链接地址 */
export function toPlain(md: string, genui = false): string {
  return contentToMarkdown(md, genui)
    .replace(/```[^\n]*\n/g, '\n')
    .replace(/```/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^[#>\s]*[-*+]?\s*/gm, '')
    // 下划线不去掉：代码标识符（TIME_WAIT、__init__）需保持原样，精确搜索与分词都依赖它
    .replace(/[*`|]+/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

export function buildDocs(sources: SourceRecord[], units: QAUnit[]): SearchDoc[] {
  const bySource = new Map<string, QAUnit[]>();
  for (const u of units) if (alive(u)) bySource.set(u.source_id, [...(bySource.get(u.source_id) ?? []), u]);
  const docs: SearchDoc[] = [];
  for (const s of sources) {
    if (s.deleted_at !== null) continue;
    const list = bySource.get(s.id) ?? [];
    const genui = (u: QAUnit) => u.role !== 'user' && (u.content_format !== 'markdown' || s.platform === 'chatgpt');
    const base = { source_id: s.id, source_title: s.title, platform: s.platform, received: s.origin?.kind === 'share' };
    const byId = new Map(list.map((u) => [u.id, u]));
    const childAnswers = new Map<string, QAUnit[]>();
    for (const u of list) {
      if (u.role === 'assistant' && u.parent_unit_id) childAnswers.set(u.parent_unit_id, [...(childAnswers.get(u.parent_unit_id) ?? []), u]);
    }
    for (const u of list) {
      if (u.role === 'web_excerpt') {
        docs.push({ ...base, id: u.id, unit_ids: [u.id], question: '', answer: toPlain(u.content_md), raw: u.content_md, created_at: u.created_at });
      } else if (u.role === 'user') {
        // 多个回答（重新生成）时取平台仍在的最新一个
        const answers = (childAnswers.get(u.id) ?? []).sort((a, b) => Number(b.platform_status === 'live') - Number(a.platform_status === 'live') || b.created_at - a.created_at);
        const a = answers[0];
        docs.push({
          ...base,
          id: u.id,
          unit_ids: a ? [u.id, a.id] : [u.id],
          question: toPlain(u.content_md),
          answer: a ? toPlain(a.content_md, genui(a)) : '',
          raw: [u.content_md, ...answers.map((x) => x.content_md)].join('\n'),
          created_at: u.platform_created_at ?? u.created_at,
        });
      } else if (u.role === 'assistant' && !(u.parent_unit_id && byId.get(u.parent_unit_id)?.role === 'user')) {
        // 没有提问的回答（如会话开头的系统消息之后）
        docs.push({ ...base, id: u.id, unit_ids: [u.id], question: '', answer: toPlain(u.content_md, genui(u)), raw: u.content_md, created_at: u.created_at });
      }
    }
  }
  return docs;
}

/**
 * 切段：每段 = 会话标题 + 提问（截断）+ 回答的一部分。
 * 提问放进每一段，让回答后半部分的段落也能对上“问的是什么”。
 */
export function chunkDoc(doc: SearchDoc, maxChars: number): Chunk[] {
  const head = [doc.source_title, doc.question.slice(0, 200)].filter(Boolean).join('\n');
  const room = Math.max(120, maxChars - head.length);
  const body = doc.answer;
  if (!body) return [{ id: `${doc.id}#0`, doc_id: doc.id, text: head }];
  const parts: string[] = [];
  const overlap = Math.floor(room * 0.15);
  for (let i = 0; i < body.length && parts.length < 40; i += room - overlap) parts.push(body.slice(i, i + room));
  return parts.map((p, i) => ({ id: `${doc.id}#${i}`, doc_id: doc.id, text: head ? `${head}\n${p}` : p }));
}

/** 段落文本哈希（FNV-1a 32 位 ×2，十六进制）：判断内容是否变化，需要重算向量 */
export function textHash(s: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x811c9dc5) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

/**
 * 结果摘要：在文本中找到第一个命中的搜索词，截取其前后内容；找不到时取开头。
 * 返回 [前文, 命中词, 后文]，界面据此高亮。
 */
export function makeSnippet(text: string, query: string, len = 110, exactTerms?: string[]): [string, string, string] {
  const flat = text.replace(/\s+/g, ' ').trim();
  const lower = flat.toLowerCase();
  const terms = exactTerms ?? query
    .toLowerCase()
    .split(/\s+/)
    .flatMap((t) => (t.length > 4 && /[㐀-鿿]/.test(t) ? [t, t.slice(0, 2), t.slice(-2)] : [t]))
    .filter((t) => t.length >= 2 || /[㐀-鿿]/.test(t));
  let at = -1;
  let hit = '';
  for (const t of terms) {
    const i = lower.indexOf(t);
    if (i >= 0 && (at < 0 || i < at)) {
      at = i;
      hit = flat.slice(i, i + t.length);
    }
  }
  if (at < 0) return [flat.slice(0, len) + (flat.length > len ? '…' : ''), '', ''];
  const start = Math.max(0, at - Math.floor(len / 3));
  const end = Math.min(flat.length, at + hit.length + len - (at - start));
  return [(start > 0 ? '…' : '') + flat.slice(start, at), hit, flat.slice(at + hit.length, end) + (end < flat.length ? '…' : '')];
}
