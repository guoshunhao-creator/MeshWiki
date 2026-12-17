import { memo, useMemo } from 'react';
import 'katex/dist/katex.min.css';
import './markdown.css';
import { GenUiBlock } from '../genui/GenUi';
import { splitGenUi, type Segment } from '../genui/parse';
import { MarkdownBody } from './MarkdownBody';

/**
 * 正文渲染（知识库、云端网页、分享页共用）。
 * genui：内容可能含 ChatGPT 生成式 UI 组件（卡片、示意图等），按组件还原；否则按纯 Markdown 渲染。
 */
export const Markdown = memo(function Markdown({ source, genui = false }: { source: string; genui?: boolean }) {
  const segments = useMemo<Segment[]>(() => (genui ? splitGenUi(source) : [{ kind: 'md', text: source }]), [source, genui]);
  return (
    <div className="mw-md">
      {segments.map((seg, i) => (seg.kind === 'md' ? <MarkdownBody key={i} source={seg.text} /> : <GenUiBlock key={i} node={seg.node} raw={seg.raw} />))}
    </div>
  );
});
