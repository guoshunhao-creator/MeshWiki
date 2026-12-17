/**
 * 中英混合分词（全文检索用）：
 * - 中文按词切分（浏览器与 Node 内置的 Intl.Segmenter，词典来自 ICU），并补充相邻两字组合，提高召回；
 * - 英文转小写；代码标识符（TIME_WAIT、getUserName、a.b.c）同时保留整体与拆开的部分。
 */
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const CJK = /[㐀-鿿豈-﫿]/;

export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const { segment, isWordLike } of segmenter.segment(text)) {
    if (!isWordLike) continue;
    const w = segment.toLowerCase();
    if (CJK.test(w)) {
      out.push(w);
      if (w.length > 2) for (let i = 0; i + 1 < w.length; i++) out.push(w.slice(i, i + 2));
      continue;
    }
    out.push(w);
    const parts = segment
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .split(/[\s_.\-/:]+/)
      .map((x) => x.toLowerCase())
      .filter((x) => x && x !== w);
    if (parts.length > 1) out.push(...parts);
  }
  return out;
}
