import { describe, expect, it } from 'vitest';
import { docToMarkdown, questionTitle, shiftHeadings, type ExportItem } from '../src/export-doc';

const item = (role: ExportItem['role'], content_md: string, extra: Partial<ExportItem> = {}): ExportItem => ({ role, content_md, genui: false, ...extra });

describe('导出 Markdown', () => {
  it('层级：标题 → 提问 → 回答 → 回答里的标题依次下移', () => {
    const md = docToMarkdown({
      title: '端口占用',
      meta: [{ label: '来源', text: 'Gemini', link: { text: '原[对话]', url: 'https://x.test/1' } }],
      note: '# 值得看',
      sections: [
        {
          items: [
            item('user', '为什么端口还被占用？', { time: '2026-12-05 09:05' }),
            item('assistant', '# 原因\n\n正文\n\n### 细节\n\n```bash\n# 注释\n```', { detail: 'gemini-3' }),
            item('user', '第一行\n# 不是标题\n\n---\n最后'),
            item('assistant', '等待 \\(2t\\)'),
          ],
        },
      ],
      link: 'https://x.test/s/1',
    });
    expect(md).toBe(
      [
        '# 端口占用',
        '- 来源：Gemini · [原\\[对话\\]](https://x.test/1)',
        '> **分享者说明**\n>\n> **值得看**',
        '---',
        '## 提问 1：为什么端口还被占用？',
        '*2026-12-05 09:05*',
        '### 回答 · gemini-3',
        '#### 原因',
        '正文',
        '##### 细节',
        '```bash\n# 注释\n```',
        '---',
        '## 提问 2：第一行…',
        '> 第一行  \n> \\# 不是标题\n>\n> \\---  \n> 最后',
        '### 回答',
        '等待 $2t$',
        '---',
        '由 [MeshWiki](https://x.test/s/1) 整理\n',
      ].join('\n\n'),
    );
  });

  it('多段对话：对话二级、提问三级、回答四级；没有提问的回答不跳级；只有一问不编号', () => {
    const md = docToMarkdown({
      title: '主题',
      meta: [],
      sections: [
        { title: '对话 1：甲', items: [item('user', '问'), item('assistant', '## 小标题')] },
        { title: '对话 2：乙', items: [item('assistant', '## 小标题')] },
      ],
    });
    expect(md.split('\n').filter((l) => l.startsWith('#'))).toEqual(['# 主题', '## 对话 1：甲', '### 提问：问', '#### 回答', '##### 小标题', '## 对话 2：乙', '### 回答', '#### 小标题']);
  });

  it('标题下移：跳级补齐，超过六级改为加粗，下划线式标题、引用和列表里的标题', () => {
    expect(shiftHeadings('## A\n#### B\n## C', 4)).toBe('#### A\n##### B\n#### C');
    expect(shiftHeadings('# A\n## **B**\n文字', 6)).toBe('###### A\n\n**B**\n\n文字');
    expect(shiftHeadings('总标题\n===\n\n正文', 4)).toBe('#### 总标题\n\n正文');
    expect(shiftHeadings('一\n二\n---\n三', 4)).toBe('一\n二\n\n---\n三');
    expect(shiftHeadings('> # A\n\n- ## B\n- 项\n---', 4)).toBe('> #### A\n\n- ##### B\n- 项\n---');
    expect(shiftHeadings('#标签\n\n| a |\n| --- |', 4)).toBe('#标签\n\n| a |\n| --- |');
  });

  it('代码块：里面的 # 不动，嵌套与波浪线围栏；没有闭合的补上', () => {
    const code = '````md\n```\n# x\n```\n````';
    expect(shiftHeadings(`${code}\n# A`, 4)).toBe(`${code}\n#### A`);
    expect(shiftHeadings('~~~\n# x\n```\n~~~\n# A', 4)).toBe('~~~\n# x\n```\n~~~\n#### A');
    expect(shiftHeadings('- 步骤\n  ```sh\n  # x\n  ```\n# A', 4)).toBe('- 步骤\n  ```sh\n  # x\n  ```\n#### A');
    expect(shiftHeadings('```js\n# x', 4)).toBe('```js\n# x\n```');
  });

  it('提问作标题：短的单行用全文，其余取第一行有内容的文字', () => {
    expect(questionTitle(' 怎么做？ ')).toEqual({ text: '怎么做？', whole: true });
    expect(questionTitle('```\nls -l\n```\n什么意思')).toEqual({ text: 'ls -l…', whole: false });
    expect(questionTitle('日志如下：\nx')).toEqual({ text: '日志如下…', whole: false });
    expect([...questionTitle('长'.repeat(80)).text]).toHaveLength(61);
  });
});
