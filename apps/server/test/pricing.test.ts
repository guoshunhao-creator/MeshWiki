import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdminPricing, BeansSummary, ChatGroupDetail, ChatMessage, PricingInfo } from '@meshwiki/schema';
import { createApp } from '../src/app';
import { mockLlm } from '../src/ai/llm';
import { mockTts } from '../src/ai/tts';
import { mockSearch } from '../src/ai/search';
import { openDb, type Db } from '../src/db';
import { CHAT_MODULE } from '../src/chat';

let db: Db;
let app: ReturnType<typeof createApp>;
beforeAll(async () => {
  db = await openDb();
  app = createApp({
    db,
    publicUrl: 'https://mw.test',
    now: () => 1_700_000_000_000,
    limits: { registerPerIp: 100 },
    admins: ['boss@example.com'],
    chatModels: {
      models: [
        { id: 'groq', name: 'Groq', llm: mockLlm({ delayMs: 0 }) },
        { id: 'deep', name: 'DeepThink', llm: mockLlm({ delayMs: 0 }), price: { beans: 1, uses: 10 } },
      ],
      defaultId: 'groq',
    },
    chatTts: [{ id: 'flash25', name: 'Gemini 2.5 Flash', price: { beans: 1, uses: 15 }, provider: mockTts() }],
    chatSearch: { provider: mockSearch(), price: { beans: 1, uses: 10 } },
    secret: randomBytes(32),
  });
});
afterAll(() => db.close());

