import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdminLedgerEntry, AdminUserRow, BeansSummary } from '@meshwiki/schema';
import { createApp } from '../src/app';
import { openDb, type Db } from '../src/db';

let db: Db;
let app: ReturnType<typeof createApp>;
beforeAll(async () => {
  db = await openDb();
  app = createApp({ db, publicUrl: 'https://mw.test', now: () => 1_700_000_000_000, limits: { registerPerIp: 100 }, admins: [' Boss@Example.com '], secret: randomBytes(32) });
});
afterAll(() => db.close());

const h = (t: string) => ({ 'content-type': 'application/json', authorization: `Bearer ${t}` });
const req = (method: string, path: string, t: string, body?: unknown) => app.request(path, { method, headers: h(t), body: body === undefined ? undefined : JSON.stringify(body) });
async function user(email: string, name: string) {
  const r = await app.request('/v1/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'password123', client: 'device', display_name: name }) });
  return (await r.json()) as { token: string; account: { id: string } };
}
type Detail = { account: { email: string }; beans: BeansSummary; ledger: AdminLedgerEntry[] };

describe('管理后台', () => {
  it('只有配置里的管理员能进入；/v1/me 标出 is_admin', async () => {
    const boss = await user('boss@example.com', '老板');
    const u = await user('alice@example.com', '爱丽丝');
    const me = async (t: string) => ((await (await req('GET', '/v1/me', t)).json()) as { account: { is_admin: boolean } }).account.is_admin;
    expect(await me(boss.token)).toBe(true);
    expect(await me(u.token)).toBe(false);
    expect((await req('GET', '/v1/admin/users', u.token)).status).toBe(403);
    expect((await req('POST', `/v1/admin/users/${u.account.id}/beans`, u.token, { delta: 100, reason: '自己加' })).status).toBe(403);
    expect((await app.request('/v1/admin/users')).status).toBe(401);
  });

  it('用户列表与搜索（邮箱 / 名称 / Mesh ID）', async () => {
    const boss = await user('boss2@example.com', 'x'); // 不是管理员
    expect((await req('GET', '/v1/admin/users', boss.token)).status).toBe(403);
    const login = await app.request('/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'boss@example.com', password: 'password123', client: 'device' }) });
    const { token } = (await login.json()) as { token: string };
    const all = (await (await req('GET', '/v1/admin/users', token)).json()) as { users: AdminUserRow[]; total: number };
    expect(all.total).toBe(3);
    expect(all.users.find((x) => x.email === 'boss2@example.com')).toMatchObject({ own: 2, plan: 'free' });
    const byName = (await (await req('GET', `/v1/admin/users?q=${encodeURIComponent('爱丽')}`, token)).json()) as { users: AdminUserRow[] };
    expect(byName.users.map((x) => x.email)).toEqual(['alice@example.com']);
    const alice = byName.users[0]!;
    const byId = (await (await req('GET', `/v1/admin/users?q=${alice.mesh_id}`, token)).json()) as { users: AdminUserRow[] };
    expect(byId.users.map((x) => x.email)).toEqual(['alice@example.com']);
    expect(((await (await req('GET', '/v1/admin/users?q=%25', token)).json()) as { total: number }).total).toBe(0); // % 不作通配符
  });

  it('增减自有豆：必须填原因、不能扣成负数，流水记录操作人；用户自己看不到操作人', async () => {
    const login = await app.request('/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'boss@example.com', password: 'password123', client: 'device' }) });
    const { token } = (await login.json()) as { token: string };
    const alice = ((await (await req('GET', '/v1/admin/users?q=alice', token)).json()) as { users: AdminUserRow[] }).users[0]!;
    const adj = (body: unknown) => req('POST', `/v1/admin/users/${alice.id}/beans`, token, body);
    expect((await adj({ delta: 10 })).status).toBe(400);
    expect((await adj({ delta: 0, reason: 'x' })).status).toBe(400);
    expect((await adj({ delta: 1.5, reason: 'x' })).status).toBe(400);
    expect((await adj({ delta: -3, reason: '扣多了' })).status).toBe(400); // 只有 2 豆
    const d = (await (await adj({ delta: 10, reason: '内测奖励' })).json()) as Detail;
    expect(d.beans.own).toBe(12);
    expect(d.ledger.find((e) => e.reason === 'admin')).toMatchObject({ delta: 10, note: '内测奖励', operator: 'boss@example.com' });
    const d2 = (await (await adj({ delta: -12, reason: '回收' })).json()) as Detail;
    expect(d2.beans.own).toBe(0);
    expect((await req('GET', '/v1/admin/users/nope', token)).status).toBe(404);
    // 管理员自己的“我的MESH豆”里不出现给别人的调整
    const mine = (await (await req('GET', '/v1/beans', token)).json()) as BeansSummary;
    expect(mine.ledger.every((e) => e.reason !== 'admin')).toBe(true);
  });

  it('/account 可被本站嵌入（MeshChat 弹窗），/app 与 /admin 不可', async () => {
    const csp = async (p: string) => (await app.request(p)).headers.get('content-security-policy') ?? '';
    expect(await csp('/account')).toContain("frame-ancestors 'self'");
    expect(await csp('/app')).toContain("frame-ancestors 'none'");
    expect(await csp('/admin')).toContain("frame-ancestors 'none'");
  });

  it('修改用户套餐：只有管理员；需要原因；有效期按天；记录操作人；改回 FREE', async () => {
    // 管理员账号在第一个用例里已注册：登录拿令牌
    const admin = (await (await app.request('/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'boss@example.com', password: 'password123', client: 'device' }) })).json()) as { token: string };
    const u = await user('planuser@example.com', '套餐用户');
    type PD = { plan: { tier: string; set_tier: string; expires_at: number | null; changes: { to_tier: string; operator: string | null; reason: string }[] } };
    const set = (t: string, body: unknown) => req('POST', `/v1/admin/users/${u.account.id}/plan`, t, body);
    expect((await set(u.token, { tier: 'pro', days: 30, reason: '自己升' })).status).toBe(403);
    expect((await set(admin.token, { tier: 'pro', days: 30 })).status).toBe(400);
    expect((await set(admin.token, { tier: 'ultra', reason: 'x' })).status).toBe(400);
    const d = (await (await set(admin.token, { tier: 'pro', days: 30, reason: '活动赠送' })).json()) as PD;
    expect(d.plan).toMatchObject({ tier: 'pro', set_tier: 'pro', expires_at: 1_700_000_000_000 + 30 * 86_400_000 });
    expect(d.plan.changes[0]).toMatchObject({ to_tier: 'pro', reason: '活动赠送', operator: 'boss@example.com' });
    const me = (await (await req('GET', '/v1/me', u.token)).json()) as { plan: { tier: string } };
    expect(me.plan.tier).toBe('pro');
    const back = (await (await set(admin.token, { tier: 'free', reason: '到期回收' })).json()) as PD;
    expect(back.plan).toMatchObject({ tier: 'free', expires_at: null });
    expect(back.plan.changes).toHaveLength(2);
  });

  it('重置密码：自动生成或指定，原来的登录全部失效，记录原因与操作人', async () => {
    const login = async (email: string, password: string) =>
      app.request('/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, client: 'device' }) });
    const boss = ((await (await login('boss@example.com', 'password123')).json()) as { token: string }).token;
    const u = await user('carol@example.com', '卡罗');
    const path = `/v1/admin/users/${u.account.id}/password`;
    // 非管理员不能重置；原因必填；长度检查
    expect((await req('POST', path, u.token, { reason: 'x' })).status).toBe(403);
    expect((await req('POST', path, boss, {})).status).toBe(400);
    expect((await req('POST', path, boss, { password: 'short', reason: '忘记密码' })).status).toBe(400);
    expect((await req('POST', '/v1/admin/users/nope/password', boss, { reason: '忘记密码' })).status).toBe(404);

    // 自动生成临时密码：只返回一次；旧密码、旧登录失效，新密码能登录
    const r = (await (await req('POST', path, boss, { reason: '用户忘记密码' })).json()) as { password: string; actions: { kind: string; reason: string; operator: string }[] };
    expect(r.password).toMatch(/^[A-Za-z2-9]{12}$/);
    expect(r.actions[0]).toMatchObject({ kind: 'password_reset', reason: '用户忘记密码', operator: 'boss@example.com' });
    expect((await req('GET', '/v1/me', u.token)).status).toBe(401);
    expect((await login('carol@example.com', 'password123')).status).toBe(401);
    expect((await login('carol@example.com', r.password)).status).toBe(200);

    // 管理员指定新密码：不回显
    const r2 = (await (await req('POST', path, boss, { password: 'newpass-888', reason: '用户要求' })).json()) as { password: string | null; actions: unknown[] };
    expect(r2.password).toBeNull();
    expect(r2.actions).toHaveLength(2);
    expect((await login('carol@example.com', 'newpass-888')).status).toBe(200);
  });
});
