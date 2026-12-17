import { normalizeChatgpt } from '../normalize/chatgpt';
import type { SiteAdapter } from './types';

export const chatgptAdapter: SiteAdapter = {
  platform: 'chatgpt',
  match: (u) => /(^|\.)chatgpt\.com$|(^|\.)chat\.openai\.com$/.test(u.hostname),
  conversationId: (u) => u.pathname.match(/\/c\/([0-9a-f-]{20,})/i)?.[1] ?? null,
  isTemporary: (u) => u.searchParams.get('temporary-chat') === 'true',

  async fetchConversation(id) {
    const session = await fetch('/api/auth/session', { credentials: 'include' });
    if (!session.ok) throw new Error(`session HTTP ${session.status}`);
    const token = (await session.json())?.accessToken;
    if (!token) throw new Error('no accessToken in /api/auth/session');
    const r = await fetch(`/backend-api/conversation/${id}`, {
      credentials: 'include',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!r.ok) throw new Error(`conversation HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const raw = await r.json();
    return { conversation: normalizeChatgpt(raw, id), raw };
  },

  dom: {
    // 2026-12 实测新版：每条消息一个 unit，key 形如 "<用户消息ID>:<序号>:u|a"；旧版选择器保留为后备
    turnSelectors: ['[data-chatgpt-search-unit-key]', '[data-message-author-role]', 'article[data-turn]', '[data-testid^="conversation-turn-"]'],
    role: (el) => {
      // 优先用语义属性判断；unit key 后缀格式实测与预期不符，仅作后备
      if (el.matches('[data-chatgpt-assistant-response]') || el.querySelector('[data-dil-message-id], [data-markdown-text-style="assistant-message"]')) return 'assistant';
      if (el.querySelector('[data-user-message-bubble]')) return 'user';
      const key = el.getAttribute('data-chatgpt-search-unit-key');
      const m = key?.match(/:(u|a)(?::|$)/);
      if (m) return m[1] === 'u' ? 'user' : 'assistant';
      return (
        el.getAttribute('data-conversation-role') ??
        el.getAttribute('data-message-author-role') ??
        el.getAttribute('data-turn') ??
        el.querySelector('[data-message-author-role]')?.getAttribute('data-message-author-role') ??
        'unknown'
      );
    },
    id: (el) =>
      el.querySelector('[data-dil-message-id]')?.getAttribute('data-dil-message-id') ??
      el.querySelector('[data-chatgpt-selection-message-id]')?.getAttribute('data-chatgpt-selection-message-id') ??
      el.getAttribute('data-chatgpt-search-message-ids')?.split(/[\s,]+/)[0] ??
      el.getAttribute('data-message-id') ??
      el.querySelector('[data-message-id]')?.getAttribute('data-message-id') ??
      null,
    content: (el) =>
      el.querySelector('[data-markdown-text-style="assistant-message"]') ??
      el.querySelector('.markdown') ??
      el.querySelector('.whitespace-pre-wrap') ??
      el,
  },
  completion: {
    streamingSelectors: [
      '[data-talvt-turn-state]:not([data-talvt-turn-state="complete"])',
      'button[data-testid="stop-button"]',
      '.result-streaming',
      'button[aria-label*="Stop"]',
      'button[aria-label*="停止"]',
    ],
    actionBarSelectors: ['[data-testid="copy-turn-action-button"]', 'button[aria-label="Copy"]'],
  },
};