const h = (t: string) => ({ 'content-type': 'application/json', authorization: `Bearer ${t}` });
const req = (method: string, path: string, t: string, body?: unknown) => app.request(path, { method, headers: h(t), body: body === undefined ? undefined : JSON.stringify(body) });
const user = async (email: string) =>
  ((await (await app.request('/v1/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'password123', client: 'device', display_name: email.split('@')[0] }) })).json()) as { token: string });

describe('价格与额度（管理后台）', () => {
  it('只有管理员能查看与修改；校验原因与数值；缺省模型不能收费', async () => {
    const boss = await user('boss@example.com');
    const u = await user('u@example.com');
    expect((await req('GET', '/v1/admin/pricing', u.token)).status).toBe(403);
    expect((await req('PUT', '/v1/admin/pricing', u.token, { changes: { 'rule:signup': 99 }, reason: 'x' })).status).toBe(403);

    const v = (await (await req('GET', '/v1/admin/pricing', boss.token)).json()) as AdminPricing;
    expect(v.prices.map((p) => [p.key, p.current, p.locked ?? null])).toEqual([
      ['price:model:groq', null, '缺省模型必须免费'],
      ['price:model:deep', { beans: 1, uses: 10 }, null],
      ['price:notes:groq', null, '缺省模型必须免费'],
      ['price:notes:deep', { beans: 1, uses: 10 }, null], // 纪要单独定价，缺省与对话价格相同
      ['price:tts:flash25', { beans: 1, uses: 15 }, null],
      ['price:search', { beans: 1, uses: 10 }, null],
    ]);
    expect(v.plans.find((p) => p.key === 'plan:personal:pro')).toMatchObject({ default: 30, current: 30, overridden: false });
    expect(v.rules.find((r) => r.key === 'rule:signup')).toMatchObject({ default: 2, current: 2 });

    const put = (changes: unknown, reason = '调价') => req('PUT', '/v1/admin/pricing', boss.token, { changes, reason });
    expect((await put({ 'rule:signup': 3 }, '')).status).toBe(400);
    expect((await put({ 'price:model:deep': { beans: 0, uses: 10 } })).status).toBe(400);
    expect((await put({ 'price:model:groq': { beans: 1, uses: 10 } })).status).toBe(400);
    expect((await put({ 'price:notes:groq': { beans: 1, uses: 10 } })).status).toBe(400);
    expect((await put({ 'price:model:nope': { beans: 1, uses: 10 } })).status).toBe(400);
    expect((await put({ 'plan:personal:ultra': 10 })).status).toBe(400); // 未开放的套餐
    // 有一项不合法时整批不写入
    expect((await put({ 'rule:signup': 5, 'shop:chat_group_slot': 0 })).status).toBe(400);
    expect(((await (await app.request('/v1/pricing')).json()) as PricingInfo).rules.signup).toBe(2);
  });

  it.skipIf(!CHAT_MODULE)('修改后立即生效：价格表、注册礼、套餐赠豆、兑换价；扣豆按新价格；记录操作人；可恢复缺省', async () => {
    const boss = (await (await app.request('/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'boss@example.com', password: 'password123', client: 'device' }) })).json()) as { token: string };
    const r = (await (
      await req('PUT', '/v1/admin/pricing', boss.token, {
        changes: { 'price:model:deep': { beans: 2, uses: 5 }, 'price:search': null, 'rule:signup': 5, 'plan:personal:pro': 50, 'shop:chat_group_slot': 4 },
        reason: '内测调价',
      })
    ).json()) as AdminPricing & { changed: number };
    expect(r.changed).toBe(5);
    expect(r.log[0]).toMatchObject({ reason: '内测调价', operator: 'boss@example.com' });

    const pub = (await (await app.request('/v1/pricing')).json()) as PricingInfo;
    expect(pub.prices.map((p) => [p.item, p.price])).toEqual([
      ['model:deep', { beans: 2, uses: 5 }],
      ['notes:deep', { beans: 1, uses: 10 }], // 只改了对话价格，纪要价格不变
      ['tts:flash25', { beans: 1, uses: 15 }],
    ]); // 联网搜索改为免费
    expect(pub.rules.signup).toBe(5);
    expect(pub.plan_beans['personal.pro']).toBe(50);
    expect(pub.shop.find((s) => s.item === 'chat_group_slot')?.beans).toBe(4);
    const models = ((await (await app.request('/v1/ai/platform-models')).json()) as { models: { id: string; price: unknown }[] }).models;
    expect(models.find((m) => m.id === 'deep')?.price).toEqual({ beans: 2, uses: 5 });

    // 新用户得到 5 豆；用付费模型按新单价扣豆
    const n = await user('new@example.com');
    const g = (await (await req('POST', '/v1/chat/groups', n.token, { name: '群' })).json()) as ChatGroupDetail;
    await req('PUT', `/v1/chat/groups/${g.id}`, n.token, { ai_model_id: 'platform:deep' });
    await req('POST', `/v1/chat/groups/${g.id}/messages`, n.token, { content: '@AI 你好' });
    for (let i = 0; i < 100; i++) {
      const ai = ((await (await req('GET', `/v1/chat/groups/${g.id}/messages`, n.token)).json()) as { messages: ChatMessage[] }).messages.filter((x) => x.sender === 'ai' && x.status === 'done');
      if (ai.length) break;
      await new Promise((res) => setTimeout(res, 20));
    }
    const b = (await (await req('GET', '/v1/beans', n.token)).json()) as BeansSummary;
    expect(b.own).toBe(4.6); // 2 豆 / 5 次 → 每次 0.40 豆
    expect(b.rules.signup).toBe(5);

    // 恢复缺省
    const back = (await (await req('PUT', '/v1/admin/pricing', boss.token, { changes: { 'price:model:deep': 'default', 'rule:signup': 'default' }, reason: '恢复' })).json()) as AdminPricing;
    expect(back.prices.find((p) => p.key === 'price:model:deep')).toMatchObject({ current: { beans: 1, uses: 10 }, overridden: false });
    expect(back.rules.find((x) => x.key === 'rule:signup')).toMatchObject({ current: 2, overridden: false });

    // 调价后下一次使用即按新单价：1 豆 / 3 次 → 每次 0.33 豆
    await req('PUT', '/v1/admin/pricing', boss.token, { changes: { 'price:model:deep': { beans: 1, uses: 3 } }, reason: '成本上涨' });
    await req('POST', `/v1/chat/groups/${g.id}/messages`, n.token, { content: '@AI 再来' });
    for (let i = 0; i < 100; i++) {
      const ai = ((await (await req('GET', `/v1/chat/groups/${g.id}/messages`, n.token)).json()) as { messages: ChatMessage[] }).messages.filter((x) => x.sender === 'ai' && x.status === 'done');
      if (ai.length > 1) break;
      await new Promise((res) => setTimeout(res, 20));
    }
    const b2 = (await (await req('GET', '/v1/beans', n.token)).json()) as BeansSummary;
    expect(b2.own).toBe(4.27);

    // 调价公告：同一项多次修改合并（改回原样的不显示）；别人的套餐（PRO）不显示
    expect(b2.notices.map((x) => [x.key, x.from, x.to, x.worse])).toEqual([
      ['price:model:deep', { beans: 1, uses: 10 }, { beans: 1, uses: 3 }, true],
      ['shop:chat_group_slot', 3, 4, true],
      ['price:search', { beans: 1, uses: 10 }, null, false],
    ]);
    expect(b2.notices[0]).toMatchObject({ name: 'DeepThink', kind: 'price', item: 'model:deep' });

    // 纪要按自己的价格扣豆（与对话价格无关）：1 豆 / 2 次 → 每份 0.50 豆
    await req('PUT', '/v1/admin/pricing', boss.token, { changes: { 'price:notes:deep': { beans: 1, uses: 2 } }, reason: '纪要单独定价' });
    const pm = ((await (await app.request('/v1/ai/platform-models')).json()) as { models: { id: string; price: unknown; notes_price: unknown }[] }).models.find((m) => m.id === 'deep');
    expect(pm).toMatchObject({ price: { beans: 1, uses: 3 }, notes_price: { beans: 1, uses: 2 } });
    const d = (await (await req('PUT', `/v1/chat/groups/${g.id}`, n.token, { notes_model_id: 'platform:deep' })).json()) as ChatGroupDetail;
    expect(d.notes_model.price).toEqual({ beans: 1, uses: 2 });
    for (const text of ['第一条', '第二条', '第三条']) await req('POST', `/v1/chat/groups/${g.id}/messages`, n.token, { content: text });
    expect((await req('POST', `/v1/chat/groups/${g.id}/notes`, n.token)).status).toBe(200);
    for (let i = 0; i < 100; i++) {
      const done = ((await (await req('GET', `/v1/chat/groups/${g.id}/messages`, n.token)).json()) as { messages: ChatMessage[] }).messages.some((x) => x.kind === 'notes' && x.status === 'done');
      if (done) break;
      await new Promise((res) => setTimeout(res, 20));
    }
    const b3 = (await (await req('GET', '/v1/beans', n.token)).json()) as BeansSummary;
    expect(b3.own).toBe(3.77);
    expect(b3.ledger[0]).toMatchObject({ item: 'notes:deep', delta: -0.5, note: '纪要 · DeepThink' });
  });
});
