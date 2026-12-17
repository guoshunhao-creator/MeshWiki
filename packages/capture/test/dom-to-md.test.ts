// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { domToMarkdown } from '../src/dom-to-md';
import { mdStats } from '../src/analysis';

const html = `
<div class="markdown">
  <p>求和公式 <span class="katex"><span class="katex-mathml"><math><semantics><mrow></mrow><annotation encoding="application/x-tex">\\sum_{i=1}^n i</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">∑</span></span> 很常用。</p>
  <div class="katex-display"><span class="katex"><span class="katex-mathml"><math><semantics><annotation encoding="application/x-tex">E = mc^2</annotation></semantics></math></span></span></div>
  <div class="code-wrap"><div class="header"><span>python</span><button>Copy code</button></div>
    <pre><div class="overflow-y-auto"><code class="whitespace-pre! hljs">def f(x):
    return x * 2
</code></div></pre></div>
  <pre><code class="language-ts">const a: number = 1;</code></pre>
  <table><thead><tr><th>参数</th><th>值</th></tr></thead><tbody><tr><td>a_b</td><td>1</td></tr></tbody></table>
  <ul><li>一<ul><li>二</li></ul></li></ul>
  <blockquote><p>引用</p></blockquote>
  <!----><p>注释<!---->之后</p><!---->
</div>`;

describe('domToMarkdown', () => {
  it('保留公式源码、代码语言、表格与层级', () => {
    document.body.innerHTML = html;
    const { md, warnings } = domToMarkdown(document.querySelector('.markdown')!);
    console.log(md, warnings);
    expect(md).toContain('$\\sum_{i=1}^n i$');
    expect(md).toContain('$$\nE = mc^2\n$$');
    expect(md).toContain('```python\ndef f(x):\n    return x * 2\n```');
    expect(md).toContain('```ts\nconst a: number = 1;\n```');
    expect(md).not.toMatch(/Copy code|∑/);
    expect(md).toMatch(/\| 参数 +\| 值 \|/);
    expect(md).toContain('> 引用');
    expect(md).not.toContain('<!--');
    expect(md).toContain('注释之后');
    const s = mdStats(md);
    expect(s).toMatchObject({ codeBlocks: 2, codeBlocksWithLang: 2, latexInline: 1, latexDisplay: 1, tables: 1 });
  });
});

describe('aria-hidden 回退', () => {
  it('可见文本被标为 aria-hidden、读屏副本被隐藏时仍能取到文本', () => {
    document.body.innerHTML = `<div class="query-text"><h5 class="cdk-visually-hidden">你说 列举命令</h5><p aria-hidden="true">列举命令</p></div>`;
    const r = domToMarkdown(document.querySelector('.query-text')!);
    expect(r.md).toBe('列举命令');
    expect(r.warnings).toContain('aria-hidden-fallback');
  });
});

describe('CSS 换行', () => {
  it('white-space: pre-wrap 中的换行保留为硬换行', () => {
    document.body.innerHTML = `<div class="u" style="white-space: pre-wrap">第一行\n第二行\n第三行</div>`;
    const { md } = domToMarkdown(document.querySelector('.u')!);
    expect(md.split('\n')).toHaveLength(3);
    expect(md).toMatch(/第一行(\\| {2})?\n第二行/);
  });
  it('图片 data 地址中的转义括号不计为公式', () => {
    expect(mdStats('![](data:image/svg+xml,rgb\\(13%2C%2013\\)%22) 文字').latexInline).toBe(0);
  });
});
