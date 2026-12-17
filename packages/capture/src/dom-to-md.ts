import { fromDom } from 'hast-util-from-dom';
import { toMdast, type Handle } from 'hast-util-to-mdast';
import { toText } from 'hast-util-to-text';
import { toMarkdown } from 'mdast-util-to-markdown';
import { gfmToMarkdown } from 'mdast-util-gfm';
import { mathToMarkdown } from 'mdast-util-math';
import type { Root as HastRoot } from 'hast';

const NOISE_SELECTOR = 'button, svg, style, script, noscript, textarea, input, [role="button"], .sr-only, .cdk-visually-hidden, [class*="visually-hidden"]';
const COPY_LABELS = /^(copy|copy code|copied|复制|复制代码|已复制|edit|编辑|run|运行)$/i;
const LANG_LABEL = /^[A-Za-z][\w+#.\- ]{0,19}$/;

export interface CleanResult {
  root: HTMLElement;
  warnings: string[];
}

/**
 * 在元素克隆上做预处理：公式还原为 LaTeX 源码、代码块规整为 <pre><code class="language-x">、去除 UI 噪音。
 * 原则：绝不用 innerText 粗暴提取。
 */
export function cleanClone(el: Element, dropAriaHidden = true): CleanResult {
  const warnings: string[] = [];
  const doc = el.ownerDocument;
  const root = el.cloneNode(true) as HTMLElement;

  // 0) 由 CSS white-space（pre-wrap / pre-line）呈现的换行：HTML 转换会把 \n 折叠成空格，
  //    这里对照原始元素的计算样式，在克隆里把这些换行替换为 <br>（克隆刚生成时结构与原元素一致）
  preserveCssLineBreaks(el, root);

  // 1) KaTeX：读取 annotation 中的原始 LaTeX
  const replaceMath = (node: Element, display: boolean) => {
    const tex = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
    if (tex == null) {
      warnings.push('katex-without-annotation');
      return;
    }
    const m = doc.createElement(display ? 'mw-math-display' : 'mw-math-inline');
    m.textContent = tex.trim();
    node.replaceWith(m);
  };
  root.querySelectorAll('.katex-display').forEach((n) => replaceMath(n, true));
  root.querySelectorAll('.katex').forEach((n) => replaceMath(n, false));

  // 1b) data-math 属性（Gemini 等）：直接携带 LaTeX 源码
  root.querySelectorAll('[data-math]').forEach((n) => {
    const display = n.classList.contains('math-block') || n.tagName === 'DIV';
    const m = doc.createElement(display ? 'mw-math-display' : 'mw-math-inline');
    m.textContent = (n.getAttribute('data-math') ?? '').trim();
    n.replaceWith(m);
  });

  // 2) MathJax v3：尝试 data-latex / 内嵌 annotation / assistive MathML
  root.querySelectorAll('mjx-container').forEach((n) => {
    const tex = n.getAttribute('data-latex') ?? n.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
    if (tex == null) {
      warnings.push('mathjax-without-source');
      return;
    }
    const m = doc.createElement(n.getAttribute('display') === 'true' ? 'mw-math-display' : 'mw-math-inline');
    m.textContent = tex.trim();
    n.replaceWith(m);
  });

  // 3) 代码块
  root.querySelectorAll('pre').forEach((pre) => {
    const { lang, labelEl } = detectLang(pre);
    const text = codeText(pre, warnings);
    const newPre = doc.createElement('pre');
    const code = doc.createElement('code');
    if (lang) code.className = `language-${lang}`;
    else warnings.push('code-without-lang');
    code.textContent = text.replace(/\n$/, '');
    newPre.appendChild(code);
    // 语言标签若位于 pre 外部的头部，一并删除，避免残留成正文
    if (labelEl && !pre.contains(labelEl)) labelEl.remove();
    pre.replaceWith(newPre);
  });

  // 4) 去除 UI 噪音；HTML 注释（Angular/Lit 等框架的 <!----> 占位）会被转成 Markdown 原样输出，必须删除
  root.querySelectorAll(NOISE_SELECTOR).forEach((n) => n.remove());
  const comments: Node[] = [];
  const walker = doc.createTreeWalker(root, 128 /* NodeFilter.SHOW_COMMENT */);
  for (let c = walker.nextNode(); c; c = walker.nextNode()) comments.push(c);
  comments.forEach((c) => c.parentNode?.removeChild(c));
  if (dropAriaHidden) root.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());

  return { root, warnings };
}

