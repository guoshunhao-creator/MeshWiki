import { describe, expect, it } from 'vitest';
import type { QAUnit, SourceRecord } from '@meshwiki/schema';
import { buildDocs, chunkDoc, makeSnippet, normalize, parseExactTerms, rrf, SearchEngine, textHash, tokenize, type Embedder } from '../src';

const src = (id: string, title: string, extra: Partial<SourceRecord> = {}): SourceRecord => ({
  id, workspace_id: 'personal', owner_id: 'local_user', visibility: 'private', created_at: 1, updated_at: 1, version: 1, deleted_at: null,
  source_type: 'ai_chat', platform: 'chatgpt', external_id: id, title, source_url: 'u', current_leaf_unit_id: null, last_captured_at: 1, last_capture_method: 'api',
  ...extra,
});
const unit = (id: string, source: string, parent: string | null, role: QAUnit['role'], md: string, extra: Partial<QAUnit> = {}): QAUnit => ({
  id, workspace_id: 'personal', owner_id: 'local_user', visibility: 'private', created_at: 1, updated_at: 1, version: 1, deleted_at: null,
  source_id: source, external_key: id, external_ids: [], parent_unit_id: parent, role, model_name: null, author: null,
  content_md: md, content_format: 'markdown', content_hash: id, platform_status: 'live', platform_created_at: 1,
  cluster_id: null, attempt_outcome: 'unknown', confidence_status: 'unverified', priority_tier: null, ...extra,
});

const sources = [src('s1', 'TCP 连接'), src('s2', 'React 状态')];
const units = [
  unit('q1', 's1', null, 'user', 'TCP 四次挥手后为什么有 TIME_WAIT？'),
  unit('a1', 's1', 'q1', 'assistant', '主动关闭方进入 **TIME_WAIT**，等待 2MSL，确保最后的 ACK 送达。\n```bash\nnetstat -an | grep TIME_WAIT\n```'),
  unit('q2', 's2', null, 'user', 'useState 和 useReducer 怎么选'),
  unit('a2', 's2', 'q2', 'assistant', '状态逻辑复杂时用 useReducer。'),
  unit('q3', 's2', 'a2', 'user', '已删除的问题', { deleted_at: 5 }),
];

/** 测试用“向量模型”：词袋哈希 */
const fakeEmbedder: Embedder = {
  id: 'fake',
  maxChars: 80,
  async embed(texts) {
    return texts.map((t) => {
      const v = new Float32Array(64);
      for (const w of tokenize(t)) {
        let h = 0;
        for (const c of w) h = (h * 31 + c.charCodeAt(0)) >>> 0;
        v[h % 64]! += 1;
      }
      return normalize(v);
    });
  },
};

describe('检索', () => {
  it('分词：中文词与两字组合、代码标识符拆分', () => {
    const t = tokenize('四次挥手 TIME_WAIT getUserName');
    expect(t).toContain('time_wait');
    expect(t).toContain('wait');
    expect(t).toContain('get');
    expect(t.some((x) => x.includes('挥手') || x === '挥手')).toBe(true);
  });

  it('按“问”组织检索单位，去掉已删除内容与 Markdown 符号', () => {
    const docs = buildDocs(sources, units);
    expect(docs.map((d) => d.id).sort()).toEqual(['q1', 'q2']);
    const d1 = docs.find((d) => d.id === 'q1')!;
    expect(d1.unit_ids).toEqual(['q1', 'a1']);
    expect(d1.answer).toContain('netstat -an');
    expect(d1.answer).not.toContain('**');
    expect(d1.answer).not.toContain('```');
  });

  it('切段：每段带上标题与提问，长回答分多段', () => {
    const d = { ...buildDocs(sources, units)[0]!, answer: '甲'.repeat(500) };
    const chunks = chunkDoc(d, 200);
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every((c) => c.text.startsWith(d.source_title))).toBe(true);
  });

  it('RRF：两路都靠前的排第一', () => {
    expect(rrf([{ ids: ['a', 'b', 'c'] }, { ids: ['b', 'a', 'd'] }])[0]?.id).toMatch(/a|b/);
    expect(rrf([{ ids: ['x', 'b'] }, { ids: ['y', 'b'] }, { ids: ['b'] }])[0]?.id).toBe('b');
  });

  it('全文 / 语义 / 混合检索', async () => {
    const e = new SearchEngine(fakeEmbedder);
    await e.build(sources, units);
    expect((await e.search('TIME_WAIT', 'fulltext'))[0]?.doc.id).toBe('q1');
    expect((await e.search('挥手', 'fulltext'))[0]?.doc.id).toBe('q1');
    expect((await e.search('useReducer 状态', 'semantic'))[0]?.doc.id).toBe('q2');
    expect((await e.search('netstat', 'hybrid'))[0]?.doc.source_id).toBe('s1');
    expect(await e.search('  ')).toEqual([]);
  });
});

