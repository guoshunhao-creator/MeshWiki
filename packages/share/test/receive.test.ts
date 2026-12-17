import { describe, expect, it } from 'vitest';
import { SHARE_SCHEMA, type ShareSnapshot } from '@meshwiki/schema';
import { followUpPrompt, snapshotToCaptured } from '../src/receive';

const snap = (source_type: 'ai_chat' | 'web_clip' = 'ai_chat'): ShareSnapshot => ({
  schema: SHARE_SCHEMA,
  title: '闭包',
  note_md: '讲得清楚',
  created_at: 1,
  sources: [{ platform: 'chatgpt', source_type, title: 't', url: null, captured_at: 1 }],
  items: [
    { role: 'user', content_md: '什么是闭包？', content_format: 'markdown', model_name: null, author: null, source_index: 0 },
    { role: 'assistant', content_md: '函数和其词法环境。', content_format: 'markdown', model_name: 'gpt-5', author: null, source_index: 0 },
  ],
});

describe('接收者钩子', () => {
  it('继续追问：包含说明、问答与提问位置', () => {
    const p = followUpPrompt(snap());
    expect(p).toContain('「闭包」');
    expect(p).toContain('来自 ChatGPT');
    expect(p).toContain('分享者说明：讲得清楚');
    expect(p).toContain('【问】\n什么是闭包？');
    expect(p).toContain('【答】\n函数和其词法环境。');
    expect(p.endsWith('我的问题：')).toBe(true);
  });

  it('保存到知识库：AI 对话串成一条分支，键稳定', () => {
    const c = snapshotToCaptured(snap(), { id: 'abc', url: 'https://mw.test/s/abc' });
    expect(c.external_id).toBe('share:abc');
    expect(c.source_url).toBe('https://mw.test/s/abc');
    expect(c.complete).toBe(true);
    expect(c.units.map((u) => u.parent_external_key)).toEqual([null, 'share:abc:0']);
    expect(c.current_leaf_key).toBe('share:abc:1');
    expect(c.units[1]?.model_name).toBe('gpt-5');
    expect(snapshotToCaptured(snap(), { id: 'abc', url: 'u' }, 5).origin).toEqual({
      kind: 'share', share_id: 'abc', share_url: 'u', shared_at: 1, received_at: 5, original_title: 't', original_url: null,
    });
  });

  it('网页摘录各段独立', () => {
    const c = snapshotToCaptured(snap('web_clip'), { id: 'x', url: 'u' });
    expect(c.source_type).toBe('web_clip');
    expect(c.units.every((u) => u.parent_external_key === null)).toBe(true);
  });
});
