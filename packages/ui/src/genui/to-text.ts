import { evaluate, toText, type Scope } from './expr';
import { t } from '../i18n';
import { splitGenUi, stripInline, type UiNode } from './parse';

/**
 * 把含 ChatGPT 生成式 UI 组件的内容转换为纯 Markdown（用于导出、复制到其他工具）。
 * 组件按“静态初始状态”展开为文字；示意图、动态图片等无法用文字表达的部分给出标注。
 */
export function contentToMarkdown(md: string, genui: boolean): string {
  if (!genui) return md;
  return splitGenUi(md)
    .map((s) => (s.kind === 'md' ? s.text.trim() : nodeToMarkdown(s.node, {}).trim()))
    .filter(Boolean)
    .join('\n\n');
}

const INLINE_TAGS = new Set(['text', 'caption', 'sup', 'sub', 'strong', 'em', 'code', 'icon']);

function nodesToMarkdown(nodes: UiNode[], scope: Scope, inline: boolean): string {
  const parts: string[] = [];
  let cur = scope;
  let run = '';
  const flush = () => {
    const t = run.replace(/^[ \t]+/gm, '').trim();
    if (t) parts.push(t);
    run = '';
  };
  for (const n of nodes) {
    if (n.t === 'text') run += n.v;
    else if (n.t === 'expr') run += toText(evaluate(n.src, cur));
    else if (n.t === 'state' || n.t === 'const') {
      const next: Scope = Object.create(cur);
      next[n.name] = evaluate(n.t === 'state' ? n.init : n.src, cur);
      cur = next;
    } else {
      flush();
      if (n.t === 'each') {
        const list = evaluate(n.list, cur);
        if (Array.isArray(list))
          list.slice(0, 500).forEach((item, i) => {
            const inner: Scope = Object.create(cur);
            if (/^[\w$]+$/.test(n.item)) inner[n.item] = item;
            if (n.index) inner[n.index] = i;
            const t = nodesToMarkdown(n.children, inner, inline);
            if (t) parts.push(t);
          });
      } else if (n.t === 'if') {
        const b = n.branches.find((x) => x.cond === null || evaluate(x.cond, cur));
        if (b) {
          const t = nodesToMarkdown(b.children, cur, inline);
          if (t) parts.push(t);
        }
      } else {
        const t = nodeToMarkdown(n, cur);
        if (t) parts.push(t);
      }
    }
  }
  flush();
  return parts.join(inline ? ' ' : '\n\n');
}

function nodeToMarkdown(n: UiNode, scope: Scope): string {
  if (n.t !== 'el') return nodesToMarkdown([n], scope, false);
  switch (n.tag) {
    case 'svg':
      return t('（示意图，请在分享页查看）');
    case 'AsyncImage':
      return t('（图片）');
    case 'WritingBlock':
      return stripInline(n.raw ?? '').trim();
    case 'divider':
      return '---';
    case 'title': {
      const t = nodesToMarkdown(n.children, scope, true);
      return t ? `**${t}**` : '';
    }
    case 'row':
      return nodesToMarkdown(n.children, scope, true);
    case 'button':
    case 'icon':
    case 'Cite':
    case 'FollowUp':
    case 'script':
    case 'style':
    case 'template':
      return '';
    default:
      return nodesToMarkdown(n.children, scope, INLINE_TAGS.has(n.tag));
  }
}