describe('精确搜索', () => {
  it('逐字匹配、多词须同时出现、引号短语、不分大小写', async () => {
    const e = new SearchEngine();
    await e.build(sources, units);
    expect((await e.search('time_wait', 'exact')).map((h) => h.doc.id)).toEqual(['q1']);
    expect(await e.search('time_wait useReducer', 'exact')).toEqual([]);
    expect((await e.search('"netstat -an"', 'exact')).map((h) => h.doc.id)).toEqual(['q1']);
    expect(await e.search('"netstat  grep"', 'exact')).toEqual([]);
    // 换种说法在精确模式下找不到
    expect(await e.search('断开连接', 'exact')).toEqual([]);
    expect(parseExactTerms('git "log --oneline" “四次 挥手”')).toEqual(['git', 'log --oneline', '四次 挥手']);
    // 原文中的 Markdown 符号也能搜到；换行与空格视为相同
    expect((await e.search('**TIME_WAIT**', 'exact')).map((h) => h.doc.id)).toEqual(['q1']);
    expect((await e.search('"grep time_wait ```"', 'exact')).map((h) => h.doc.id)).toEqual(['q1']);
    // 英文整词：wait 不匹配 TIME_WAIT 中的一部分；netstat 整词可匹配
    expect(await e.search('wait', 'exact')).toEqual([]);
    expect((await e.search('netstat', 'exact')).map((h) => h.doc.id)).toEqual(['q1']);
  });
});

describe('增量与摘要', () => {
  it('setDocs / setVectors 可独立更新；删除的检索单位不再返回', async () => {
    const e = new SearchEngine(fakeEmbedder);
    const docs = buildDocs(sources, units);
    await e.setDocs(docs);
    const chunks = docs.flatMap((d) => chunkDoc(d, 80));
    const vecs = await fakeEmbedder.embed(chunks.map((c) => c.text), 'passage');
    e.setVectors(chunks.map((chunk, i) => ({ chunk, vector: vecs[i]! })));
    expect((await e.search('netstat'))[0]?.doc.id).toBe('q1');
    await e.setDocs(docs.filter((d) => d.id !== 'q1'));
    expect((await e.search('netstat')).some((h) => h.doc.id === 'q1')).toBe(false);
  });

  it('文本哈希稳定且区分内容；摘要定位到命中词', () => {
    expect(textHash('abc')).toBe(textHash('abc'));
    expect(textHash('abc')).not.toBe(textHash('abd'));
    const [pre, hit, post] = makeSnippet('前面很多内容。主动关闭方进入 TIME_WAIT 状态，等待 2MSL。', 'time_wait');
    expect(hit).toBe('TIME_WAIT');
    expect(pre).toContain('主动关闭方');
    expect(post).toContain('状态');
  });
});

describe('知识组织', () => {
  const v = (...xs: number[]) => normalize(Float32Array.from(xs));
  it('达到阈值与最少数量才成组；去中心化拉开区分度', async () => {
    const { formGroups } = await import('../src');
    const items = [
      { id: 'a', vector: v(1, 0.1, 0), text: 'tmux 鼠标' },
      { id: 'b', vector: v(1, 0.12, 0.01), text: 'tmux 滚动' },
      { id: 'c', vector: v(1, 0.09, 0.02), text: 'tmux 会话' },
      { id: 'd', vector: v(0.9, 0, 0.5), text: 'git 提交' },
      { id: 'e', vector: v(0.9, 0.02, 0.52), text: 'git 分支' },
    ];
    const three = formGroups(items, { threshold: 0.5, minSize: 3 }, { center: true });
    expect(three.map((g) => g.members.sort())).toEqual([['a', 'b', 'c']]);
    expect(three[0]?.keywords).toContain('tmux');
    const two = formGroups(items, { threshold: 0.5, minSize: 2 }, { center: true });
    expect(two.map((g) => g.members.sort()).sort()).toEqual([['a', 'b', 'c'], ['d', 'e']]);
    // 不去中心化时，这些向量彼此都很相似（> 0.8），阈值 0.8 会把全部并成一组
    expect(formGroups(items, { threshold: 0.8, minSize: 2 })[0]?.members.length).toBe(5);
  });
});
