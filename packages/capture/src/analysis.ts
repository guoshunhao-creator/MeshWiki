import type { MdStats, NConversation, NNode } from './types';

/** 统计 Markdown 中的代码块 / 公式 / 表格，用于比较不同采集方式的保真度 */
export function mdStats(md: string): MdStats {
  const s: MdStats = {
    chars: md.length,
    codeBlocks: 0,
    codeBlocksWithLang: 0,
    langs: [],
    latexInline: 0,
    latexDisplay: 0,
    tables: 0,
    privateUseChars: 0,
    uiBlocks: 0,
  };
  const prose: string[] = [];
  let fence: string | null = null;
  for (const line of md.split('\n')) {
    const m = line.match(/^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)/);
    const marker = m?.[1]?.[0] ?? null;
    const lang = m?.[2] ?? '';
    if (fence === null && marker) {
      fence = marker;
      s.codeBlocks++;
      if (lang) {
        s.codeBlocksWithLang++;
        s.langs.push(lang.toLowerCase());
      }
      continue;
    }
    if (fence !== null) {
      if (marker === fence && !lang) fence = null;
      continue;
    }
    prose.push(line);
    if (/^\s{0,3}<(box|card|svg|grid|row|template|caption|title|AsyncImage|WritingBlock|FollowUp)\b/.test(line) || /<Cite\b/.test(line)) s.uiBlocks++;
    if (/^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/.test(line)) s.tables++;
  }
  // 图片/链接地址（如 data:image/svg+xml 内嵌图）中的转义括号会被误判为公式，统计前剔除
  const text = prose.join('\n').replace(/!?\[[^\]]*\]\([^)\s]*(?:\\\)[^)\s]*)*\)/g, '').replace(/data:[^\s)]+/g, '');
  s.latexDisplay += (text.match(/\$\$[\s\S]+?\$\$/g) ?? []).length;
  s.latexDisplay += (text.match(/\\\[[\s\S]+?\\\]/g) ?? []).length;
  const noDisplay = text.replace(/\$\$[\s\S]+?\$\$/g, '').replace(/\\\[[\s\S]+?\\\]/g, '');
  s.latexInline += (noDisplay.match(/\\\([\s\S]+?\\\)/g) ?? []).length;
  s.latexInline += (noDisplay.match(/(?<![\\$\w])\$(?!\s)[^$\n]+?(?<!\s)\$(?![\w$])/g) ?? []).length;
  s.privateUseChars = (md.match(/[\uE000-\uF8FF]/g) ?? []).length;
  return s;
}

export function sumStats(list: MdStats[]): MdStats {
  const out = mdStats('');
  for (const s of list) {
    out.chars += s.chars;
    out.codeBlocks += s.codeBlocks;
    out.codeBlocksWithLang += s.codeBlocksWithLang;
    out.langs.push(...s.langs);
    out.latexInline += s.latexInline;
    out.latexDisplay += s.latexDisplay;
    out.tables += s.tables;
    out.privateUseChars += s.privateUseChars;
    out.uiBlocks += s.uiBlocks;
  }
  out.langs = [...new Set(out.langs)];
  return out;
}

/** 字符二元组 Dice 系数，忽略空白与标点，衡量 API 与 DOM 文本一致度 */
export function similarity(a: string, b: string): number {
  const norm = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const A = norm(a);
  const B = norm(b);
  if (A === B) return 1;
  if (A.length < 2 || B.length < 2) return 0;
  const grams = new Map<string, number>();
  for (let i = 0; i < A.length - 1; i++) {
    const g = A.slice(i, i + 2);
    grams.set(g, (grams.get(g) ?? 0) + 1);
  }
  let hit = 0;
  for (let i = 0; i < B.length - 1; i++) {
    const g = B.slice(i, i + 2);
    const n = grams.get(g) ?? 0;
    if (n > 0) {
      hit++;
      grams.set(g, n - 1);
    }
  }
  return (2 * hit) / (A.length - 1 + (B.length - 1));
}

/** 从当前叶子回溯到根，得到用户当前看到的那条分支 */
export function currentPath(conv: NConversation): NNode[] {
  const byId = new Map(conv.nodes.map((n) => [n.id, n]));
  let leaf = conv.currentLeafId ? byId.get(conv.currentLeafId) : undefined;
  if (!leaf) {
    // 无 current leaf 时取最晚创建的叶子
    const parents = new Set(conv.nodes.map((n) => n.parentId));
    const leaves = conv.nodes.filter((n) => !parents.has(n.id));
    leaf = leaves.sort((a, b) => (a.createTime ?? 0) - (b.createTime ?? 0)).at(-1);
  }
  const path: NNode[] = [];
  const seen = new Set<string>();
  while (leaf && !seen.has(leaf.id)) {
    seen.add(leaf.id);
    path.unshift(leaf);
    leaf = leaf.parentId ? byId.get(leaf.parentId) : undefined;
  }
  return path;
}

/** 用户可见的对话轮次；空内容的助手节点（思考模型调用工具前的占位）不计入 */
export const isVisibleTurn = (n: NNode) =>
  !n.hidden && (n.role === 'user' || (n.role === 'assistant' && n.contentMd.trim() !== ''));

/**
 * 用户实际看到的轮次：当前分支上的可见节点，并把续写段拼接到前一条助手回复
 * （ChatGPT 在界面上把 message_type=next 的段落与上一段合并显示）。
 */
export function visibleTurns(conv: NConversation): NNode[] {
  const out: NNode[] = [];
  for (const n of currentPath(conv)) {
    if (n.continuation) {
      const prev = out.at(-1);
      if (prev?.role === 'assistant') {
        out[out.length - 1] = { ...prev, contentMd: `${prev.contentMd}\n\n${n.contentMd}` };
        continue;
      }
    }
    if (isVisibleTurn(n) || n.continuation) out.push(n);
  }
  return out;
}

export function treeSummary(conv: NConversation) {
  const children = new Map<string, number>();
  for (const n of conv.nodes) if (n.parentId) children.set(n.parentId, (children.get(n.parentId) ?? 0) + 1);
  const branchPoints = [...children.values()].filter((c) => c > 1).length;
  const leaves = conv.nodes.filter((n) => !children.has(n.id)).length;
  const path = visibleTurns(conv);
  const contentTypes: Record<string, number> = {};
  for (const n of conv.nodes) for (const t of n.contentTypes) contentTypes[t] = (contentTypes[t] ?? 0) + 1;
  return {
    title: conv.title,
    nodes: conv.nodes.length,
    visibleNodes: conv.nodes.filter(isVisibleTurn).length,
    branchPoints,
    leaves,
    currentPathTurns: path.length,
    models: [...new Set(conv.nodes.map((n) => n.model).filter(Boolean))],
    contentTypes,
    stats: sumStats(path.map((n) => mdStats(n.contentMd))),
    warnings: conv.warnings,
  };
}
