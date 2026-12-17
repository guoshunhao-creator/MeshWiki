import { collectGeminiTurns, normalizeGemini, parseBatchExecute } from '../normalize/gemini';
import type { SiteAdapter } from './types';

/**
 * rpcid 与参数为 M0 实测可用（2026-12-02）；保留多个参数变体以应对平台调整。
 * 第 2 项是每页轮数，第 3 项是翻页标记（首页为 null）：接口每次只返回最近的若干轮，长对话要逐页往前取。
 */
const READ_CHAT_RPC = 'hNvQHb';
const PAYLOAD_VARIANTS: Array<(cid: string, cursor: string | null, size?: number) => unknown[]> = [
  (cid, cursor, size = 10) => [cid, size, cursor, 1, [0], [4], null, 1],
  (cid, cursor, size = 10) => [cid, size, cursor, 1, [1], [4], null, 1],
  (cid, cursor, size = 1000) => [cid, size, cursor, 1, [1], [4], null, 1],
];

function pageTokens(html: string) {
  const pick = (k: string) => html.match(new RegExp(`"${k}":"([^"]*)"`))?.[1];
  return { at: pick('SNlM0e'), bl: pick('cfb2h'), sid: pick('FdrFJe') };
}

async function getTokens() {
  const inline = Array.from(document.scripts, (s) => s.textContent ?? '').join('\n');
  let t = pageTokens(inline);
  if (!t.at) {
    // SPA 页面里找不到时，重新拉一次当前页面 HTML
    const html = await (await fetch(location.pathname, { credentials: 'include' })).text();
    t = pageTokens(html);
  }
  if (!t.at) throw new Error('未在页面中找到 SNlM0e（at 令牌）');
  return t;
}

export const geminiAdapter: SiteAdapter = {
  platform: 'gemini',
  match: (u) => u.hostname === 'gemini.google.com',
  conversationId: (u) => u.pathname.match(/\/app\/([0-9a-f]{8,})/i)?.[1] ?? u.pathname.match(/\/gem\/[^/]+\/([0-9a-f]{8,})/i)?.[1] ?? null,
  isTemporary: () => false,

  async fetchConversation(id) {
    const { at, bl, sid } = await getTokens();
    const prefix = location.pathname.match(/^\/u\/\d+/)?.[0] ?? '';
    const cid = `c_${id}`;
    const attempts: unknown[] = [];

    const request = async (variant: unknown[]): Promise<{ payload: unknown; failure?: object }> => {
      const q = new URLSearchParams({ rpcids: READ_CHAT_RPC, 'source-path': location.pathname, hl: document.documentElement.lang || 'en', _reqid: String(Math.floor(Math.random() * 900000) + 100000), rt: 'c' });
      if (bl) q.set('bl', bl);
      if (sid) q.set('f.sid', sid);
      const body = new URLSearchParams({ 'f.req': JSON.stringify([[[READ_CHAT_RPC, JSON.stringify(variant), null, 'generic']]]), at: at! });
      const r = await fetch(`${prefix}/_/BardChatUi/data/batchexecute?${q}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', 'X-Same-Domain': '1' },
        body,
      });
      const text = await r.text();
      if (!r.ok) return { payload: null, failure: { status: r.status, body: text.slice(0, 300) } };
      const { payload, errorCode } = parseBatchExecute(text, READ_CHAT_RPC);
      return payload == null ? { payload: null, failure: { errorCode } } : { payload };
    };

    for (const [vi, build] of PAYLOAD_VARIANTS.entries()) {
      const variant = build(cid, null);
      const first = await request(variant);
      if (first.payload == null) {
        attempts.push({ variant, ...first.failure });
        continue;
      }
      const all = await collectGeminiTurns(first.payload, async (cursor, size) => {
        const r = await request(build(cid, cursor, size));
        if (r.payload == null) throw new Error(JSON.stringify(r.failure));
        return r.payload;
      });
      const conversation = normalizeGemini(all.payload, id, document.title.replace(/\s*-\s*Google Gemini$/, ''));
      conversation.warnings.unshift(...all.warnings);
      return { conversation, complete: all.complete, raw: { variantIndex: vi, variant, pages: all.pages, payload: all.payload, failedAttempts: attempts } };
    }
    throw new Error(`batchexecute 所有变体均失败：${JSON.stringify(attempts).slice(0, 600)}`);
  },

  dom: {
    // Gemini 用 Angular 自定义元素，语义较稳定
    turnSelectors: ['user-query, model-response'],
    role: (el) => (el.tagName.toLowerCase() === 'user-query' ? 'user' : 'assistant'),
    // DOM 的 id 属性里带有接口 ID：会话容器 id = r_ 后缀；回答段落 id = p-rc_xxx-序号
    id: (el) => {
      if (el.tagName.toLowerCase() === 'user-query') {
        const rid = el.closest('.conversation-container')?.id;
        return rid ? `r_${rid}:q` : null;
      }
      // 段落、标题、列表等块元素的 id 形如 p-rc_xxx-19 / h-rc_xxx-3，取第一个含 rc_ 的
      return el.querySelector('[id*="rc_"]')?.id.match(/(rc_[0-9a-f]+)/)?.[1] ?? null;
    },
    content: (el) =>
      el.tagName.toLowerCase() === 'user-query'
        ? (el.querySelector('.query-text') ?? el)
        : (el.querySelector('message-content .markdown') ?? el.querySelector('message-content') ?? el.querySelector('.model-response-text') ?? el),
  },
  completion: {
    streamingSelectors: ['button[aria-label*="Stop"]', 'button[aria-label*="停止"]', 'model-response [aria-busy="true"]', '.stop-icon'],
    actionBarSelectors: ['message-actions', 'button[aria-label*="Copy"]', 'button[aria-label*="复制"]'],
  },
};