function preserveCssLineBreaks(orig: Element, clone: Element) {
  const view = orig.ownerDocument.defaultView;
  if (!view || !orig.isConnected) return;
  const SHOW_TEXT = 4;
  const wo = orig.ownerDocument.createTreeWalker(orig, SHOW_TEXT);
  const wc = clone.ownerDocument.createTreeWalker(clone, SHOW_TEXT);
  const targets: Text[] = [];
  for (let o = wo.nextNode(), c = wc.nextNode(); o && c; o = wo.nextNode(), c = wc.nextNode()) {
    const text = o.textContent ?? '';
    const parent = o.parentElement;
    if (!parent || !text.includes('\n') || parent.closest('pre, code')) continue;
    const ws = view.getComputedStyle(parent).whiteSpace;
    if (/^(pre-wrap|pre-line|break-spaces|pre)$/.test(ws)) targets.push(c as Text);
  }
  for (const t of targets) {
    const parts = (t.textContent ?? '').replace(/^\n+|\n+$/g, '').split('\n');
    const frag = t.ownerDocument.createDocumentFragment();
    parts.forEach((p, i) => {
      if (i) frag.appendChild(t.ownerDocument.createElement('br'));
      frag.appendChild(t.ownerDocument.createTextNode(p));
    });
    t.replaceWith(frag);
  }
}

function detectLang(pre: Element): { lang: string | null; labelEl: Element | null } {
  const code = pre.querySelector('code');
  const cls = [code?.className, pre.className].join(' ');
  const m = cls.match(/(?:language|lang)-([\w+#.-]+)/);
  if (m?.[1]) return { lang: m[1].toLowerCase(), labelEl: null };
  const dataLang = pre.getAttribute('data-language') ?? code?.getAttribute('data-language');
  if (dataLang) return { lang: dataLang.toLowerCase(), labelEl: null };

  // 头部标签：在 pre 内部或其外层 2 级容器中，找一个短的、不在代码区内的纯文本元素
  const scopes: Element[] = [pre];
  if (pre.parentElement) scopes.push(pre.parentElement);
  if (pre.parentElement?.parentElement) scopes.push(pre.parentElement.parentElement);
  const codeRegion = code ?? pre.querySelector('.cm-content');
  for (const scope of scopes) {
    for (const el of Array.from(scope.querySelectorAll('div, span, p'))) {
      if (codeRegion && (codeRegion.contains(el) || el.contains(codeRegion))) continue;
      if (el.children.length > 1) continue;
      const t = el.textContent?.trim() ?? '';
      if (t && LANG_LABEL.test(t) && !COPY_LABELS.test(t)) return { lang: t.toLowerCase().replace(/\s+/g, ''), labelEl: el };
    }
  }
  return { lang: null, labelEl: null };
}

function codeText(pre: Element, warnings: string[]): string {
  const cmLines = pre.querySelectorAll('.cm-line');
  if (cmLines.length) return Array.from(cmLines, (l) => l.textContent ?? '').join('\n');
  const code = pre.querySelector('code');
  if (code) return code.textContent ?? '';
  warnings.push('pre-without-code');
  // 无 code 元素时去掉头部按钮/标签再取文本
  const clone = pre.cloneNode(true) as Element;
  clone.querySelectorAll(NOISE_SELECTOR).forEach((n) => n.remove());
  return clone.textContent ?? '';
}

const mathHandle =
  (display: boolean): Handle =>
  (_state, node) =>
    ({ type: display ? 'math' : 'inlineMath', value: toText(node) }) as never;

export function hastToMarkdown(tree: HastRoot): string {
  const mdast = toMdast(tree, {
    handlers: { 'mw-math-inline': mathHandle(false), 'mw-math-display': mathHandle(true) },
  });
  return toMarkdown(mdast, {
    extensions: [gfmToMarkdown(), mathToMarkdown()],
    bullet: '-',
    fences: true,
    emphasis: '*',
  }).trim();
}

export function domToMarkdown(el: Element): { md: string; warnings: string[] } {
  const convert = (dropAriaHidden: boolean) => {
    const { root, warnings } = cleanClone(el, dropAriaHidden);
    return { md: hastToMarkdown({ type: 'root', children: [fromDom(root) as never] }), warnings };
  };
  const first = convert(true);
  // 部分站点（如 Gemini 用户提问）把可见文本标为 aria-hidden、另放一份读屏专用副本：
  // 去掉 aria-hidden 后若内容为空而原文有字，则保留 aria-hidden 重新转换
  if (!first.md && el.textContent?.trim()) {
    const second = convert(false);
    second.warnings.push('aria-hidden-fallback');
    return second;
  }
  return first;
}
