import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChatGroupDetail, ChatMessage, PlatformModelInfo } from '@meshwiki/schema';
import { createApp } from '../src/app';
import { createPlatformModels } from '../src/ai';
import { mockLlm, type LlmProvider } from '../src/ai/llm';
import { openDb, type Db } from '../src/db';
import { CHAT_MODULE } from '../src/chat';

/** 模拟的平台模型：回复以【模型名】开头，便于确认用了哪个 */
const fake = (model: string): LlmProvider => ({
  name: 'openai',
  model,
  generate: async (m, o, onText) => {
    const r = await mockLlm({ delayMs: 0 }).generate(m, o, onText);
    return { ...r, text: `【${model}】${r.text}`, model };
  },
});

describe('平台模型配置', () => {
  const base = { baseUrl: 'https://api.example.com/v1' };
  it('缺少密钥的不启用；缺省模型按 defaultModel，不可用时取第一个可用的；环境变量密钥优先', () => {
    const cfg = {
      models: [
        { id: 'groq', name: 'Groq', ...base, model: 'gpt-oss', apiKey: '' },
        { id: 'gemini', name: 'Gemini', ...base, model: 'gemini-2.5-flash', apiKey: 'k-gemini' },
      ],
      defaultModel: 'groq',
    };
    const a = createPlatformModels(cfg, {});
    expect(a.models.map((m) => m.id)).toEqual(['gemini']);
    expect(a.defaultId).toBe('gemini');
    const b = createPlatformModels(cfg, { AI_KEY_GROQ: 'k-groq' });
    expect(b.models.map((m) => m.id)).toEqual(['groq', 'gemini']);
    expect(b.defaultId).toBe('groq');
  });
  it('没有 models 时沿用旧格式的 ai.llm', () => {
    const r = createPlatformModels({ llm: { provider: 'openai', ...base, model: 'old-model', apiKey: 'k' } }, {});
    expect(r.models).toHaveLength(1);
    expect(r.defaultId).toBe('default');
    expect(createPlatformModels({}, {}).models).toEqual([]);
  });
});

let db: Db;
let app: ReturnType<typeof createApp>;
beforeAll(async () => {
  db = await openDb();
  app = createApp({
    db,
    publicUrl: 'https://mw.test',
    now: () => 1_700_000_000_000,
    limits: { registerPerIp: 100 },
    chatModels: {
      models: [
        { id: 'groq', name: 'Groq', llm: fake('gpt-oss') },
        { id: 'gemini', name: 'Gemini', llm: fake('gemini-2.5-flash') },
      ],
      defaultId: 'groq',
    },
    secret: randomBytes(32),
  });
});
afterAll(() => db.close());

const h = (t: string) => ({ 'content-type': 'application/json', authorization: `Bearer ${t}` });
const req = (method: string, path: string, t: string, body?: unknown) => app.request(path, { method, headers: h(t), body: body === undefined ? undefined : JSON.stringify(body) });
async function user(email: string) {
  const r = await app.request('/v1/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'password123', client: 'device', display_name: '老王' }) });
  return (await r.json()) as { token: string };
}
async function aiReply(token: string, group: string): Promise<ChatMessage> {
  let ai: ChatMessage | undefined;
  for (let i = 0; i < 100 && !(ai && ai.status === 'done'); i++) {
    await new Promise((r) => setTimeout(r, 20));
    const all = ((await (await req('GET', `/v1/chat/groups/${group}/messages`, token)).json()) as { messages: ChatMessage[] }).messages;
    // 只认最后一条用户消息之后的 AI 回复（之前的回复不算）
    const asked = all.filter((x) => x.sender === 'user').at(-1)?.seq ?? 0;
    ai = all.filter((x) => x.sender === 'ai' && x.seq > asked).at(-1);
  }
  return ai!;
}

describe('平台模型的使用', () => {
  it.skipIf(!CHAT_MODULE)('列表公开；新群用缺省模型；群主可切换到其他平台模型（计入套餐）；不存在的平台模型拒绝', async () => {
    const list = ((await (await app.request('/v1/ai/platform-models')).json()) as { models: PlatformModelInfo[] }).models;
    expect(list).toEqual([
      { id: 'groq', name: 'Groq', model: 'gpt-oss', default: true, price: null, notes_price: null },
      { id: 'gemini', name: 'Gemini', model: 'gemini-2.5-flash', default: false, price: null, notes_price: null },
    ]);

    const { token } = await user('pm-1@example.com');
    const g = (await (await req('POST', '/v1/chat/groups', token, { name: '平台模型群' })).json()) as ChatGroupDetail;
    expect(g.ai_model).toMatchObject({ source: 'platform', name: 'Groq', platform_id: 'groq', is_default: true });
    await req('POST', `/v1/chat/groups/${g.id}/messages`, token, { content: '@AI 你好' });
    expect((await aiReply(token, g.id)).content.startsWith('【gpt-oss】')).toBe(true);

    const d = (await (await req('PUT', `/v1/chat/groups/${g.id}`, token, { ai_model_id: 'platform:gemini' })).json()) as ChatGroupDetail;
    expect(d.ai_model).toMatchObject({ source: 'platform', name: 'Gemini', platform_id: 'gemini', is_default: false });
    expect(d.ai_quota.byok).toBe(false);
    expect(d.notes_model).toMatchObject({ platform_id: 'groq' }); // 纪要模型不随对话模型变化，仍是建群时的模型
    await req('POST', `/v1/chat/groups/${g.id}/messages`, token, { content: '@AI 再说一次' });
    expect((await aiReply(token, g.id)).content.startsWith('【gemini-2.5-flash】')).toBe(true);

    // 纪要单独选平台模型
    const n = (await (await req('PUT', `/v1/chat/groups/${g.id}`, token, { notes_model_id: 'platform:gemini' })).json()) as ChatGroupDetail;
    expect(n.notes_model).toMatchObject({ platform_id: 'gemini' });

    expect((await req('PUT', `/v1/chat/groups/${g.id}`, token, { ai_model_id: 'platform:nope' })).status).toBe(400);
    // 改回平台缺省
    const back = (await (await req('PUT', `/v1/chat/groups/${g.id}`, token, { ai_model_id: null })).json()) as ChatGroupDetail;
    expect(back.ai_model).toMatchObject({ platform_id: 'groq', is_default: true });
  });
});
