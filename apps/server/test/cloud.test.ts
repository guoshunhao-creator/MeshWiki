import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SHARE_SCHEMA, type ShareSnapshot } from '@meshwiki/schema';
import { generateDeviceKey, signRequest, type DeviceKey } from '@meshwiki/share';
import { createApp } from '../src/app';
import { openDb, type Db } from '../src/db';

const snap = (title = '主题分享'): ShareSnapshot => ({
  schema: SHARE_SCHEMA,
  title,
  note_md: '',
  created_at: 1,
  sources: [
    { platform: 'chatgpt', source_type: 'ai_chat', title: '会话一', url: null, captured_at: 1 },
    { platform: 'gemini', source_type: 'ai_chat', title: '会话二', url: null, captured_at: 2 },
  ],
  items: [
    { role: 'user', content_md: '问一', content_format: 'markdown', model_name: null, author: null, source_index: 0 },
    { role: 'user', content_md: '问二', content_format: 'markdown', model_name: null, author: null, source_index: 1 },
  ],
});

let db: Db;
let app: ReturnType<typeof createApp>;
const clock = 1_000_000_000_000;
let device: DeviceKey;

beforeAll(async () => {
  db = await openDb();
  app = createApp({ db, publicUrl: 'https://mw.test', now: () => clock, limits: { registerPerIp: 100 }, adminToken: 'admin-secret' });
  device = (await generateDeviceKey()).key;
});
afterAll(() => db.close());

const json = (body: unknown, headers: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
});
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

async function register(email: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  const r = await app.request('/v1/auth/register', json({ email, password: 'password123', client: 'device', ...extra }, headers));
  expect(r.status).toBe(200);
  return (await r.json()) as { token: string; account: { id: string }; device_linked: boolean; migrated_shares: number };
}

