import { memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import type { Element, ElementContent } from 'hast';
import { CodeBlock } from './CodeBlock';
import { normalizeMathDelimiters } from './normalize';

function textOf(nodes: ElementContent[]): string {
  return nodes.map((n) => (n.type === 'text' ? n.value : n.type === 'element' ? textOf(n.children) : '')).join('');
}

const components: Components = {
  a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer noopener" />,
  img: ({ node: _node, ...props }) => <img {...props} loading="lazy" referrerPolicy="no-referrer" />,
  // 代码块整体由 CodeBlock 渲染（行内代码走默认的 code）
  pre: ({ node }) => {
    const code = node?.children.find((c): c is Element => c.type === 'element' && c.tagName === 'code');
    const cls = code?.properties?.className;
    const lang = (Array.isArray(cls) ? cls.map(String) : []).find((c) => c.startsWith('language-'))?.slice('language-'.length) ?? '';
    return <CodeBlock code={code ? textOf(code.children).replace(/\n$/, '') : ''} lang={lang} />;
  },
  table: ({ node: _node, ...props }) => (
    <div className="mw-table-wrap">
      <table {...props} />
    </div>
  ),
};

/**
 * 纯 Markdown 渲染（不含外层容器）。
 * 安全：不启用原始 HTML（HTML 标签按文字显示），链接经 react-markdown 默认的地址过滤。
 * inline：去掉段落包裹，用于组件内的短文字。
 */
export const MarkdownBody = memo(function MarkdownBody({ source, inline = false }: { source: string; inline?: boolean }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]} components={inline ? inlineComponents : components}>
      {normalizeMathDelimiters(source)}
    </ReactMarkdown>
  );
});

const inlineComponents: Components = { ...components, p: ({ children }) => <>{children}</> };
