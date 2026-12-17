import type { ShareSnapshot, UnitRole } from '@meshwiki/schema';
import { contentToMarkdown } from './genui/to-text';
import { t } from './i18n';
import { PLATFORM_LABEL } from './labels';
import { normalizeMathDelimiters } from './markdown/normalize';

/**
 * 导出文档：“复制为 Markdown”与“导出 PDF”共用同一份结构，保证两种格式的层级一致。
 * 层级：标题（1 级）→ [多段对话时的对话（2 级）] → 提问 → 回答 → 回答正文里的标题（依次下移）。
 * 本文件不能依赖 React（服务器经 @meshwiki/share 引用）。
 */
export interface ExportDoc {
  title: string;
  /** 来源、对话时间等；link 为可点击的链接 */
  meta: Array<{ label: string; text?: string; link?: { text: string; url: string } }>;
  /** 分享者说明（Markdown） */
  note?: string;
  /** 一般只有一段；从主题分享时每个会话一段，带标题 */
  sections: Array<{ title?: string; url?: string | null; items: ExportItem[] }>;
  /** 页脚链接（分享地址） */
  link?: string;
}

export interface ExportItem {
  role: UnitRole;
  content_md: string;
  /** 是否含 ChatGPT 生成式 UI 组件 */
  genui: boolean;
  /** 模型名 / 摘录作者 */
  detail?: string | null;
  /** 原始对话时间（已格式化） */
  time?: string;
}

/** 分享快照 → 导出文档 */
export function snapshotDoc(snap: ShareSnapshot, opts: { link?: string } = {}): ExportDoc {
  const multi = snap.sources.length > 1;
  const src = snap.sources[0];
  const items = (index?: number): ExportItem[] =>
    snap.items
      .filter((i) => index === undefined || i.source_index === index)
      .map((i) => ({
        role: i.role,
        content_md: i.content_md,
        genui: i.content_format !== 'markdown' || (i.role === 'assistant' && snap.sources[i.source_index]?.platform === 'chatgpt'),
        detail: i.role === 'user' ? null : i.role === 'web_excerpt' ? i.author : i.model_name,
      }));
  return {
    title: snap.title,
    meta: multi
      ? [{ label: t('来源'), text: t`${snap.sources.length} 段对话` }]
      : src
        ? [
            {
              label: t('来源'),
              // 没有链接且来源标题与文档标题相同时不重复写
              text: !src.url && src.title && src.title !== snap.title ? `${PLATFORM_LABEL[src.platform]} ·「${src.title}」` : PLATFORM_LABEL[src.platform],
              link: src.url ? { text: src.title || t('原文'), url: src.url } : undefined,
            },
          ]
        : [],
    note: snap.note_md,
    sections: multi ? snap.sources.map((s, i) => ({ title: t`对话 ${i + 1}：${s.title || t('未命名')}（${PLATFORM_LABEL[s.platform]}）`, url: s.url, items: items(i) })) : [{ items: items() }],
    link: opts.link,
  };
}

/** 一条内容在文档中的位置：标题级别、序号（同一段里只有一问时不编号） */
export interface PlacedItem extends ExportItem {
  level: number;
  label: string;
}

/**
 * 给一段里的每条内容定级别：提问（和摘录）在 base 级，回答比它低一级；
 * 前面没有提问的回答与提问同级，避免跳级。
 */
export function placeItems(items: ExportItem[], base: number): PlacedItem[] {
  const total = { user: 0, web_excerpt: 0 };
  for (const it of items) if (it.role === 'user' || it.role === 'web_excerpt') total[it.role]++;
  const seen = { user: 0, web_excerpt: 0 };
  return items.map((it) => {
    const { role } = it;
    const name = role === 'user' ? t('提问') : role === 'web_excerpt' ? t('摘录') : role === 'system' ? t('系统') : t('回答');
    if (role === 'user' || role === 'web_excerpt') {
      const n = ++seen[role];
      return { ...it, level: base, label: total[role] > 1 ? `${name} ${n}` : name };
    }
    return { ...it, level: seen.user ? base + 1 : base, label: name };
  });
}

