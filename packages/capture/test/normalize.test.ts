import { describe, expect, it } from 'vitest';
import { normalizeChatgpt } from '../src/normalize/chatgpt';
import { normalizeClaude } from '../src/normalize/claude';
import { currentPath, isVisibleTurn, mdStats, treeSummary } from '../src/analysis';

const msg = (id: string, role: string, text: string, t: number) => ({
  id, author: { role }, create_time: t, content: { content_type: 'text', parts: [text] }, metadata: { model_slug: role === 'assistant' ? 'gpt-x' : undefined },
});

describe('normalizeChatgpt', () => {
  // root -> u1 -> a1 (旧回答) / a2 (重生成，当前)
  const raw = {
    title: 'T', current_node: 'a2', conversation_id: 'c1',
    mapping: {
      root: { id: 'root', parent: null, children: ['u1'], message: null },
      u1: { id: 'u1', parent: 'root', children: ['a1', 'a2'], message: msg('u1', 'user', '怎么求和？', 1) },
      a1: { id: 'a1', parent: 'u1', children: [], message: msg('a1', 'assistant', '旧答案', 2) },
      a2: { id: 'a2', parent: 'u1', children: [], message: msg('a2', 'assistant', '新答案 \\(x^2\\)\n```py\nprint(1)\n```', 3) },
    },
  };
  it('保留重生成分支，并能还原当前路径', () => {
    const c = normalizeChatgpt(raw);
    const s = treeSummary(c);
    expect(s).toMatchObject({ nodes: 4, visibleNodes: 3, branchPoints: 1, leaves: 2, currentPathTurns: 2, models: ['gpt-x'] });
    expect(currentPath(c).filter(isVisibleTurn).map((n) => n.id)).toEqual(['u1', 'a2']);
    expect(s.stats).toMatchObject({ codeBlocks: 1, codeBlocksWithLang: 1, latexInline: 1 });
  });
});

describe('normalizeClaude', () => {
  it('使用 parent_message_uuid 建树，根父节点归一为 null', () => {
    const c = normalizeClaude({
      uuid: 'c2', name: 'N', current_leaf_message_uuid: 'a2', model: 'claude-x',
      chat_messages: [
        { uuid: 'u1', parent_message_uuid: '00000000-0000-4000-8000-000000000000', sender: 'human', content: [{ type: 'text', text: 'Q' }] },
        { uuid: 'a1', parent_message_uuid: 'u1', sender: 'assistant', content: [{ type: 'thinking', thinking: '...' }, { type: 'text', text: 'A1' }] },
        { uuid: 'u2', parent_message_uuid: '00000000-0000-4000-8000-000000000000', sender: 'human', content: [{ type: 'text', text: 'Q (edited)' }] },
        { uuid: 'a2', parent_message_uuid: 'u2', sender: 'assistant', content: [{ type: 'text', text: 'A2' }] },
      ],
    });
    expect(c.nodes[0]?.parentId).toBeNull();
    expect(c.nodes[1]?.contentMd).toBe('A1');
    expect(currentPath(c).map((n) => n.id)).toEqual(['u2', 'a2']);
    expect(c.warnings).toEqual([]);
  });
  it('导出包缺父节点时线性串联并告警', () => {
    const c = normalizeClaude({ uuid: 'c3', chat_messages: [{ uuid: 'x', sender: 'human', text: 'q' }, { uuid: 'y', sender: 'assistant', text: 'a' }] });
    expect(c.nodes[1]?.parentId).toBe('x');
    expect(c.warnings[0]).toMatch(/no parent/);
  });
});

describe('mdStats', () => {
  it('不把代码块内的 $ 和 | 当公式/表格', () => {
    const s = mdStats('价格 $5 和 $6\n```sh\necho $HOME | grep x\n|---|---|\n```\n$$a$$');
    expect(s).toMatchObject({ codeBlocks: 1, tables: 0, latexDisplay: 1 });
  });
});

import { collectGeminiTurns, normalizeGemini, parseBatchExecute } from '../src/normalize/gemini';
import { visibleTurns } from '../src/analysis';
describe('Gemini batchexecute', () => {
  it('解析 wrb.fr 包装并按推测结构归一化（含重新生成的候选）', () => {
    // 实测结构：t[1] 为父节点指针（上一轮 rid + 选中 rcid），t[3][3] 为选中候选
    const payload = [[
      [['c_1', 'r_2'], ['c_1', 'r_1', 'rc_x'], [['第二问']], [[['rc_a', ['旧草稿']], ['rc_b', ['新草稿']]], [], [], 'rc_b'], [200, 0]],
      [['c_1', 'r_1'], null, [['第一问']], [[['rc_x', ['答一']]], [], [], 'rc_x'], [100, 0]],
    ]];
    const text = `)]}'\n\n123\n${JSON.stringify([['wrb.fr', 'hNvQHb', JSON.stringify(payload), null, null, null, 'generic']])}\n25\n[["e",4,null,null,1]]`;
    const { payload: p } = parseBatchExecute(text, 'hNvQHb');
    const c = normalizeGemini(p, '1');
    expect(c.warnings).toEqual([]);
    expect(visibleTurns(c).map((n) => n.contentMd)).toEqual(['第一问', '答一', '第二问', '新草稿']);
    expect(treeSummary(c).branchPoints).toBe(1);
  });
});

