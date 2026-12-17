import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { normalizeChatgpt } from '../src/normalize/chatgpt';
import { normalizeGemini } from '../src/normalize/gemini';
import { toCapturedConversation } from '../src/units';
import { parseExportFile } from '../src/importer';

/** 构造 ChatGPT mapping 节点（结构取自 M0 实测） */
const node = (id: string, parent: string | null, role: string, text: string, t: number, extra: any = {}) => ({
  id,
  parent,
  children: [],
  message: {
    id,
    author: { role },
    create_time: t,
    content: { content_type: extra.type ?? 'text', parts: [text] },
    channel: extra.channel,
    recipient: extra.recipient ?? 'all',
    metadata: { model_slug: role === 'assistant' ? 'gpt-x' : undefined, ...(extra.meta ?? {}) },
  },
});

// 思考模型一轮：空占位(调用工具) → tool → thoughts → final 正文 → 隐藏续写段；
// 之后 u2 被编辑出 u2b（同父分支），u2b 的回答又被重新生成（a3 / a3b 兄弟分支）
const raw = {
  conversation_id: 'conv-1',
  title: '测试',
  current_node: 'a3b',
  mapping: {
    root: { id: 'root', parent: null, children: [], message: null },
    u1: node('u1', 'root', 'user', '第一问', 1),
    call: node('call', 'u1', 'assistant', '', 2, { recipient: 'web.run' }),
    tool: node('tool', 'call', 'tool', '', 3),
    th: node('th', 'tool', 'assistant', '', 4, { type: 'thoughts' }),
    a1: node('a1', 'th', 'assistant', '正文第一段', 5, { channel: 'final' }),
    a1n: node('a1n', 'a1', 'assistant', '续写第二段', 6, { channel: 'final', meta: { is_visually_hidden_from_conversation: true, message_type: 'next' } }),
    u2: node('u2', 'a1n', 'user', '第二问（原）', 7),
    a2: node('a2', 'u2', 'assistant', '原回答', 8, { channel: 'final' }),
    u2b: node('u2b', 'a1n', 'user', '第二问（编辑后）', 9),
    a3: node('a3', 'u2b', 'assistant', '回答 v1\n<box border radius="lg">x</box>', 10, { channel: 'final' }),
    a3b: node('a3b', 'u2b', 'assistant', '回答 v2', 11, { channel: 'final' }),
  },
};

describe('toCapturedConversation：节点树 → 问答单元', () => {
  const c = toCapturedConversation(normalizeChatgpt(raw), { url: 'https://chatgpt.com/c/conv-1', method: 'api', complete: true });
  const by = new Map(c.units.map((u) => [u.external_key, u]));

  it('思考模型的多个节点合并为一个回答，并记录全部平台节点 ID', () => {
    const a1 = by.get('a1')!;
    expect(a1.role).toBe('assistant');
    expect(a1.content_md).toBe('正文第一段\n\n续写第二段');
    expect(a1.external_ids).toEqual(['call', 'tool', 'th', 'a1', 'a1n']);
    expect(a1.parent_external_key).toBe('u1');
    expect(a1.model_name).toBe('gpt-x');
  });

  it('编辑提问与重新生成都保留为兄弟分支', () => {
    expect(by.get('u2')!.parent_external_key).toBe('a1');
    expect(by.get('u2b')!.parent_external_key).toBe('a1');
    expect(by.get('a3')!.parent_external_key).toBe('u2b');
    expect(by.get('a3b')!.parent_external_key).toBe('u2b');
    expect(c.units.map((u) => u.external_key)).toEqual(['u1', 'a1', 'u2', 'a2', 'u2b', 'a3', 'a3b']);
  });

  it('父单元总在子单元之前（存储层依赖此顺序）', () => {
    const seen = new Set<string>();
    for (const u of c.units) {
      if (u.parent_external_key) expect(seen.has(u.parent_external_key)).toBe(true);
      seen.add(u.external_key);
    }
  });

  it('当前叶子映射到单元；生成式 UI 被标记', () => {
    expect(c.current_leaf_key).toBe('a3b');
    expect(by.get('a3')!.content_format).toBe('markdown+chatgpt-ui');
    expect(by.get('a3b')!.content_format).toBe('markdown');
    expect(c).toMatchObject({ platform: 'chatgpt', external_id: 'conv-1', complete: true, method: 'api' });
  });

  it('Gemini 轮次树同样适用', () => {
    const turn = (rid: string, parent: [string, string] | null, q: string, rc: string, ts: number) =>
      [['c_1', rid], parent ? ['c_1', ...parent] : null, [[q]], [[[rc, [`答${q}`]]], [], [], rc], [ts, 0]];
    const g = normalizeGemini([[turn('r_2', ['r_1', 'rc_1'], '二', 'rc_2', 200), turn('r_1', null, '一', 'rc_1', 100)]], 'x');
    const cg = toCapturedConversation(g, { url: 'u', method: 'api', complete: true });
    expect(cg.units.map((u) => [u.external_key, u.parent_external_key])).toEqual([
      ['r_1:q', null],
      ['rc_1', 'r_1:q'],
      ['r_2:q', 'rc_1'],
      ['rc_2', 'r_2:q'],
    ]);
    expect(cg.current_leaf_key).toBe('rc_2');
  });
});

describe('parseExportFile：官方导出包', () => {
  it('ZIP 中的 ChatGPT conversations.json 全量转换，且不标记 replaced', () => {
    const zip = zipSync({ 'conversations.json': strToU8(JSON.stringify([raw, { ...raw, conversation_id: 'conv-2' }])), 'user.json': strToU8('{}') });
    const r = parseExportFile(zip);
    expect(r.platform).toBe('chatgpt');
    expect(r.conversations).toHaveLength(2);
    expect(r.conversations[1]).toMatchObject({ external_id: 'conv-2', method: 'import', complete: false, source_url: 'https://chatgpt.com/c/conv-2' });
    expect(r.conversations[0]?.units).toHaveLength(7);
  });
});
