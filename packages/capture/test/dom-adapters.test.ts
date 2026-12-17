// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { chatgptAdapter } from '../src/adapters/chatgpt';
import { findTurns } from '../src/adapters/types';
import { domToMarkdown } from '../src/dom-to-md';
import { isVisibleTurn } from '../src/analysis';

// 结构取自 2026-12-02 “诊断页面结构”实测的祖先链（简化）
const turn = (uid: string, aid: string, q: string, a: string) => `
<div data-virtualized-turn=""><div data-turn-key="${uid}"><div data-talvt-turn-state="complete">
  <div data-chatgpt-search-unit-key="${uid}:0:u" data-chatgpt-search-message-ids="${uid}">
    <div data-user-message-bubble="true"><div dir="auto" class="text-size-chat whitespace-pre-wrap">${q}</div></div>
  </div>
  <div data-final-response="" data-chatgpt-assistant-response="" data-chatgpt-search-unit-key="${uid}:2:a">
    <div data-response-body="${aid}"><div data-chatgpt-selection-message-id="${aid}">
      <div data-markdown-text-style="assistant-message">
        <div data-dil-source-message-id="${aid}"><div dir="auto" data-dil-response="" data-dil-message-id="${aid}">${a}</div></div>
      </div>
    </div></div>
    <button aria-label="复制">复制</button>
  </div>
</div></div></div>`;

describe('ChatGPT 新版 DOM', () => {
  it('按 unit 识别轮次、角色与消息 ID', () => {
    document.body.innerHTML =
      turn('u-1', 'a-1', 'WXT 是什么？', '<p data-d-component="text"><strong>WXT</strong> 是扩展框架</p>') +
      turn('u-2', 'a-2', '有用 R 的吗？', '<p data-d-component="text">有</p>');
    const { els, selector } = findTurns(document, chatgptAdapter.dom.turnSelectors);
    expect(selector).toBe('[data-chatgpt-search-unit-key]');
    expect(els.map((e) => chatgptAdapter.dom.role(e))).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(els.map((e) => chatgptAdapter.dom.id(e))).toEqual(['u-1', 'a-1', 'u-2', 'a-2']);
    expect(domToMarkdown(chatgptAdapter.dom.content(els[1]!)).md).toBe('**WXT** 是扩展框架');
    expect(domToMarkdown(chatgptAdapter.dom.content(els[0]!)).md).toBe('WXT 是什么？');
  });

  it('流式信号：轮次状态非 complete', () => {
    document.body.innerHTML = '<div data-talvt-turn-state="streaming"></div>';
    expect(chatgptAdapter.completion.streamingSelectors.some((s) => document.querySelector(s))).toBe(true);
    document.body.innerHTML = '<div data-talvt-turn-state="complete"></div>';
    expect(chatgptAdapter.completion.streamingSelectors.some((s) => document.querySelector(s))).toBe(false);
  });

  it('空内容的助手占位节点不计入可见轮次', () => {
    expect(isVisibleTurn({ id: 'x', parentId: null, role: 'assistant', contentMd: '', contentTypes: ['text'] })).toBe(false);
  });
});

import { geminiAdapter } from '../src/adapters/gemini';
describe('Gemini DOM', () => {
  it('从元素 id 取到与接口一致的消息 ID', () => {
    document.body.innerHTML = `<div id="6d6560b2" class="conversation-container"><user-query><div class="query-text"><p>问</p></div></user-query>
      <model-response><message-content><div class="markdown"><p id="p-rc_ed77143a-19">答</p></div></message-content></model-response></div>`;
    const { els } = findTurns(document, geminiAdapter.dom.turnSelectors);
    expect(els.map((e) => [geminiAdapter.dom.role(e), geminiAdapter.dom.id(e)])).toEqual([['user', 'r_6d6560b2:q'], ['assistant', 'rc_ed77143a']]);
  });
});

import { extractVisibleTurns, visibleTurnsToCaptured } from '../src/dom-capture';
describe('DOM 兜底采集', () => {
  it('ChatGPT 可见轮次 → 采集数据：以页面上的接口 ID 为键，按顺序串联，complete=false', () => {
    document.body.innerHTML = turn('u-1', 'a-1', '问一', '<p>答一</p>') + turn('u-2', 'a-2', '问二', '<p>答二</p>');
    const turns = extractVisibleTurns(chatgptAdapter, document);
    const { conversation: c, skipped } = visibleTurnsToCaptured(turns, { platform: 'chatgpt', externalId: 'conv', title: 't', url: 'u' });
    expect(skipped).toBe(0);
    expect(c).toMatchObject({ method: 'dom', complete: false, current_leaf_key: 'a-2' });
    expect(c.units.map((u) => [u.external_key, u.parent_external_key, u.role, u.content_md])).toEqual([
      ['u-1', null, 'user', '问一'],
      ['a-1', 'u-1', 'assistant', '答一'],
      ['u-2', 'a-1', 'user', '问二'],
      ['a-2', 'u-2', 'assistant', '答二'],
    ]);
  });
  it('没有消息 ID 的轮次跳过（无法与接口数据去重）', () => {
    const { conversation: c, skipped } = visibleTurnsToCaptured(
      [{ id: null, role: 'user', contentMd: 'x' }, { id: 'a', role: 'assistant', contentMd: 'y' }],
      { platform: 'claude', externalId: 'c', title: '', url: '' },
    );
    expect(skipped).toBe(1);
    expect(c.units).toHaveLength(1);
  });
});
