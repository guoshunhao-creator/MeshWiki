import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { presetKeyOf, type AdminModelPresets, type ChatGroupDetail, type ChatMessage, type ModelPreset, type PlatformModelInfo, type PresetKey } from '@meshwiki/schema';
import { createApp } from '../src/app';
import { defaultPresets } from '../src/ai/presets';
import { chainLlm, LlmError, mockLlm, type LlmProvider } from '../src/ai/llm';
import { openDb, type Db } from '../src/db';
import { CHAT_MODULE } from '../src/chat';

/** 模拟的平台模型：回复以【模型名】开头；fail 为 true 时总是报错（模拟限流） */
const fake = (model: string, fail = false): LlmProvider => ({
  name: 'openai',
  model,
  generate: async (m, o, onText) => {
    if (fail) throw new LlmError('429 rate limited');
    const r = await mockLlm({ delayMs: 0 }).generate(m, o, onText);
    return { ...r, text: `【${model}】${r.text}`, model };
  },
});
const P = (o: Partial<ModelPreset>): ModelPreset => ({ chat: [], plan: null, vision: [], polish: null, allowed: [], ...o });

describe('模型组合：档位与缺省值', () => {
  it('没有单独配置的档位用同一范围低一档的', () => {
    expect(presetKeyOf('personal', 'free')).toBe('personal:free');
    expect(presetKeyOf('personal', 'ultra')).toBe('personal:pro');
    expect(presetKeyOf('enterprise', 'max')).toBe('enterprise:ultra');
  });
  it('配置文件：没写的档位沿用低一档的；引用了没有的模型时说明；没有文件时按缺省模型', () => {
    const models = [{ id: 'a', name: 'A', llm: fake('a') }, { id: 'b', name: 'B', llm: fake('b') }];
    const r = defaultPresets({ 'personal:free': { chat: ['b', 'x'], plan: 'a' } }, models, 'a');
    expect(r.presets['personal:free']).toMatchObject({ chat: ['b', 'x'], plan: 'a' });
    expect(r.presets['personal:pro']).toEqual(r.presets['personal:free']);
    expect(r.presets['enterprise:free'].chat).toEqual(['a']);
    expect(r.note).toContain('x');
    expect(defaultPresets(undefined, models, 'a', 'b').presets['personal:pro']).toEqual(P({ chat: ['a'], polish: 'b' }));
  });
  it('依次换用：前一个出错换下一个；已经输出文字的不再换', async () => {
    const r = await chainLlm([fake('x', true), fake('y')]).generate([{ role: 'user', content: '你好' }], {});
    expect(r.model).toBe('y');
    let n = 0;
    const half: LlmProvider = {
      name: 'openai',
      model: 'half',
      generate: async (_m, _o, onText) => {
        onText?.('一半');
        throw new LlmError('断开');
      },
    };
    const other: LlmProvider = { ...fake('z'), generate: async () => ((n += 1), { text: 'z', model: 'z' }) };
    await expect(chainLlm([half, other]).generate([{ role: 'user', content: '你好' }], {}, () => {})).rejects.toThrow('断开');
    expect(n).toBe(0);
  });
});