async function call(method: string, path: string, token: string, body?: unknown) {
  return app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...bearer(token) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe('云端 v1：账号', () => {
  it('注册、重复注册、登录、密码错误、退出', async () => {
    const a = await register('Alice@Example.com');
    expect(a.token).toBeTruthy();
    expect((await app.request('/v1/auth/register', json({ email: 'alice@example.com', password: 'password123' }))).status).toBe(409);
    expect((await app.request('/v1/auth/register', json({ email: 'bad', password: 'password123' }))).status).toBe(400);
    expect((await app.request('/v1/auth/register', json({ email: 'x@y.com', password: 'short' }))).status).toBe(400);
    expect((await app.request('/v1/auth/login', json({ email: 'alice@example.com', password: 'wrong-password' }))).status).toBe(401);
    const login = await app.request('/v1/auth/login', json({ email: 'ALICE@example.com', password: 'password123', client: 'device' }));
    expect(login.status).toBe(200);
    const { token } = (await login.json()) as { token: string };
    expect((await call('GET', '/v1/me', token)).status).toBe(200);
    await call('POST', '/v1/auth/logout', token);
    expect((await call('GET', '/v1/me', token)).status).toBe(401);
  });

  it('扩展登录时带设备签名：绑定设备，迁入该设备发布过的分享；之后列表包含账号下的分享', async () => {
    // 未登录时发布一个分享
    const text = JSON.stringify({ snapshot: snap('设备分享') });
    const h = await signRequest(device, 'POST', '/v1/shares', text, clock);
    expect((await app.request('/v1/shares', { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: text })).status).toBe(201);
    // 带签名登录（注册）
    const body = JSON.stringify({ email: 'dev@example.com', password: 'password123', client: 'device', device_name: 'Mac Chrome' });
    const sig = await signRequest(device, 'POST', '/v1/auth/register', body, clock);
    const r = await app.request('/v1/auth/register', { method: 'POST', headers: { 'content-type': 'application/json', ...sig }, body });
    const reg = (await r.json()) as { token: string; device_linked: boolean; migrated_shares: number };
    expect(reg).toMatchObject({ device_linked: true, migrated_shares: 1 });
    // 另一台设备登录同一账号，也能在“我的分享”看到
    const other = (await generateDeviceKey()).key;
    const lh = await signRequest(other, 'GET', '/v1/shares', '', clock);
    const list = await app.request('/v1/shares', { headers: { ...lh, ...bearer(reg.token) } });
    const { shares } = (await list.json()) as { shares: Array<{ title: string }> };
    expect(shares.map((s) => s.title)).toContain('设备分享');
    // 云端网页“我的分享”：本人可改标题，其他账号不行
    type Mine = { shares: Array<{ id: string; title: string }> };
    const id = ((await (await call('GET', '/v1/account/shares', reg.token)).json()) as Mine).shares[0]!.id;
    const stranger = (await register('stranger@example.com')).token;
    expect((await call('PUT', `/v1/account/shares/${id}`, stranger, { title: '别人改' })).status).toBe(404);
    expect((await call('PUT', `/v1/account/shares/${id}`, reg.token, { title: ' ' })).status).toBe(400);
    expect((await call('PUT', `/v1/account/shares/${id}`, reg.token, { title: '真正的主题' })).status).toBe(200);
    expect(((await (await call('GET', '/v1/account/shares', reg.token)).json()) as Mine).shares[0]!.title).toBe('真正的主题');
    expect(((await (await app.request(`/v1/shares/${id}`)).json()) as { snapshot: ShareSnapshot }).snapshot.title).toBe('真正的主题');
  });

  it('网页用 Cookie 登录；Cookie 写请求缺少 x-mw-csrf 时视为未登录', async () => {
    const r = await app.request('/v1/auth/register', json({ email: 'web@example.com', password: 'password123', client: 'web' }));
    const cookie = r.headers.get('set-cookie')!;
    expect(cookie).toContain('mw_session=');
    expect(cookie).toContain('HttpOnly');
    const sid = cookie.split(';')[0]!;
    expect((await app.request('/v1/me', { headers: { cookie: sid } })).status).toBe(200);
    expect((await app.request('/v1/workspaces', json({ name: 'X' }, { cookie: sid }))).status).toBe(401);
    expect((await app.request('/v1/workspaces', json({ name: 'X' }, { cookie: sid, 'x-mw-csrf': '1' }))).status).toBe(201);
  });
});

describe('云端 v1：工作区', () => {
  let owner: string;
  let editor: string;
  let viewer: string;
  let outsider: string;
  let ws: string;

  beforeAll(async () => {
    owner = (await register('owner@example.com')).token;
    editor = (await register('editor@example.com')).token;
    viewer = (await register('viewer@example.com')).token;
    outsider = (await register('outsider@example.com')).token;
    const r = await call('POST', '/v1/workspaces', owner, { name: '团队' });
    ws = ((await r.json()) as { id: string }).id;
  });

  it('邀请与加入：编辑者只能邀请只读成员；失效的邀请不可用', async () => {
    const inv = (await (await call('POST', `/v1/workspaces/${ws}/invites`, owner, { role: 'editor', max_uses: 1 })).json()) as { code: string; url: string };
    expect(inv.url).toBe(`https://mw.test/join/${inv.code}`);
    expect(((await (await app.request(`/v1/invites/${inv.code}`)).json()) as { workspace: string; valid: boolean })).toMatchObject({ workspace: '团队', valid: true });
    expect((await call('POST', `/v1/invites/${inv.code}/accept`, editor)).status).toBe(200);
    // 用过一次即失效
    expect((await call('POST', `/v1/invites/${inv.code}/accept`, viewer)).status).toBe(404);
    expect((await call('POST', `/v1/workspaces/${ws}/invites`, editor, { role: 'editor' })).status).toBe(403);
    const vinv = (await (await call('POST', `/v1/workspaces/${ws}/invites`, editor, { role: 'viewer' })).json()) as { code: string };
    expect((await call('POST', `/v1/invites/${vinv.code}/accept`, viewer)).status).toBe(200);
    const me = (await (await call('GET', '/v1/me', viewer)).json()) as { workspaces: Array<{ id: string; role: string }> };
    expect(me.workspaces).toEqual([expect.objectContaining({ id: ws, role: 'viewer' })]);
  });

  it('共享内容：编辑者可共享与更新（版本递增），只读成员可看不可写，非成员不可见', async () => {
    const put = await call('PUT', `/v1/w/${ws}/contributions/topic:abc`, editor, { snapshot: snap() });
    expect(put.status).toBe(200);
    const again = (await (await call('PUT', `/v1/w/${ws}/contributions/topic:abc`, editor, { snapshot: snap('改过的') })).json()) as { id: string; version: number };
    expect(again.version).toBe(2);
    expect((await call('PUT', `/v1/w/${ws}/contributions/topic:x`, viewer, { snapshot: snap() })).status).toBe(403);
    expect((await call('PUT', `/v1/w/${ws}/contributions/topic:x`, editor, { snapshot: { bad: 1 } })).status).toBe(400);
    const list = (await (await call('GET', `/v1/w/${ws}/contributions`, viewer)).json()) as { contributions: Array<{ id: string; title: string; author: string; source_count: number; mine: boolean }> };
    expect(list.contributions).toEqual([expect.objectContaining({ title: '改过的', author: 'editor', source_count: 2, mine: false })]);
    expect((await call('GET', `/v1/w/${ws}/contributions/${again.id}`, viewer)).status).toBe(200);
    expect((await call('GET', `/v1/w/${ws}/contributions`, outsider)).status).toBe(404);
    // 改标题：只有共享者本人可以
    const titlePath = `/v1/w/${ws}/contributions/${again.id}/title`;
    expect((await call('PUT', titlePath, owner, { title: '别人改' })).status).toBe(404);
    expect((await call('PUT', titlePath, viewer, { title: '别人改' })).status).toBe(403);
    expect((await call('PUT', titlePath, outsider, { title: '别人改' })).status).toBe(404);
    expect((await call('PUT', titlePath, editor, { title: '' })).status).toBe(400);
    expect((await call('PUT', titlePath, editor, { title: '真正的主题' })).status).toBe(200);
    const one = (await (await call('GET', `/v1/w/${ws}/contributions/${again.id}`, viewer)).json()) as { title: string; snapshot: { title: string } };
    expect([one.title, one.snapshot.title]).toEqual(['真正的主题', '真正的主题']);
    expect((await call('GET', `/v1/w/${ws}/contributions/${again.id}`, outsider)).status).toBe(404);
    const where = (await (await call('GET', '/v1/contributions?local_key=topic:abc', editor)).json()) as { contributions: Array<{ workspace_name: string }> };
    expect(where.contributions.map((x) => x.workspace_name)).toEqual(['团队']);
    expect((await call('DELETE', `/v1/w/${ws}/contributions/topic:abc`, editor)).status).toBe(200);
    expect(((await (await call('GET', `/v1/w/${ws}/contributions`, owner)).json()) as { contributions: unknown[] }).contributions).toEqual([]);
  });

  it('成员管理：至少保留一位所有者；成员可自行退出；只有所有者能删除工作区', async () => {
    const me = (await (await call('GET', '/v1/me', owner)).json()) as { account: { id: string } };
    expect((await call('DELETE', `/v1/workspaces/${ws}/members/${me.account.id}`, owner)).status).toBe(409);
    const v = (await (await call('GET', '/v1/me', viewer)).json()) as { account: { id: string } };
    expect((await call('PUT', `/v1/workspaces/${ws}/members/${v.account.id}`, editor, { role: 'editor' })).status).toBe(403);
    expect((await call('PUT', `/v1/workspaces/${ws}/members/${v.account.id}`, owner, { role: 'editor' })).status).toBe(200);
    expect((await call('DELETE', `/v1/workspaces/${ws}/members/${v.account.id}`, viewer)).status).toBe(200);
    expect((await call('DELETE', `/v1/workspaces/${ws}`, editor)).status).toBe(403);
    expect((await call('DELETE', `/v1/workspaces/${ws}`, owner)).status).toBe(200);
    expect((await call('GET', `/v1/workspaces/${ws}`, owner)).status).toBe(404);
  });
});

describe('套餐：个人 FREE / PRO，企业组织；ULTRA / MAX 预留', () => {
  const admin = (body: unknown, token = 'admin-secret') => app.request('/v1/admin/plan', json(body, { 'x-mw-admin': token }));
  type MePlan = { plan: { scope: string; tier: string; label: string; usage: { workspaces: number }; limits: { workspaces: number } }; orgs: Array<{ id: string; plan: { label: string; usage: { workspaces: number; seats: number } } }> };

  it('套餐目录公开；ULTRA / MAX 预留为未开放', async () => {
    const r = (await (await app.request('/v1/plans')).json()) as { tiers: string[]; plans: { personal: Record<string, { available: boolean }>; enterprise: Record<string, { available: boolean }> } };
    expect(r.tiers).toEqual(['free', 'pro', 'ultra', 'max']);
    expect(r.plans.personal.pro!.available).toBe(true);
    expect(r.plans.personal.ultra!.available).toBe(false);
    expect(r.plans.enterprise.max!.available).toBe(false);
  });

  it('个人 FREE 工作区数受限（402 plan_limit）；管理员开通 PRO 后放开；过期回到 FREE', async () => {
    const t = (await register('plan@example.com')).token;
    let me = (await (await call('GET', '/v1/me', t)).json()) as MePlan;
    expect(me.plan).toMatchObject({ scope: 'personal', tier: 'free', label: 'FREE', usage: { workspaces: 0 } });
    const max = me.plan.limits.workspaces;
    for (let i = 0; i < max; i++) expect((await call('POST', '/v1/workspaces', t, { name: `w${i}` })).status).toBe(201);
    const over = await call('POST', '/v1/workspaces', t, { name: 'over' });
    expect(over.status).toBe(402);
    expect(await over.json()).toMatchObject({ code: 'plan_limit', limit: 'workspaces', tier: 'free' });
    // 管理接口：无令牌或令牌错误时不存在
    expect((await admin({ kind: 'account', email: 'plan@example.com', tier: 'pro' }, 'wrong')).status).toBe(404);
    expect((await admin({ kind: 'account', email: 'plan@example.com', tier: 'gold' })).status).toBe(400);
    expect((await admin({ kind: 'account', email: 'plan@example.com', tier: 'pro', expires_at: clock + 86_400_000 })).status).toBe(200);
    me = (await (await call('GET', '/v1/me', t)).json()) as MePlan;
    expect(me.plan).toMatchObject({ tier: 'pro', label: 'PRO', usage: { workspaces: max } });
    expect((await call('POST', '/v1/workspaces', t, { name: 'more' })).status).toBe(201);
    // 已过期：按 FREE 计算，不能再新建；已有的不删除
    await admin({ kind: 'account', email: 'plan@example.com', tier: 'pro', expires_at: clock - 1 });
    me = (await (await call('GET', '/v1/me', t)).json()) as MePlan;
    expect(me.plan).toMatchObject({ tier: 'free', usage: { workspaces: max + 1 } });
    expect((await call('POST', '/v1/workspaces', t, { name: 'again' })).status).toBe(402);
  });

  it('个人 FREE 每个工作区成员数受限：满员后再接受邀请返回 402', async () => {
    const t = (await register('full@example.com')).token;
    const me = (await (await call('GET', '/v1/me', t)).json()) as MePlan;
    expect(me.plan.tier).toBe('free');
    const ws = ((await (await call('POST', '/v1/workspaces', t, { name: '小团队' })).json()) as { id: string }).id;
    const { code } = (await (await call('POST', `/v1/workspaces/${ws}/invites`, t, { role: 'viewer', max_uses: 100 })).json()) as { code: string };
    const info = (await (await call('GET', `/v1/workspaces/${ws}`, t)).json()) as { plan: { limits: { membersPerWorkspace: number }; usage: { membersPerWorkspace: number } } };
    const cap = info.plan.limits.membersPerWorkspace;
    for (let i = 1; i < cap; i++) expect((await call('POST', `/v1/invites/${code}/accept`, (await register(`m${i}@example.com`)).token)).status).toBe(200);
    const late = await call('POST', `/v1/invites/${code}/accept`, (await register('late@example.com')).token);
    expect(late.status).toBe(402);
    expect(((await late.json()) as { error: string }).error).toContain('成员已满');
  });

  it('企业组织：组织下的工作区按企业套餐计数，不占个人额度；只有组织管理员能建', async () => {
    const t = (await register('boss@example.com')).token;
    const other = (await register('staff@example.com')).token;
    const org = (await (await call('POST', '/v1/orgs', t, { name: '某公司' })).json()) as { id: string; plan: { label: string } };
    expect(org.plan.label).toBe('企业 FREE');
    expect((await call('POST', '/v1/workspaces', t, { name: '研发', org_id: org.id })).status).toBe(201);
    expect((await call('POST', '/v1/workspaces', other, { name: 'x', org_id: org.id })).status).toBe(403);
    const me = (await (await call('GET', '/v1/me', t)).json()) as MePlan & { workspaces: Array<{ org_name: string | null }> };
    expect(me.plan.usage.workspaces).toBe(0);
    expect(me.orgs[0]!.plan).toMatchObject({ label: '企业 FREE', usage: { workspaces: 1, seats: 1 } });
    expect(me.workspaces[0]!.org_name).toBe('某公司');
    expect((await call('GET', `/v1/orgs/${org.id}`, other)).status).toBe(404);
    expect((await admin({ kind: 'org', org_id: org.id, tier: 'pro' })).status).toBe(200);
    const detail = (await (await call('GET', `/v1/orgs/${org.id}`, t)).json()) as { plan: { label: string }; workspaces: unknown[] };
    expect(detail.plan.label).toBe('企业 PRO');
    expect(detail.workspaces).toHaveLength(1);
  });
});

describe('免登录跳转与个人资料', () => {
  it('扩展令牌换一次性跳转码 → 网页 Cookie 会话并跳到指定页；码只能用一次', async () => {
    const t = (await register('hand@example.com')).token;
    const r = (await (await call('POST', '/v1/auth/handoff', t, { next: '#/plan' })).json()) as { url: string };
    expect(r.url).toMatch(/^https:\/\/mw\.test\/auth\/handoff\?code=/);
    const path = r.url.replace('https://mw.test', '');
    const go = await app.request(path);
    expect(go.status).toBe(302);
    expect(go.headers.get('location')).toBe('/app#/plan');
    const sid = go.headers.get('set-cookie')!.split(';')[0]!;
    expect(((await (await app.request('/v1/me', { headers: { cookie: sid } })).json()) as { account: { email: string } }).account.email).toBe('hand@example.com');
    // 再用一次：不登录，回到 /app
    const again = await app.request(path);
    expect(again.headers.get('location')).toBe('/app');
    expect(again.headers.get('set-cookie')).toBeNull();
    // next 只接受站内 hash 路由
    const bad = (await (await call('POST', '/v1/auth/handoff', t, { next: 'https://evil.example' })).json()) as { url: string };
    expect((await app.request(bad.url.replace('https://mw.test', ''))).headers.get('location')).toBe('/app');
    const evil = (await (await call('POST', '/v1/auth/handoff', t, { next: '//evil.example/chat' })).json()) as { url: string };
    expect((await app.request(evil.url.replace('https://mw.test', ''))).headers.get('location')).toBe('/app');
    // 也可以直接进入 MeshChat
    const chat = (await (await call('POST', '/v1/auth/handoff', t, { next: '/chat/new' })).json()) as { url: string };
    expect((await app.request(chat.url.replace('https://mw.test', ''))).headers.get('location')).toBe('/chat/new');
  });

  it('修改显示名称', async () => {
    const t = (await register('rename@example.com')).token;
    expect((await call('PUT', '/v1/me', t, { display_name: '新名字' })).status).toBe(200);
    expect(((await (await call('GET', '/v1/me', t)).json()) as { account: { display_name: string } }).account.display_name).toBe('新名字');
  });
});
