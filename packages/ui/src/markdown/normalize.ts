/**
 * 渲染前的 Markdown 预处理（不改动存储的原文）。
 *
 * 公式分隔符：ChatGPT 原文使用 \( … \) 与 \[ … \]，remark-math 只认 $ … $ 与 $$ … $$，
 * 这里在代码块、行内代码之外做转换。
 */
const MATH_RE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]+`)|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)/g;

export function normalizeMathDelimiters(md: string): string {
  return md.replace(MATH_RE, (m, code: string | undefined, display: string | undefined, inline: string | undefined) => {
    if (code !== undefined) return code;
    if (display !== undefined) return `\n$$\n${display.trim()}\n$$\n`;
    if (inline !== undefined) return `$${inline.trim()}$`;
    return m;
  });
}
