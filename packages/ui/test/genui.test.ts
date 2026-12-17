import { describe, expect, it } from 'vitest';
import { allowCall, compile, evaluate } from '../src/genui/expr';
import { splitGenUi, stripInline, TemplateParser, type UiNode } from '../src/genui/parse';
import { contentToMarkdown } from '../src/genui/to-text';

describe('表达式求值', () => {
  it('字面量、运算、三元、模板字符串', () => {
    expect(evaluate('118+i*48', { i: 2 })).toBe(214);
    expect(evaluate('version===1?"甲":"乙"', { version: 2 })).toBe('乙');
    expect(evaluate('`M81 ${151+i*48} V${166+i*48}`', { i: 1 })).toBe('M81 199 V214');
    expect(evaluate('item.c+"0c"', { item: { c: '#3b82f6' } })).toBe('#3b82f60c');
    expect(evaluate('{size:1,color:item.c+"65"}', { item: { c: '#fff' } })).toEqual({ size: 1, color: '#fff65' });
    expect(evaluate('i!==4 && !done', { i: 3, done: false })).toBe(true);
  });

  it('数组方法与箭头函数', () => {
    expect(evaluate('[1,2,3].map(x=>x*2).join("-")', {})).toBe('2-4-6');
    expect(evaluate('Array.from({length:3},(_,i)=>i)', {})).toEqual([0, 1, 2]);
    expect(evaluate('items.filter(x => x.ok).length', { items: [{ ok: true }, { ok: false }] })).toBe(1);
  });

  it('调用宿主函数（状态设置）', () => {
    let v = 0;
    const scope = { setV: allowCall((x: number) => (v = x)) };
    (evaluate('()=>setV(5)', scope) as () => void)();
    expect(v).toBe(5);
  });

  it('安全：禁止访问 constructor 等，禁止调用未授权函数', () => {
    expect(() => compile('"".constructor')({})).toThrow();
    expect(() => compile('x.__proto__')({ x: {} })).toThrow();
    expect(() => compile('f()')({ f: () => 1 })).toThrow();
    expect(evaluate('[].constructor.constructor("return 1")()', {})).toBeUndefined();
    expect(evaluate('window', {})).toBeUndefined();
    expect(evaluate('globalThis', {})).toBeUndefined();
  });
});

const SAMPLE = `前言段落

<box border radius="lg" padding={3} gap={1}>
  {#each ["甲","乙","丙"] as item,i}
    <box background="surface-secondary" radius="md" padding={2}>{item}</box>
    {#if i!==2}<row justify="center"><icon name="arrow-down" color="secondary"/></row>{/if}
  {/each}
</box>

中间段落 <Cite refs={["turn1search0","turn1search1"]}/>

\`\`\`vue
<template>
  <box>代码块里的不算</box>
</template>
\`\`\`

<card gap={2}>
  <caption>示意</caption>
  {@body const [version,setVersion] = DIL.useState(2,{key:"version"})}
  <text color="secondary" tabularNums>{version}/2</text>
  {#if version===1}
    旧版本
  {:else}
    新版本
  {/if}
</card>
结尾`;

describe('切分与解析', () => {
  it('组件块与普通 Markdown 分开；代码块中的标签不算组件；行内引用角标去掉', () => {
    const segs = splitGenUi(SAMPLE);
    expect(segs.map((s) => s.kind)).toEqual(['md', 'ui', 'md', 'ui', 'md']);
    const mid = segs[2]!;
    expect(mid.kind === 'md' && mid.text).toContain('中间段落\n');
    expect(mid.kind === 'md' && mid.text).not.toContain('Cite');
    expect(mid.kind === 'md' && mid.text).toContain('<box>代码块里的不算</box>');
    expect(segs[4]!.kind === 'md' && segs[4]!.text.trim()).toBe('结尾');
  });

  it('解析 each / if / 状态声明', () => {
    const segs = splitGenUi(SAMPLE);
    const card = segs[3]!;
    if (card.kind !== 'ui' || card.node.t !== 'el') throw new Error('应为组件');
    const kinds = card.node.children.filter((c) => c.t !== 'text').map((c) => c.t);
    expect(kinds).toEqual(['el', 'state', 'el', 'if']);
    const st = card.node.children.find((c): c is Extract<UiNode, { t: 'state' }> => c.t === 'state')!;
    expect(st).toMatchObject({ name: 'version', setter: 'setVersion', init: '2' });
    const iff = card.node.children.find((c): c is Extract<UiNode, { t: 'if' }> => c.t === 'if')!;
    expect(iff.branches.map((b) => b.cond)).toEqual(['version===1', null]);
  });

  it('SVG 中的动态属性与模板字符串', () => {
    const src = '<svg viewBox="0 0 10 10">{#each [0,1] as i}<path d={`M0 ${i} H10`} strokeWidth="1"/>{/each}<text x="1" y="2" textAnchor="middle">文字</text></svg>';
    const p = new TemplateParser(src);
    const { node, closed } = p.element();
    expect(closed).toBe(true);
    expect(p.pos).toBe(src.length);
    expect(node.t === 'el' && node.children.map((c) => c.t)).toEqual(['each', 'el']);
  });

  it('WritingBlock 内容按原文保留', () => {
    const segs = splitGenUi('<WritingBlock id="1" variant="document">### 标题\n\n正文 {不是表达式}</WritingBlock>');
    const s = segs[0]!;
    expect(s.kind === 'ui' && s.node.t === 'el' && s.node.raw).toBe('### 标题\n\n正文 {不是表达式}');
  });

  it('没有闭合的组件按普通文字处理', () => {
    expect(splitGenUi('<box padding={2}>\n未闭合').map((s) => s.kind)).toEqual(['md']);
  });

  it('stripInline 只去掉 Cite', () => {
    expect(stripInline('结论。<Cite ref="turn5search0"/> 下一句')).toBe('结论。 下一句');
  });
});