let db: Db;
let app: ReturnType<typeof createApp>;
const presets: Record<PresetKey, ModelPreset> = {
  'personal:free': P({ chat: ['flaky', 'groq'], plan: 'deep', allowed: ['flaky', 'groq', 'gemini'] }),
  'personal:pro': P({ chat: ['gemini', 'groq'], plan: 'deep' }),
  'enterprise:free': P({ chat: ['groq'] }),
  'enterprise:pro': P({ chat: ['groq'] }),
  'enterprise:ultra': P({ chat: ['groq'] }),
};
beforeAll(async () => {
  db = await openDb();
  app = createApp({
    db,
    publicUrl: 'https://mw.test',
    now: () => 1_700_000_000_000,
    limits: { registerPerIp: 100 },
    adminToken: 'admin-secret',
    admins: ['boss@example.com'],
    chatModels: {
      models: [
        { id: 'groq', name: 'Groq', llm: fake('gpt-oss') },
        { id: 'flaky', name: 'Flaky', llm: fake('flaky', true) },
        { id: 'gemini', name: 'Gemini', llm: fake('gemini-2.5-flash') },
        { id: 'deep', name: 'Deep', llm: fake('deepseek-v4-pro'), price: { beans: 1, uses: 3 } },
      ],
      defaultId: 'groq',
    },
    modelPresets: presets,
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
const setTier = (email: string, tier: 'free' | 'pro') => app.request('/v1/admin/plan', { method: 'POST', headers: { 'content-type': 'application/json', 'x-mw-admin': 'admin-secret' }, body: JSON.stringify({ kind: 'account', email, tier }) });
async function aiReply(token: string, group: string, n: number): Promise<ChatMessage> {
  let list: ChatMessage[] = [];
  for (let i = 0; i < 150; i++) {
    list = ((await (await req('GET', `/v1/chat/groups/${group}/messages`, token)).json()) as { messages: ChatMessage[] }).messages.filter((x) => x.sender === 'ai' && x.status !== 'streaming');
    if (list.length >= n) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  return list[n - 1]!;
}

describe('模型组合：按群所属套餐', () => {
  it.skipIf(!CHAT_MODULE)('FREE：缺省模型限流时换备用；可选范围之外的模型不能选；纪要平台默认用重活模型且不扣豆；升级 PRO 后换成 PRO 的组合', async () => {
    const { token } = await user('mp-1@example.com');
    const g = (await (await req('POST', '/v1/chat/groups', token, { name: '组合群' })).json()) as ChatGroupDetail;
    expect(g.ai_model).toMatchObject({ platform_id: 'flaky', is_default: true, price: null });
    expect(g.me.plan).toBe('free');
    expect(g.notes_model).toMatchObject({ platform_id: 'deep', is_default: true, price: null });
    await req('POST', `/v1/chat/groups/${g.id}/messages`, token, { content: '@AI 你好' });
    const a = await aiReply(token, g.id, 1);
    expect(a.content.startsWith('【gpt-oss】')).toBe(true);
    expect(a.meta.model).toBe('gpt-oss');

    const list = ((await (await app.request(`/v1/ai/platform-models?group=${g.id}`)).json()) as { models: PlatformModelInfo[] }).models;
    expect(list.map((m) => [m.id, m.default])).toEqual([
      ['groq', false],
      ['flaky', true],
      ['gemini', false],
    ]);
    expect((await req('PUT', `/v1/chat/groups/${g.id}`, token, { ai_model_id: 'platform:deep' })).status).toBe(400);
    const d = (await (await req('PUT', `/v1/chat/groups/${g.id}`, token, { ai_model_id: 'platform:gemini' })).json()) as ChatGroupDetail;
    expect(d.ai_model).toMatchObject({ platform_id: 'gemini', is_default: false });

    await setTier('mp-1@example.com', 'pro');
    const pro = (await (await req('GET', `/v1/chat/groups/${g.id}`, token)).json()) as ChatGroupDetail;
    expect(pro.ai_model).toMatchObject({ platform_id: 'gemini', is_default: false });
    expect(pro.members.map((m) => m.plan)).toEqual(['pro']);
    const back = (await (await req('PUT', `/v1/chat/groups/${g.id}`, token, { ai_model_id: null })).json()) as ChatGroupDetail;
    expect(back.ai_model).toMatchObject({ platform_id: 'gemini', is_default: true, price: null });
    // PRO 可选全部：付费模型按价
    const deep = (await (await req('PUT', `/v1/chat/groups/${g.id}`, token, { ai_model_id: 'platform:deep' })).json()) as ChatGroupDetail;
    expect(deep.ai_model).toMatchObject({ platform_id: 'deep', price: { beans: 1, uses: 3 } });
  });

  it.skipIf(!CHAT_MODULE)('后台：查看与修改组合（校验模型、可选范围），恢复缺省；普通用户不能访问', async () => {
    const u = await user('mp-2@example.com');
    const boss = await user('boss@example.com');
    expect((await req('GET', '/v1/admin/model-presets', u.token)).status).toBe(403);
    const v = (await (await req('GET', '/v1/admin/model-presets', boss.token)).json()) as AdminModelPresets;
    expect(v.presets.map((p) => p.key)).toEqual(['personal:free', 'personal:pro', 'enterprise:free', 'enterprise:pro', 'enterprise:ultra']);
    expect(v.presets[0]).toMatchObject({ overridden: false, current: presets['personal:free'] });
    expect(v.models.find((m) => m.id === 'deep')?.price).toEqual({ beans: 1, uses: 3 });

    const put = (value: unknown) => req('PUT', '/v1/admin/pricing', boss.token, { changes: { 'models:personal:free': value }, reason: '调整组合' });
    expect((await put(P({ chat: ['nope'] }))).status).toBe(400);
    expect((await put(P({ chat: [] }))).status).toBe(400);
    expect((await put(P({ chat: ['gemini'], allowed: ['groq'] }))).status).toBe(400);
    expect((await put(P({ chat: ['gemini', 'groq'], plan: 'deep' }))).status).toBe(200);

    const g = (await (await req('POST', '/v1/chat/groups', u.token, { name: '新组合' })).json()) as ChatGroupDetail;
    expect(g.ai_model).toMatchObject({ platform_id: 'gemini', is_default: true });
    const after = (await (await req('GET', '/v1/admin/model-presets', boss.token)).json()) as AdminModelPresets;
    expect(after.presets[0]).toMatchObject({ overridden: true, current: { chat: ['gemini', 'groq'] } });

    expect((await put('default')).status).toBe(200);
    const g2 = (await (await req('GET', `/v1/chat/groups/${g.id}`, u.token)).json()) as ChatGroupDetail;
    expect(g2.ai_model).toMatchObject({ platform_id: 'flaky', is_default: true });
  });
});
