import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdminRuntime, AdminStats, ChatGroupDetail, ChatMessage } from '@meshwiki/schema';
import { createApp } from '../src/app';
import { mockLlm } from '../src/ai/llm';
import { openDb, type Db } from '../src/db';
import { activityKinds } from '../src/stats';
import { CHAT_MODULE } from '../src/chat';

let db: Db;
let app: ReturnType<typeof createApp>;
const clock = 1_700_000_000_000;
beforeAll(async () => {
  db = await openDb();
  app = createApp({ db, publicUrl: 'https://mw.test', now: () => clock, limits: { registerPerIp: 100 }, admins: ['boss@example.com'], chatLlm: mockLlm({ delayMs: 0 }), secret: randomBytes(32) });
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
const cookieOf = (r: Response, name: string) => new RegExp(`${name}=([^;]+)`).exec(r.headers.get('set-cookie') ?? '')?.[0] ?? '';
async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  let v = await fn();
  for (let i = 0; i < 100 && !ok(v); i++) {
    await new Promise((r) => setTimeout(r, 20));
    v = await fn();
  }
  return v;
}

describe('数据与运行', () => {
  it('活跃行为按接口判断', () => {
    expect(activityKinds('GET', '/v1/me')).toBe(1);
    expect(activityKinds('POST', '/v1/chat/groups/abcdefgh/messages')).toBe(1 | 2);
    expect(activityKinds('GET', '/v1/chat/groups/abcdefgh/messages')).toBe(1);
    expect(activityKinds('GET', '/v1/w/ws1/contributions')).toBe(1 | 8);
    expect(activityKinds('GET', '/v1/shares')).toBe(1);
  });

  it.skipIf(!CHAT_MODULE)('邀请漏斗、活跃、多人群聊、付费墙与运行状态', async () => {
    const boss = await user('boss@example.com');
    const owner = await user('owner@example.com');
    const g = (await (await req('POST', '/v1/chat/groups', owner.token, { name: '统计群' })).json()) as ChatGroupDetail;
    const { code } = (await (await req('POST', `/v1/chat/groups/${g.id}/invites`, owner.token)).json()) as { code: string };

    // 两位未登录访客打开邀请页（同一访客重复打开只算一次）
    const v1 = await app.request(`/v1/chat/invites/${code}`);
    const vid1 = cookieOf(v1, 'mw_vid');
    const ref = cookieOf(v1, 'mw_ref');
    expect(vid1).toBeTruthy();
    await app.request(`/v1/chat/invites/${code}`, { headers: { cookie: vid1 } });
    const v2 = await app.request(`/v1/chat/invites/${code}`);
    // 第一位注册（经邀请）、入群并 @AI
    const friend = await user('friend@example.com', `${ref}; ${vid1}`);
    await req('POST', `/v1/chat/invites/${code}/join`, friend.token, {});
    await req('POST', `/v1/chat/groups/${g.id}/messages`, friend.token, { content: '@AI 你好' });
    // 第二位以访客身份入群发言
    const j = await app.request(`/v1/chat/invites/${code}/join`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-mw-csrf': '1', cookie: cookieOf(v2, 'mw_vid') }, body: JSON.stringify({ display_name: '路人' }) });
    expect(j.status).toBe(200);
    await app.request(`/v1/chat/groups/${g.id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-mw-csrf': '1', cookie: cookieOf(j, 'mc_guest') }, body: JSON.stringify({ content: '我是访客' }) });
    await req('POST', `/v1/chat/groups/${g.id}/messages`, owner.token, { content: '欢迎' });
    await until(
      async () => ((await (await req('GET', `/v1/chat/groups/${g.id}/messages`, friend.token)).json()) as { messages: ChatMessage[] }).messages.filter((m) => m.sender === 'ai' && m.status === 'done'),
      (x) => x.length > 0,
    );
    // 免费套餐最多 3 个群：第 4 个被拦截，记为付费墙曝光
    for (let i = 0; i < 3; i++) await req('POST', '/v1/chat/groups', owner.token, { name: `群${i}` });
    // 心跳：累计有效停留
    expect((await req('POST', '/v1/activity/ping', friend.token, { client: 'chat' })).status).toBe(200);
    await req('POST', '/v1/activity/ping', friend.token, { client: 'chat' }); // 50 秒内重复不计

    // 只有管理员能看
    expect((await req('GET', '/v1/admin/stats', owner.token)).status).toBe(403);
    const get = async (q = '') => (await (await req('GET', `/v1/admin/stats${q}`, boss.token)).json()) as AdminStats;
    const s = await until(get, (x) => x.engagement.ai_mentions.cur === 1 && x.acquisition.activation_invited.cur === 1 && x.monetization.paywall.length > 0);
    expect(s.range.days).toBe(30);
    expect(s.dates).toHaveLength(30);
    expect(s.acquisition.registrations.cur).toBe(3);
    expect(s.acquisition.invited.cur).toBe(1);
    expect(s.acquisition.landing_uv.cur).toBe(2);
    expect(s.acquisition.cvr.cur).toBe(0.5);
    expect(s.acquisition.activation_invited.cur).toBe(1);
    expect(s.acquisition.funnel).toMatchObject({ landing: 2, joined_guest: 1, joined_account: 1, registered: 1, activated: 1 });
    expect(s.acquisition.top_inviters[0]).toMatchObject({ name: 'owner', invited: 1, activated: 1 });
    expect(s.acquisition.series.registrations.at(-1)).toBe(3);
    expect(s.engagement.messages.cur).toBe(3);
    expect(s.engagement.guest_speakers.cur).toBe(1);
    expect(s.engagement.active_groups.cur).toBe(1);
    expect(s.engagement.multi_human_ratio.cur).toBe(1);
    expect(s.engagement.mau.cur).toBe(2); // owner、friend 发过消息；boss 只是访问
    expect(s.engagement.seconds.cur).toBe(30); // 60 秒 / 2 个活跃人天
    expect(s.economy.issued.cur).toBe(2 * 3 + 2 + 2); // 注册礼 ×3 + 邀请注册 + 首次 @AI
    expect(s.economy.by_reason.find((r) => r.reason === 'signup')?.beans).toBe(6);
    expect(s.monetization.personal_tiers.free).toBe(3);
    expect(s.monetization.paywall).toEqual([{ trigger: 'plan_limit:chatGroups', count: 1, users: 1 }]);
    expect(s.acquisition.registrations.prev).toBe(0);

    // 场景：都不属于组织
    const ent = await get('?scope=enterprise&days=7');
    expect(ent.range).toMatchObject({ days: 7, scope: 'enterprise' });
    expect(ent.acquisition.registrations.cur).toBe(0);
    expect(ent.engagement.messages.cur).toBe(0);

    const rt = (await (await req('GET', '/v1/admin/runtime', boss.token)).json()) as AdminRuntime;
    expect(rt.ai24h).toMatchObject({ calls: 1, errors: 0 });
    expect(rt.tables.accounts).toBe(3);
    expect(rt.config).toMatchObject({ models: 1, search: false });
    expect(rt.server.rss).toBeGreaterThan(0);
    expect((await req('GET', '/v1/admin/runtime', owner.token)).status).toBe(403);
  });
});
