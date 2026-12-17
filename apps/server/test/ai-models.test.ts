import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AI_PRESETS, type AiModelInfo, type ChatGroupDetail, type ChatMessage } from '@meshwiki/schema';
import { createApp } from '../src/app';
import { mockLlm, type LlmProvider } from '../src/ai/llm';
import { checkBaseUrl } from '../src/ai/models';
import { openDb, type Db } from '../src/db';
import { sealer } from '../src/secret';
import { CHAT_MODULE } from '../src/chat';

let db: Db;
let app: ReturnType<typeof createApp>;
const clock = 1_700_000_000_000;
/** 记录自备模型收到的配置（验证解密后的 Key 正确传入） */
const made: { baseUrl: string; apiKey: string; model: string; extraBody?: Record<string, unknown> }[] = [];

const byokLlm = (model: string, fail = false): LlmProvider => ({
  name: 'openai',
  model,
  generate: async (m, o, onText) => {
    if (fail) throw new Error('401 无效的 API Key');
    const r = await mockLlm({ delayMs: 0 }).generate(m, o, onText);
    return { ...r, text: `【${model}】${r.text}`, model };
  },
});

beforeAll(async () => {
  db = await openDb();
  app = createApp({
    db,
    publicUrl: 'https://mw.test',
    now: () => clock,
    limits: { registerPerIp: 100 },
    chatLlm: mockLlm({ delayMs: 0 }),
    secret: randomBytes(32),
    makeLlm: (cfg) => {
      made.push(cfg);
      return byokLlm(cfg.model, cfg.apiKey === 'sk-bad-key-0000');
    },
  });
});
afterAll(() => db.close());

const h = (t: string) => ({ 'content-type': 'application/json', authorization: `Bearer ${t}` });
const req = (method: string, path: string, t: string, body?: unknown) => app.request(path, { method, headers: h(t), body: body === undefined ? undefined : JSON.stringify(body) });