/** 导出为标准 Markdown（兼容 Obsidian / Notion / GitHub） */
export function docToMarkdown(doc: ExportDoc): string {
  const out: string[] = [`# ${headingText(doc.title || t('未命名'))}`];
  const colon = t('：');
  const meta = doc.meta.map((m) => `- ${m.label}${colon}${[m.text, m.link ? `[${m.link.text.replace(/([[\]\\])/g, '\\$1')}](${m.link.url})` : ''].filter(Boolean).join(' · ')}`);
  if (meta.length) out.push(meta.join('\n'));
  if (doc.note?.trim()) out.push(quote(`**${t('分享者说明')}**\n\n${shiftHeadings(doc.note.trim(), 7)}`));
  for (const sec of doc.sections) {
    if (sec.title) {
      out.push('---', `## ${headingText(sec.title)}`);
      if (sec.url) out.push(`[${t('原文')}](${sec.url})`);
    }
    placeItems(sec.items, sec.title ? 3 : 2).forEach((it, i) => {
      const h = '#'.repeat(it.level);
      const time = it.time ? `*${it.time}*` : '';
      // 每一问（组）之间加分隔线；问与答之间不加，靠标题级别区分
      if (it.role === 'user' ? i > 0 || !sec.title : i === 0 && !sec.title) out.push('---');
      if (it.role === 'user') {
        const q = questionTitle(it.content_md);
        out.push(`${h} ${it.label}${colon}${headingText(q.text)}`);
        if (time) out.push(time);
        // 标题已是完整提问时不再重复
        if (!q.whole) out.push(quote(literal(it.content_md.trim())));
        return;
      }
      out.push(`${h} ${it.label}${it.detail ? ` · ${headingText(it.detail)}` : ''}`);
      if (time) out.push(time);
      // 公式统一用 $ 与 $$（ChatGPT 等的 \( \) 写法多数笔记软件不认）
      out.push(shiftHeadings(normalizeMathDelimiters(contentToMarkdown(it.content_md, it.genui)).trim(), it.level + 1));
    });
  }
  out.push('---', doc.link ? t`由 [MeshWiki](${doc.link}) 整理` : t('由 MeshWiki 整理'));
  return out.join('\n\n') + '\n';
}

const TITLE_CHARS = 60;