// 私有样本（真实采集数据，不入库）：存在时把其中全部 ChatGPT 组件块跑一遍。
// 用 Vitest 的 import.meta.glob 读取，避免为测试引入 Node 类型依赖；没有样本时为空对象
declare global {
  interface ImportMeta {
    glob(pattern: string, opts: { eager: true; query: '?raw'; import: 'default' }): Record<string, string>;
  }
}
const PRIVATE = Object.values(import.meta.glob('../../../spikes/capture-lab/fixtures/private/sample-chatgpt-conversations.json', { eager: true, query: '?raw', import: 'default' }))[0];

describe.runIf(PRIVATE !== undefined)('真实样本', () => {
  it('所有组件块都能解析，所有表达式都能编译', () => {
    const data = JSON.parse(PRIVATE!) as Array<{ mapping: Record<string, { message?: { content?: { parts?: unknown[] } } }> }>;
    const texts = data.flatMap((c) => Object.values(c.mapping).flatMap((n) => (n.message?.content?.parts ?? []).filter((p): p is string => typeof p === 'string')));
    let blocks = 0;
    const leftovers: string[] = [];
    const exprs: string[] = [];
    const walk = (n: UiNode) => {
      if (n.t === 'expr') exprs.push(n.src);
      if (n.t === 'each') exprs.push(n.list);
      if (n.t === 'state') exprs.push(n.init);
      if (n.t === 'const') exprs.push(n.src);
      if (n.t === 'if') n.branches.forEach((b) => (b.cond && exprs.push(b.cond), b.children.forEach(walk)));
      if (n.t === 'el') {
        n.attrs.forEach(([, a]) => a.kind === 'expr' && exprs.push(a.src));
        n.children.forEach(walk);
      }
      if (n.t === 'each') n.children.forEach(walk);
    };
    for (const t of texts) {
      for (const s of splitGenUi(t)) {
        if (s.kind === 'ui') {
          blocks++;
          walk(s.node);
        } else {
          // 普通 Markdown 段中不应残留行首组件标签（代码块除外）
          let fence = false;
          for (const line of s.text.split('\n')) {
            if (/^\s{0,3}(```|~~~)/.test(line)) fence = !fence;
            else if (!fence && /^\s{0,3}<(box|card|row|grid|svg|caption|title|WritingBlock|AsyncImage|FollowUp)\b/.test(line)) leftovers.push(line.slice(0, 80));
          }
        }
      }
    }
    const bad = exprs.filter((e) => {
      try {
        compile(e);
        return false;
      } catch {
        return true;
      }
    });
    expect(blocks).toBeGreaterThan(0);
    expect(leftovers).toEqual([]);
    expect(bad).toEqual([]);
  });
});

describe('contentToMarkdown', () => {
  it('组件展开为文字；示意图给出标注；普通段落保留', () => {
    const md = contentToMarkdown(SAMPLE, true);
    expect(md).toContain('前言段落');
    expect(md).toContain('甲');
    expect(md).toContain('丙');
    expect(md).toContain('2/2');
    expect(md).toContain('新版本');
    expect(md).not.toContain('旧版本');
    expect(md).not.toContain('<box border');
    expect(md).toContain('<box>代码块里的不算</box>'); // 代码块原样保留
    expect(md).not.toContain('Cite');
    expect(contentToMarkdown('<svg viewBox="0 0 1 1"><rect/></svg>', true)).toBe('（示意图，请在分享页查看）');
    expect(contentToMarkdown('<box>x</box>', false)).toBe('<box>x</box>');
  });
});