async function user(email: string) {
  const r = await app.request('/v1/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'password123', client: 'device', display_name: email.split('@')[0] }) });
  return (await r.json()) as { token: string; account: { id: string } };
}

const deepseek = { name: '我的 DeepSeek', preset: 'deepseek', base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat', api_key: 'sk-test-1234567890abcd' };

describe('接口地址检查', () => {
  it('只允许 https 公网地址', () => {
    expect(checkBaseUrl('https://api.deepseek.com/v1/')).toEqual({ ok: true, url: 'https://api.deepseek.com/v1' });
    for (const bad of ['http://api.x.com/v1', 'https://localhost/v1', 'https://127.0.0.1/v1', 'https://10.0.0.2/v1', 'https://192.168.1.5', 'https://169.254.169.254/latest', 'https://[::1]/v1', 'https://intranet/v1', 'https://a:b@api.x.com', 'ftp://x.com', '']) {
      expect(checkBaseUrl(bad).ok, bad).toBe(false);
    }
  });
  it('预设地址中的占位符必须替换', () => {
    const cf = AI_PRESETS.find((p) => p.id === 'cloudflare')!.baseUrl;
    expect(checkBaseUrl(cf)).toEqual({ ok: false, error: '请把接口地址中的 <ACCOUNT_ID> 换成你自己的信息' });
    expect(checkBaseUrl(cf.replace('<ACCOUNT_ID>', '0123abcd')).ok).toBe(true);
  });
});

describe('用户自备模型', () => {
  it('增删改查：Key 加密保存、只返回末 4 位；修改时 Key 留空保持不变', async () => {
    const { token, account } = await user('byok-1@example.com');
    expect((await app.request('/v1/ai/presets')).status).toBe(200);
    const r = await req('POST', '/v1/me/ai-models', token, deepseek);
    expect(r.status).toBe(201);
    const m = (await r.json()) as AiModelInfo;
    expect(m).toMatchObject({ name: '我的 DeepSeek', model: 'deepseek-chat', key_hint: '…abcd', group_count: 0 });
    expect(JSON.stringify(m)).not.toContain('sk-test');
    const stored = (await db.query<{ api_key_enc: string }>(`SELECT api_key_enc FROM ai_models WHERE account_id = $1`, [account.id])).rows[0]!.api_key_enc;
    expect(stored).not.toContain('sk-test');
    expect(stored.startsWith('v1:')).toBe(true);

    const up = (await (await req('PUT', `/v1/me/ai-models/${m.id}`, token, { name: '改名', api_key: '' })).json()) as AiModelInfo;
    expect(up).toMatchObject({ name: '改名', key_hint: '…abcd' });
    expect((await req('POST', '/v1/me/ai-models', token, { ...deepseek, base_url: 'http://api.deepseek.com' })).status).toBe(400);
    expect((await req('POST', '/v1/me/ai-models', token, { ...deepseek, api_key: 'short' })).status).toBe(400);
    const list = (await (await req('GET', '/v1/me/ai-models', token)).json()) as { models: AiModelInfo[] };
    expect(list.models).toHaveLength(1);

    // 别人看不到、改不了
    const other = await user('byok-2@example.com');
    expect(((await (await req('GET', '/v1/me/ai-models', other.token)).json()) as { models: unknown[] }).models).toHaveLength(0);
    expect((await req('PUT', `/v1/me/ai-models/${m.id}`, other.token, { name: 'x' })).status).toBe(404);
    expect((await req('DELETE', `/v1/me/ai-models/${m.id}`, other.token)).status).toBe(404);
  });

  it('测试连接：成功与失败都记录结果；解密后的 Key 传给模型', async () => {
    const { token } = await user('byok-3@example.com');
    const ok = (await (await req('POST', '/v1/me/ai-models', token, deepseek)).json()) as AiModelInfo;
    const t1 = (await (await req('POST', `/v1/me/ai-models/${ok.id}/test`, token)).json()) as { ok: boolean; message: string };
    expect(t1.ok).toBe(true);
    expect(made.at(-1)).toMatchObject({ apiKey: 'sk-test-1234567890abcd', model: 'deepseek-chat', baseUrl: 'https://api.deepseek.com/v1' });
    const bad = (await (await req('POST', '/v1/me/ai-models', token, { ...deepseek, api_key: 'sk-bad-key-0000' })).json()) as AiModelInfo;
    const t2 = (await (await req('POST', `/v1/me/ai-models/${bad.id}/test`, token)).json()) as { ok: boolean; message: string };
    expect(t2).toMatchObject({ ok: false, message: '401 无效的 API Key' });
    const list = (await (await req('GET', '/v1/me/ai-models', token)).json()) as { models: AiModelInfo[] };
    expect(list.models.map((m) => m.last_test?.ok)).toEqual([true, false]);
  });

  it.skipIf(!CHAT_MODULE)('群主为群选择自备模型：@AI 用该模型回复、不计入套餐；删除模型后回到平台默认', async () => {
    const { token } = await user('byok-4@example.com');
    const m = (await (await req('POST', '/v1/me/ai-models', token, { ...deepseek, model: 'deepseek-reasoner' })).json()) as AiModelInfo;
    const g = (await (await req('POST', '/v1/chat/groups', token, { name: '自备模型群' })).json()) as ChatGroupDetail;
    expect(g.ai_model).toMatchObject({ source: 'platform', name: '平台默认' });

    const d = (await (await req('PUT', `/v1/chat/groups/${g.id}`, token, { ai_model_id: m.id })).json()) as ChatGroupDetail;
    expect(d.ai_model).toMatchObject({ source: 'owner', name: '我的 DeepSeek', model: 'deepseek-reasoner', id: m.id });
    expect(d.ai_quota).toMatchObject({ byok: true, max: null });

    await req('POST', `/v1/chat/groups/${g.id}/messages`, token, { content: '@AI 你好' });
    let ai: ChatMessage | undefined;
    for (let i = 0; i < 100 && !(ai && ai.status === 'done'); i++) {
      await new Promise((r) => setTimeout(r, 20));
      ai = ((await (await req('GET', `/v1/chat/groups/${g.id}/messages`, token)).json()) as { messages: ChatMessage[] }).messages.find((x) => x.sender === 'ai');
    }
    expect(ai!.content.startsWith('【deepseek-reasoner】')).toBe(true);
    expect(ai!.meta).toMatchObject({ model: 'deepseek-reasoner', byok: true });
    const after = (await (await req('GET', `/v1/chat/groups/${g.id}`, token)).json()) as ChatGroupDetail;
    expect(after.ai_quota.used).toBe(0); // 不计入套餐
    expect(((await (await req('GET', '/v1/me/ai-models', token)).json()) as { models: AiModelInfo[] }).models[0]!.group_count).toBe(1);

    await req('DELETE', `/v1/me/ai-models/${m.id}`, token);
    const back = (await (await req('GET', `/v1/chat/groups/${g.id}`, token)).json()) as ChatGroupDetail;
    expect(back.ai_model.source).toBe('platform');
  });

  it.skipIf(!CHAT_MODULE)('纪要模型：建群时与对话一致，切换对话模型时不随之变化，可单独选择；删除后恢复一致', async () => {
    const { token } = await user('byok-7@example.com');
    const add = async (model: string) => (await (await req('POST', '/v1/me/ai-models', token, { ...deepseek, name: model, model })).json()) as AiModelInfo;
    const [a, b] = [await add('m-chat'), await add('m-notes')];
    const g = (await (await req('POST', '/v1/chat/groups', token, { name: '纪要模型群' })).json()) as ChatGroupDetail;
    const put = async (patch: unknown) => (await (await req('PUT', `/v1/chat/groups/${g.id}`, token, patch)).json()) as ChatGroupDetail;
    expect(g.notes_model).toEqual(g.ai_model);
    const first = await put({ ai_model_id: a.id });
    expect([first.ai_model.id, first.notes_model.source]).toEqual([a.id, 'platform']); // 纪要模型不随对话模型变化
    let d = await put({ notes_model_id: 'platform' });
    expect([d.ai_model.id, d.notes_model.source]).toEqual([a.id, 'platform']);
    expect((await req('PUT', `/v1/chat/groups/${g.id}`, token, { notes_model_id: 'nope' })).status).toBe(400);
    d = await put({ notes_model_id: b.id });
    expect([d.ai_model.id, d.notes_model.id]).toEqual([a.id, b.id]);

    for (const content of ['第一条', '第二条', '第三条']) await req('POST', `/v1/chat/groups/${g.id}/messages`, token, { content });
    made.length = 0;
    expect((await req('POST', `/v1/chat/groups/${g.id}/notes`, token)).status).toBe(200);
    expect(made.map((m) => m.model)).toEqual(['m-notes']);

    await req('DELETE', `/v1/me/ai-models/${b.id}`, token);
    const back = (await (await req('GET', `/v1/chat/groups/${g.id}`, token)).json()) as ChatGroupDetail;
    expect(back.notes_model.id).toBe(a.id);
  });

  it.skipIf(!CHAT_MODULE)('自备模型调用失败：AI 消息提示群主检查；只能选择群主自己的模型', async () => {
    const owner = await user('byok-5@example.com');
    const other = await user('byok-6@example.com');
    const bad = (await (await req('POST', '/v1/me/ai-models', owner.token, { ...deepseek, api_key: 'sk-bad-key-0000' })).json()) as AiModelInfo;
    const others = (await (await req('POST', '/v1/me/ai-models', other.token, deepseek)).json()) as AiModelInfo;
    const g = (await (await req('POST', '/v1/chat/groups', owner.token, { name: '失败群' })).json()) as ChatGroupDetail;
    expect((await req('PUT', `/v1/chat/groups/${g.id}`, owner.token, { ai_model_id: others.id })).status).toBe(400);
    await req('PUT', `/v1/chat/groups/${g.id}`, owner.token, { ai_model_id: bad.id });
    await req('POST', `/v1/chat/groups/${g.id}/messages`, owner.token, { content: '@AI 在吗' });
    let ai: ChatMessage | undefined;
    for (let i = 0; i < 100 && !(ai && ai.status !== 'streaming'); i++) {
      await new Promise((r) => setTimeout(r, 20));
      ai = ((await (await req('GET', `/v1/chat/groups/${g.id}/messages`, owner.token)).json()) as { messages: ChatMessage[] }).messages.find((x) => x.sender === 'ai');
    }
    expect(ai!.status).toBe('error');
    expect(String(ai!.meta.error)).toContain('群主自备的模型');
    // 切回平台默认
    const d = (await (await req('PUT', `/v1/chat/groups/${g.id}`, owner.token, { ai_model_id: null })).json()) as ChatGroupDetail;
    expect(d.ai_model.source).toBe('platform');
  });
});

describe('加密', () => {
  it('加密后可解密；密钥不同无法解密', () => {
    const s = sealer(randomBytes(32));
    expect(s.open(s.seal('sk-abc'))).toBe('sk-abc');
    expect(() => sealer(randomBytes(32)).open(s.seal('sk-abc'))).toThrow();
  });
});