/** 提问的标题文字：一行且不长时就是提问全文（whole），否则取第一行有内容的文字截断 */
export function questionTitle(md: string): { text: string; whole: boolean } {
  const lines = md.trim().split('\n');
  const isFence = (l: string) => /^\s*(`{3,}|~{3,})/.test(l);
  const first = (lines.find((l) => /[\p{L}\p{N}]/u.test(l) && !isFence(l)) ?? lines[0] ?? '').replace(/^\s*(?:#{1,6}|>|[-*+])\s+/, '').trim();
  const chars = [...first];
  if (lines.length === 1 && chars.length <= TITLE_CHARS) return { text: first, whole: true };
  return { text: chars.length > TITLE_CHARS ? `${chars.slice(0, TITLE_CHARS).join('')}…` : `${first.replace(/[：:，,。.…]+$/, '')}…`, whole: false };
}

/** 标题里的文字：合并空白；行内代码之外的 < 和 * 转义，避免被当成标签或强调 */
const headingText = (s: string) =>
  s
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(`[^`]+`)|([<*])/g, (_m, code: string | undefined, c: string) => code ?? `\\${c}`);

const quote = (s: string) =>
  s
    .split('\n')
    .map((l) => (l ? `> ${l}` : '>'))
    .join('\n');

/** 围栏代码块跟踪：逐行调用，返回该行是否属于代码块（含起止行） */
function fenceTracker() {
  let open: { mark: string; quoted: boolean; indent: string; bare: boolean } | null = null;
  const inCode = (line: string): boolean => {
    const prefix = /^(?:\s*(?:>|(?:[-*+]|\d+[.)])(?=\s)))*\s*/.exec(line)![0];
    const body = line.slice(prefix.length);
    const quoted = prefix.includes('>');
    // 引用结束时，引用里没闭合的代码块也随之结束
    if (open?.quoted && !quoted) open = null;
    if (open) {
      const m = /^(`{3,}|~{3,})\s*$/.exec(body);
      if (m && m[1]![0] === open.mark[0] && m[1]!.length >= open.mark.length) open = null;
      return true;
    }
    const m = /^(`{3,})[^`]*$|^(~{3,})/.exec(body);
    if (!m) return false;
    open = { mark: (m[1] ?? m[2])!, quoted, indent: prefix, bare: !prefix.trim() };
    return true;
  };
  /** 内容结束时仍未闭合的代码块所需的闭合行，避免吞掉后面的内容 */
  const closing = () => (open?.bare ? open.indent + open.mark : null);
  return { inCode, closing };
}

/**
 * 把正文里的标题整体下移，最高的一级变成 base 级，其余按原有先后依次排列（跳级的补齐）；
 * 超过 6 级的改为加粗文字。代码块里的 # 不受影响；下划线式标题（=== / ---）转成 # 形式。
 */
export function shiftHeadings(md: string, base: number): string {
  const lines = md.split('\n');
  const fence = fenceTracker();
  const heads: Array<{ i: number; prefix: string; level: number; text: string; under?: boolean }> = [];
  /** 上一行是普通段落文字时，其所在段落的行数；否则为 0 */
  let para = 0;
  lines.forEach((line, i) => {
    if (fence.inCode(line)) return void (para = 0);
    const m = /^((?: {0,3}(?:>|(?:[-*+]|\d+[.)])(?= )))* {0,3})(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (m) {
      heads.push({ i, prefix: m[1]!, level: m[2]!.length, text: m[3] ?? '' });
      return void (para = 0);
    }
    const u = /^ {0,3}(=+|-+)[ \t]*$/.exec(line);
    if (u && para === 1) {
      heads.push({ i: i - 1, prefix: '', level: u[1]![0] === '=' ? 1 : 2, text: lines[i - 1]!.trim(), under: true });
      return void (para = 0);
    }
    // 紧跟在多行段落后的横线：本意是分隔线，补空行，避免整段变成标题
    if (u && para > 1) {
      lines[i] = `\n${line}`;
      return void (para = 0);
    }
    const plain = line.trim() && !/^(?: {4,}|\t)/.test(line) && !/^\s*(?:>|[-*+]\s|\d+[.)]\s|\|)/.test(line);
    para = plain ? para + 1 : line.trim() ? -1000 : 0;
  });
  const ranks = [...new Set(heads.map((h) => h.level))].sort((a, b) => a - b);
  const drop = new Set<number>();
  for (const h of heads) {
    const level = base + ranks.indexOf(h.level);
    if (h.under) drop.add(h.i + 1);
    if (level <= 6) lines[h.i] = `${h.prefix}${'#'.repeat(level)} ${h.text}`.trimEnd();
    else {
      const text = h.text.replace(/\*\*/g, '').trim();
      // 标题后面可以直接跟正文，改成加粗后要各自成段
      const gap = h.prefix.trim() ? '' : '\n';
      lines[h.i] = text ? `${gap}${h.prefix}**${text}**${gap}` : '';
    }
  }
  const closing = fence.closing();
  if (closing) lines.push(closing);
  return lines
    .filter((_, i) => !drop.has(i))
    .join('\n')
    .trim();
}

/** 提问按原样显示（平台也不把提问当 Markdown 排版）：# 和横线转义，换行保留；代码块照常 */
function literal(md: string): string {
  const fence = fenceTracker();
  const lines = md.split('\n');
  const out = lines.map((line, i) => {
    if (fence.inCode(line)) return line;
    const s = line.replace(/^(\s*)(#{1,6}(?=\s|$)|=+\s*$|-{2,}\s*$)/, '$1\\$2').trimEnd();
    return s && lines[i + 1]?.trim() ? `${s}  ` : s;
  });
  const closing = fence.closing();
  if (closing) out.push(closing);
  return out.join('\n');
}