describe('ChatGPT 续写段', () => {
  it('message_type=next 的隐藏段拼接到前一条回答', () => {
    const m = (id: string, parent: string | null, role: string, text: string, meta: any = {}) => ({
      id, parent, children: [], message: { id, author: { role }, content: { content_type: 'text', parts: [text] }, channel: role === 'assistant' ? 'final' : undefined, recipient: 'all', metadata: meta },
    });
    const c = normalizeChatgpt({
      current_node: 'a2',
      mapping: {
        u: m('u', null, 'user', '问'),
        t: m('t', 'u', 'assistant', '', {}),
        a1: m('a1', 't', 'assistant', '第一段'),
        a2: m('a2', 'a1', 'assistant', '第二段', { is_visually_hidden_from_conversation: true, message_type: 'next' }),
      },
    });
    c.nodes.find((n) => n.id === 't')!.contentMd = '';
    expect(visibleTurns(c).map((n) => [n.role, n.contentMd])).toEqual([['user', '问'], ['assistant', '第一段\n\n第二段']]);
  });
});

describe('Gemini 父节点指针', () => {
  it('编辑提问产生的同父分支能还原为树', () => {
    const turn = (rid: string, parent: [string, string] | null, q: string, rc: string, ts: number) =>
      [['c_1', rid], parent ? ['c_1', ...parent] : null, [[q]], [[[rc, [`答${q}`]]], [], [], rc], [ts, 0]];
    const payload = [[
      turn('r_3', ['r_1', 'rc_1'], '第二问（编辑后）', 'rc_3', 300),
      turn('r_2', ['r_1', 'rc_1'], '第二问', 'rc_2', 200),
      turn('r_1', null, '第一问', 'rc_1', 100),
    ]];
    const c = normalizeGemini(payload, '1');
    expect(c.warnings).toEqual([]);
    expect(treeSummary(c).branchPoints).toBe(1);
    expect(visibleTurns(c).map((n) => n.contentMd)).toEqual(['第一问', '答第一问', '第二问（编辑后）', '答第二问（编辑后）']);
  });
});

describe('Gemini 长对话翻页', () => {
  // 第 n 轮：父节点指向第 n-1 轮
  const turn = (n: number) => [['c_1', `r_${n}`], n > 1 ? ['c_1', `r_${n - 1}`, `rc_${n - 1}`] : null, [[`问${n}`]], [[[`rc_${n}`, [`答${n}`]]], [], [], `rc_${n}`], [n * 100, 0]];
  /** 从 from 轮往前取 10 轮（新→旧） */
  const page = (from: number, token = true) => {
    const ns = Array.from({ length: Math.min(10, from) }, (_, i) => from - i);
    const next = from - 10;
    return [ns.map(turn), token && next > 0 ? `p${next}` : null, null, []];
  };

  it('逐页取到第一轮，合并后完整串联', async () => {
    const asked: unknown[] = [];
    const r = await collectGeminiTurns(page(25), async (cursor) => {
      asked.push(cursor);
      return page(Number(cursor!.slice(1)));
    });
    expect(asked).toEqual(['p15', 'p5']);
    expect(r).toMatchObject({ complete: true, pages: 3, warnings: [] });
    const c = normalizeGemini(r.payload, '1');
    const vis = visibleTurns(c).map((n) => n.contentMd);
    expect(vis).toHaveLength(50);
    expect([vis[0], vis[49]]).toEqual(['问1', '答25']);
  });

  it('短对话不多发请求', async () => {
    const r = await collectGeminiTurns(page(6), async () => Promise.reject(new Error('不应请求')));
    expect(r).toMatchObject({ complete: true, pages: 1 });
  });

  it('没有翻页标记但前面还有内容：加大每页轮数再取', async () => {
    const r = await collectGeminiTurns(page(12, false), async (cursor, size) => {
      expect([cursor, size]).toEqual([null, 1000]);
      return [Array.from({ length: 12 }, (_, i) => turn(12 - i)), null];
    });
    expect(r.complete).toBe(true);
    expect((r.payload as any)[0]).toHaveLength(12);
  });

  it('中途失败：保留已取到的内容并标记不完整', async () => {
    const r = await collectGeminiTurns(page(25), async () => Promise.reject(new Error('HTTP 429')));
    expect(r.complete).toBe(false);
    expect((r.payload as any)[0]).toHaveLength(10);
    expect(r.warnings.join()).toContain('HTTP 429');
  });

  it('翻页标记重复时不会无限请求', async () => {
    let n = 0;
    const r = await collectGeminiTurns(page(25), async () => (n++, page(25)));
    expect(n).toBe(1);
    expect(r.complete).toBe(false);
  });
});
