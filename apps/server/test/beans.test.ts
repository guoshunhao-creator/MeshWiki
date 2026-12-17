import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isReservedMeshId, meshIdTier, nextMeshId, type BeansSummary, type ChatGroupDetail, type ChatMessage } from '@meshwiki/schema';
import { createApp } from '../src/app';
import { mockLlm, type LlmProvider } from '../src/ai/llm';
import { openDb, type Db } from '../src/db';
import { CHAT_MODULE } from '../src/chat';

describe('Mesh ID 号段', () => {
  it('跳过系统号与靓号；6 位数不保留', () => {
    expect(isReservedMeshId(10_000)).toBe(true);
    expect(isReservedMeshId(10_001)).toBe(false);
    for (const n of [16_666, 66_661, 28_888, 99_990, 66_666, 88_888, 99_999]) expect(isReservedMeshId(n)).toBe(true);
    expect(isReservedMeshId(16_686)).toBe(false);
    expect(isReservedMeshId(166_666)).toBe(false);
    expect(nextMeshId(0)).toBe(10_001);
    expect(nextMeshId(16_665)).toBe(16_667);
    expect(nextMeshId(66_659)).toBe(66_670); // 66660–66669 都含 6666
    expect(nextMeshId(99_998)).toBe(100_000);
    expect(meshIdTier(88_888)).toBe('vvip');
    expect(meshIdTier(18_888)).toBe('vip');
    expect(meshIdTier(10_002)).toBeNull();
  });
});

const fake = (model: string): LlmProvider => ({
  name: 'openai',
  model,
  generate: async (m, o, onText) => {
    const r = await mockLlm({ delayMs: 0 }).generate(m, o, onText);
    return { ...r, text: `【${model}】${r.text}`, model };
  },
});

let db: Db;
let app: ReturnType<typeof createApp>;
let clock = 1_700_000_000_000;
const ADMIN = 'admin-token-for-test';
beforeAll(async () => {
  db = await openDb();
  app = createApp({
    db,
    publicUrl: 'https://mw.test',
    now: () => clock,
    limits: { registerPerIp: 1000 },
    adminToken: ADMIN,
    chatModels: {
      models: [
        { id: 'groq', name: 'Groq', llm: fake('gpt-oss') },
        { id: 'deep', name: 'DeepThink', llm: fake('deep-r1'), price: { beans: 1, uses: 10 } },
      ],
      defaultId: 'groq',
    },
    secret: randomBytes(32),
  });
});
afterAll(() => db.close());

