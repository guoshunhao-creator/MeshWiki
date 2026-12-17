import { describe, expect, it } from 'vitest';
import { buildSnapshot, snapshotToMarkdown } from '../src/snapshot';

const source = { platform: 'chatgpt' as const, source_type: 'ai_chat' as const, title: 'Docker 网络', url: 'https://chatgpt.com/c/1', captured_at: 1 };

describe('snapshot', () => {
  it('生成快照：空内容过滤，标题兜底', () => {
    const s = buildSnapshot({
      title: '  ',
      note: '值得一看',
      sources: [source],
      items: [
        { role: 'user', content_md: '怎么配置？', content_format: 'markdown', model_name: null, author: null },
        { role: 'assistant', content_md: '   ', content_format: 'markdown', model_name: null, author: null },
      ],
      now: 5,
    });
    expect(s).toMatchObject({ schema: 'meshwiki.share/1', title: 'Docker 网络', note_md: '值得一看', created_at: 5 });
    expect(s.items).toHaveLength(1);
    expect(() => buildSnapshot({ title: 'x', note: '', sources: [source], items: [] })).toThrow();
  });

  it('导出 Markdown：说明为引用块，ChatGPT 组件转为文字', () => {
    const s = buildSnapshot({
      title: '标题',
      note: '第一行\n第二行',
      sources: [source],
      items: [
        { role: 'user', content_md: '问题', content_format: 'markdown', model_name: null, author: null },
        { role: 'assistant', content_md: '回答\n\n<box padding={2}>卡片内容</box>', content_format: 'markdown', model_name: 'gpt-5', author: null },
      ],
    });
    const md = snapshotToMarkdown(s);
    expect(md).toContain('# 标题');
    expect(md).toContain('> 第一行\n> 第二行');
    expect(md).toContain('来源：ChatGPT · [Docker 网络](https://chatgpt.com/c/1)');
    expect(md).toContain('\n### 回答 · gpt-5\n');
    expect(md).toContain('卡片内容');
    expect(md).not.toContain('<box');
  });

  it('多个来源：只保留有内容的来源并重新编号；Markdown 按来源分段', () => {
    const src2 = { ...source, title: '第二段对话', platform: 'gemini' as const };
    const src3 = { ...source, title: '没选内容' };
    const s = buildSnapshot({
      title: '主题分享',
      note: '',
      sources: [source, src3, src2],
      items: [
        { role: 'user', content_md: '问一', content_format: 'markdown', model_name: null, author: null, source_index: 0 },
        { role: 'user', content_md: '问二', content_format: 'markdown', model_name: null, author: null, source_index: 2 },
      ],
    });
    expect(s.sources.map((x) => x.title)).toEqual([source.title, '第二段对话']);
    expect(s.items.map((i) => i.source_index)).toEqual([0, 1]);
    const md = snapshotToMarkdown(s);
    expect(md).toContain('\n## 对话 2：第二段对话（Gemini）\n');
    expect(md).toContain('\n### 提问：问二\n');
  });
});
