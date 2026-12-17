/**
 * 搜索词处理（知识库、侧边栏、检索引擎共用）。
 */

/**
 * 精确搜索词：空格分隔，引号内为整体短语，统一小写。
 * 例：git "log --oneline" → ['git', 'log --oneline']
 */
export function parseExactTerms(q: string): string[] {
  const out: string[] = [];
  for (const m of q.matchAll(/"([^"]+)"|“([^”]+)”|(\S+)/g)) {
    const t = (m[1] ?? m[2] ?? m[3] ?? '').trim().toLowerCase();
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

/** 语义搜索时不值得高亮的常见虚词 */
const STOP = new Set(
  '的 了 是 在 和 与 或 吗 呢 吧 啊 也 就 都 还 又 很 把 被 让 给 对 从 到 为 以 及 等 一个 这个 那个 什么 怎么 怎样 如何 为什么 哪些 哪个 是否 可以 能不能 能否 有没有 一下 一些 时候 the a an of to in on for and or is are be how what why which with'.split(' '),
);
const CJK = /[㐀-鿿]/;

/**
 * 用于在原文中高亮的词：精确搜索为原样搜索词；语义搜索为查询中的实词（中文两字以上、英文 / 代码两字符以上）。
 * 语义搜索命中的内容未必包含这些词，高亮只是辅助定位。按长度从长到短排列。
 */
export function highlightTerms(q: string, kind: 'semantic' | 'exact'): string[] {
  if (kind === 'exact') return parseExactTerms(q).sort((a, b) => b.length - a.length);
  const seg = new Intl.Segmenter('zh', { granularity: 'word' });
  const out = new Set<string>();
  for (const { segment, isWordLike } of seg.segment(q)) {
    const w = segment.trim().toLowerCase();
    if (!isWordLike || STOP.has(w)) continue;
    if (CJK.test(w) ? w.length >= 2 : w.length >= 2) out.add(w);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

const WORD = /[a-z0-9_]/i;

/**
 * 在（已小写的）文本中查找搜索词的位置。
 * 英文 / 数字开头或结尾的词按整词匹配：搜 git 不匹配 GitHub、.gitignore；中文按字面包含匹配（中文没有词边界）。
 * 精确搜索与正文高亮共用，保证“搜到的”和“标出的”一致。
 */
export function findTerm(text: string, term: string, from = 0): number {
  const head = WORD.test(term[0] ?? '');
  const tail = WORD.test(term[term.length - 1] ?? '');
  for (let i = text.indexOf(term, from); i >= 0; i = text.indexOf(term, i + 1)) {
    if (head && i > 0 && WORD.test(text[i - 1]!)) continue;
    const end = i + term.length;
    if (tail && end < text.length && WORD.test(text[end]!)) continue;
    return i;
  }
  return -1;
}

/** 搜索词出现次数（规则同 findTerm） */
export function countTerm(text: string, term: string): number {
  let n = 0;
  for (let i = findTerm(text, term); i >= 0; i = findTerm(text, term, i + term.length)) n++;
  return n;
}