const h = (t: string) => ({ 'content-type': 'application/json', authorization: `Bearer ${t}` });
const req = (method: string, path: string, t: string, body?: unknown) => app.request(path, { method, headers: h(t), body: body === undefined ? undefined : JSON.stringify(body) });
async function user(email: string, cookie?: string) {
  const r = await app.request('/v1/auth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify({ email, password: 'password123', client: 'device', display_name: email.split('@')[0] }),
  });
  return (await r.json()) as { token: string; account: { id: string } };
}
const beans = async (token: string) => (await (await req('GET', '/v1/beans', token)).json()) as BeansSummary;
const admin = (path: string, body: unknown) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-mw-admin': ADMIN }, body: JSON.stringify(body) });
/** 打开邀请链接（未登录），返回服务器写下的邀请码 Cookie */
async function openInvite(code: string): Promise<string> {
  const r = await app.request(`/v1/chat/invites/${code}`);
  const set = r.headers.get('set-cookie') ?? '';
  return /mw_ref=([^;]+)/.exec(set)![0];
}
async function aiReplies(token: string, group: string, n: number): Promise<ChatMessage[]> {
  let ai: ChatMessage[] = [];
  for (let i = 0; i < 100; i++) {
    ai = ((await (await req('GET', `/v1/chat/groups/${group}/messages`, token)).json()) as { messages: ChatMessage[] }).messages.filter((x) => x.sender === 'ai' && x.status === 'done');
    if (ai.length >= n) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  return ai;
}

describe('MESH豆', () => {
  it('注册：Mesh ID 按顺序发放，注册礼 2 豆', async () => {
    const a = await user('b-1@example.com');
    const b = await user('b-2@example.com');
    const sa = await beans(a.token);
    const sb = await beans(b.token);
    expect(sa.mesh_id).toBe(10_001);
    expect(sb.mesh_id).toBe(10_002);
    expect(sa.own).toBe(2);
    expect(sa.ledger.find((e) => e.reason === 'signup')).toMatchObject({ delta: 2, bucket: 'own' });
    expect(sa.plan).toEqual({ monthly: 0, left: 0 });
    expect(((await (await req('GET', '/v1/me', a.token)).json()) as { account: { mesh_id: number } }).account.mesh_id).toBe(10_001);
  });

  it.skipIf(!CHAT_MODULE)('邀请：好友经邀请链接注册奖励 2 豆，首次 @AI 再奖励 2 豆；每天最多 5 次奖励', async () => {
    const inviter = await user('inv@example.com');
    const g = (await (await req('POST', '/v1/chat/groups', inviter.token, { name: '邀请群' })).json()) as ChatGroupDetail;
    const { code } = (await (await req('POST', `/v1/chat/groups/${g.id}/invites`, inviter.token)).json()) as { code: string };

    const friend = await user('friend@example.com', await openInvite(code));
    let s = await beans(inviter.token);
    expect(s.own).toBe(4);
    expect(s.invite).toMatchObject({ invited: 1, activated: 0, today: 1, per_day: 5 });
    expect(s.ledger.find((e) => e.reason === 'invite_signup')).toMatchObject({ delta: 2, note: 'friend' });

    // 好友入群并 @AI，得到正常回复后奖励邀请人；再次 @AI 不重复奖励
    await req('POST', `/v1/chat/invites/${code}/join`, friend.token, {});
    await req('POST', `/v1/chat/groups/${g.id}/messages`, friend.token, { content: '@AI 你好' });
    await aiReplies(friend.token, g.id, 1);
    await req('POST', `/v1/chat/groups/${g.id}/messages`, friend.token, { content: '@AI 再问一次' });
    await aiReplies(friend.token, g.id, 2);
    s = await beans(inviter.token);
    expect(s.own).toBe(6);
    expect(s.invite).toMatchObject({ invited: 1, activated: 1, today: 2 });

    // 再邀请 4 人：只有 3 人得到奖励（当天共 5 次）
    for (let i = 0; i < 4; i++) await user(`more-${i}@example.com`, await openInvite(code));
    s = await beans(inviter.token);
    expect(s.invite).toMatchObject({ invited: 5, today: 5 });
    expect(s.own).toBe(12);
    // 第二天恢复
    clock += 86_400_000;
    await user('next-day@example.com', await openInvite(code));
    expect((await beans(inviter.token)).own).toBe(14);
    // 自己不能邀请自己：已登录时打开邀请链接不记录
    expect((await app.request(`/v1/chat/invites/${code}`, { headers: h(inviter.token) })).headers.get('set-cookie')).toBeNull();
  });

  it.skipIf(!CHAT_MODULE)('个人邀请链接：/chat/i/<Mesh ID> 记下推荐人，好友注册奖励推荐人；无效编号 404；已登录不记录', async () => {
    const inviter = await user('p-inv@example.com');
    const mesh = (await beans(inviter.token)).mesh_id!;
    const before = (await beans(inviter.token)).own;
    const r = await app.request(`/v1/chat/ref/${mesh}`);
    expect(await r.json()).toMatchObject({ inviter: 'p-inv', signed_in: false, self: false });
    const cookie = /mw_ref=([^;]+)/.exec(r.headers.get('set-cookie') ?? '')![0];
    expect(cookie).toBe(`mw_ref=mesh-${mesh}`);
    await user('p-friend@example.com', cookie);
    const s = await beans(inviter.token);
    expect(s.own).toBe(before + 2);
    expect(s.invite).toMatchObject({ invited: 1 });
    expect(s.ledger.find((e) => e.reason === 'invite_signup')).toMatchObject({ delta: 2, note: 'p-friend' });
    expect((await app.request('/v1/chat/ref/99999999')).status).toBe(404);
    const self = await app.request(`/v1/chat/ref/${mesh}`, { headers: h(inviter.token) });
    expect(self.headers.get('set-cookie')).toBeNull();
    expect(await self.json()).toMatchObject({ signed_in: true, self: true });
  });

  it.skipIf(!CHAT_MODULE)('付费模型：由 @AI 的人按单价付豆（1 豆 / 10 次 → 每次 0.10 豆）；余额不够一次时改用缺省的免费模型并注明余额', async () => {
    const owner = await user('pay-owner@example.com');
    const g = (await (await req('POST', '/v1/chat/groups', owner.token, { name: '付费群' })).json()) as ChatGroupDetail;
    const d = (await (await req('PUT', `/v1/chat/groups/${g.id}`, owner.token, { ai_model_id: 'platform:deep' })).json()) as ChatGroupDetail;
    expect(d.ai_model).toMatchObject({ platform_id: 'deep', price: { beans: 1, uses: 10 } });
    const list = ((await (await app.request('/v1/ai/platform-models')).json()) as { models: { id: string; price: unknown }[] }).models;
    expect(list.find((m) => m.id === 'deep')?.price).toEqual({ beans: 1, uses: 10 });

    await req('POST', `/v1/chat/groups/${g.id}/messages`, owner.token, { content: '@AI 第一问' });
    const [first] = await aiReplies(owner.token, g.id, 1);
    expect(first!.content.startsWith('【deep-r1】')).toBe(true);
    expect(first!.meta.paid).toBe(true);
    let s = await beans(owner.token);
    expect(s.own).toBe(1.9);
    expect(s.ledger[0]).toMatchObject({ reason: 'use', delta: -0.1, item: 'model:deep', note: 'DeepThink' });

    // 扣回 1 豆后剩 0.9 豆：正好再用 9 次
    await admin('/v1/admin/beans', { email: 'pay-owner@example.com', beans: -1, reason: '测试扣回' });
    for (let i = 0; i < 9; i++) {
      await req('POST', `/v1/chat/groups/${g.id}/messages`, owner.token, { content: `@AI 问题 ${i}` });
      await aiReplies(owner.token, g.id, i + 2);
    }
    s = await beans(owner.token);
    expect(s.own).toBe(0);
    await req('POST', `/v1/chat/groups/${g.id}/messages`, owner.token, { content: '@AI 没豆了' });
    const last = (await aiReplies(owner.token, g.id, 11)).at(-1)!;
    expect(last.content.startsWith('【gpt-oss】')).toBe(true);
    expect(last.meta.fallback).toEqual({ from: 'DeepThink', reason: 'beans', left: 0, need: 0.1 });
  });

  it.skipIf(!CHAT_MODULE)('兑换群聊槽位：3 豆 +1 个群；豆不够 402；套餐赠豆当月有效、先于自有豆扣', async () => {
    const u = await user('slot@example.com');
    // FREE 套餐 3 个群
    for (let i = 0; i < 3; i++) expect((await req('POST', '/v1/chat/groups', u.token, { name: `群${i}` })).status).toBe(200);
    expect((await req('POST', '/v1/chat/groups', u.token, { name: '第四个' })).status).toBe(402);
    expect((await req('POST', '/v1/beans/buy', u.token, { item: 'chat_group_slot' })).status).toBe(402); // 只有 2 豆
    await admin('/v1/admin/beans', { email: 'slot@example.com', beans: 1, reason: '活动' });
    const after = (await (await req('POST', '/v1/beans/buy', u.token, { item: 'chat_group_slot' })).json()) as BeansSummary;
    expect(after.own).toBe(0);
    expect(after.extra_chat_groups).toBe(1);
    expect((await req('POST', '/v1/chat/groups', u.token, { name: '第四个' })).status).toBe(200);
    expect((await req('POST', '/v1/beans/buy', u.token, { item: 'storage_gb' })).status).toBe(402); // 未开放

    // PRO 每月 30 套餐豆：先扣套餐豆
    await admin('/v1/admin/plan', { kind: 'account', email: 'slot@example.com', tier: 'pro' });
    await admin('/v1/admin/beans', { email: 'slot@example.com', beans: 5 });
    const s = (await (await req('POST', '/v1/beans/buy', u.token, { item: 'chat_group_slot' })).json()) as BeansSummary;
    expect(s.plan).toEqual({ monthly: 30, left: 27 });
    expect(s.own).toBe(5);
  });

  it('授予靓号：原编号作废，不再分配', async () => {
    const u = await user('vip@example.com');
    const before = (await beans(u.token)).mesh_id!;
    expect((await admin('/v1/admin/mesh-id', { email: 'vip@example.com', mesh_id: 18_888 })).status).toBe(200);
    expect((await beans(u.token)).mesh_id).toBe(18_888);
    await user('vip-other@example.com');
    expect((await admin('/v1/admin/mesh-id', { email: 'vip-other@example.com', mesh_id: 18_888 })).status).toBe(400);
    const next = await user('after-vip@example.com');
    expect((await beans(next.token)).mesh_id).toBeGreaterThan(before);
  });
});
