import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SHARE_SCHEMA, type ShareSnapshot } from '@meshwiki/schema';
import { generateDeviceKey, signRequest, type DeviceKey } from '@meshwiki/share';
import { createApp } from '../src/app';
import { openDb, type Db } from '../src/db';

const snapshot = (title = '标题'): ShareSnapshot => ({
  schema: SHARE_SCHEMA,
  title,
  note_md: '说明',
  created_at: 1,
  sources: [{ platform: 'chatgpt', source_type: 'ai_chat', title: '会话', url: null, captured_at: 1 }],
  items: [
    { role: 'user', content_md: '问题 <script>alert(1)</script>', content_format: 'markdown', model_name: null, author: null, source_index: 0 },
    { role: 'assistant', content_md: '回答', content_format: 'markdown', model_name: 'gpt-5', author: null, source_index: 0 },
  ],
});

let db: Db;
let clock = 1_000_000_000_000;
let app: ReturnType<typeof createApp>;
let me: DeviceKey;
let other: DeviceKey;

beforeAll(async () => {
  db = await openDb();
  app = createApp({ db, publicUrl: 'https://mw.test/', now: () => clock });
  me = (await generateDeviceKey()).key;
  other = (await generateDeviceKey()).key;
});
afterAll(() => db.close());

async function signed(key: DeviceKey, method: string, path: string, body?: unknown) {
  const text = body === undefined ? '' : JSON.stringify(body);
  const headers = { 'content-type': 'application/json', ...(await signRequest(key, method, path, text, clock)) };
  return app.request(path, { method, headers, body: body === undefined ? undefined : text });
}

async function create(extra: Record<string, unknown> = {}, key = me) {
  const r = await signed(key, 'POST', '/v1/shares', { snapshot: snapshot(), ...extra });
  expect(r.status).toBe(201);
  return (await r.json()) as { id: string; url: string };
}

describe('分享接口', () => {
  it('创建 → 公开读取 → 分享页可打开（内容已转义）', async () => {
    const { id, url } = await create();
    expect(id).toMatch(/^[0-9A-Za-z]{10}$/);
    expect(url).toBe(`https://mw.test/s/${id}`);
    const r = await app.request(`/v1/shares/${id}`);
    expect(r.status).toBe(200);
    const body = (await r.json()) as { snapshot: ShareSnapshot };
    expect(body.snapshot.items[1]?.model_name).toBe('gpt-5');
    const page = await app.request(`/s/${id}`);
    expect(page.status).toBe(200);
    expect(page.headers.get('x-robots-tag')).toContain('noindex');
    const html = await page.text();
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>alert');
  });

  it('未签名或签名伪造时拒绝创建', async () => {
    const r = await app.request('/v1/shares', { method: 'POST', body: JSON.stringify({ snapshot: snapshot() }) });
    expect(r.status).toBe(401);
    const h = await signRequest(me, 'POST', '/v1/shares', '{"snapshot":1}', clock);
    const r2 = await app.request('/v1/shares', { method: 'POST', headers: h, body: JSON.stringify({ snapshot: snapshot() }) });
    expect(r2.status).toBe(401);
  });

  it('旧数据缺少 author / model_name 字段时按 null 接受', async () => {
    const snap = snapshot();
    const items = snap.items.map(({ author: _a, model_name: _m, ...rest }) => rest);
    const r = await signed(me, 'POST', '/v1/shares', { snapshot: { ...snap, items } });
    expect(r.status).toBe(201);
    const { id } = (await r.json()) as { id: string };
    const got = (await (await app.request(`/v1/shares/${id}`)).json()) as { snapshot: ShareSnapshot };
    expect(got.snapshot.items[0]).toMatchObject({ author: null, model_name: null });
  });

  it('非法快照被拒绝', async () => {
    const bad = { ...snapshot(), items: [] };
    expect((await signed(me, 'POST', '/v1/shares', { snapshot: bad })).status).toBe(400);
    const badUrl = { ...snapshot(), sources: [{ ...snapshot().sources[0]!, url: 'javascript:alert(1)' }] };
    expect((await signed(me, 'POST', '/v1/shares', { snapshot: badUrl })).status).toBe(400);
  });

  it('访问密码：缺少 401，错误 403，正确 200', async () => {
    const { id } = await create({ password: 'secret1' });
    expect((await app.request(`/v1/shares/${id}`)).status).toBe(401);
    expect((await app.request(`/v1/shares/${id}`, { headers: { 'x-mw-password': 'nope' } })).status).toBe(403);
    expect((await app.request(`/v1/shares/${id}`, { headers: { 'x-mw-password': 'secret1' } })).status).toBe(200);
  });

  it('我的分享只列出本设备的分享', async () => {
    await create({}, other);
    const r = await signed(me, 'GET', '/v1/shares');
    const { shares } = (await r.json()) as { shares: Array<{ id: string; status: string; item_count: number }> };
    expect(shares.length).toBe(3); // 前面的用例中本设备创建了 3 个（另一台设备的不计入）
    expect(shares.every((s) => s.status === 'active' && s.item_count === 2)).toBe(true);
  });

  it('更新：只有本人可改，链接不变、版本递增', async () => {
    const { id } = await create();
    expect((await signed(other, 'PUT', `/v1/shares/${id}`, { snapshot: snapshot('别人改') })).status).toBe(404);
    const r = await signed(me, 'PUT', `/v1/shares/${id}`, { snapshot: snapshot('新标题'), password: null });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { version: number }).version).toBe(2);
    const got = (await (await app.request(`/v1/shares/${id}`)).json()) as { snapshot: ShareSnapshot };
    expect(got.snapshot.title).toBe('新标题');
  });

  it('只改标题：内容不变，旧标题不再出现；空标题、他人、已撤销的不能改', async () => {
    const snap = snapshot('自动标题');
    snap.sources[0]!.title = '自动标题';
    const { id } = await create({ snapshot: snap });
    expect((await signed(other, 'PUT', `/v1/shares/${id}`, { title: '别人改' })).status).toBe(404);
    expect((await signed(me, 'PUT', `/v1/shares/${id}`, { title: '  ' })).status).toBe(400);
    expect((await signed(me, 'PUT', `/v1/shares/${id}`, { title: '长'.repeat(201) })).status).toBe(400);
    expect((await signed(me, 'PUT', `/v1/shares/${id}`, { title: ' 真正的主题 ' })).status).toBe(200);
    const got = (await (await app.request(`/v1/shares/${id}`)).json()) as { snapshot: ShareSnapshot };
    expect(got.snapshot).toEqual({ ...snap, title: '真正的主题', sources: [{ ...snap.sources[0], title: '真正的主题' }] });
    const { shares } = (await (await signed(me, 'GET', '/v1/shares')).json()) as { shares: Array<{ id: string; title: string }> };
    expect(shares.find((s) => s.id === id)?.title).toBe('真正的主题');
    expect((await signed(me, 'DELETE', `/v1/shares/${id}`)).status).toBe(200);
    expect((await signed(me, 'PUT', `/v1/shares/${id}`, { title: '再改' })).status).toBe(409);
  });

  it('撤销与过期后返回 410，分享页提示不可用', async () => {
    const { id } = await create();
    expect((await signed(other, 'DELETE', `/v1/shares/${id}`)).status).toBe(404);
    expect((await signed(me, 'DELETE', `/v1/shares/${id}`)).status).toBe(200);
    expect((await app.request(`/v1/shares/${id}`)).status).toBe(410);
    expect((await app.request(`/s/${id}`)).status).toBe(410);

    const { id: id2 } = await create({ expires_in_days: 7 });
    expect((await app.request(`/v1/shares/${id2}`)).status).toBe(200);
    clock += 8 * 86_400_000;
    expect((await app.request(`/v1/shares/${id2}`)).status).toBe(410);
  });

  it('浏览计数', async () => {
    const { id } = await create();
    await app.request(`/v1/shares/${id}/view`, { method: 'POST' });
    await app.request(`/v1/shares/${id}/view`, { method: 'POST' });
    const { shares } = (await (await signed(me, 'GET', '/v1/shares')).json()) as { shares: Array<{ id: string; view_count: number }> };
    expect(shares.find((s) => s.id === id)?.view_count).toBe(2);
  });

  it('转化事件与安装引导计数', async () => {
    const { id } = await create();
    const ev = (kind: string) => app.request(`/v1/shares/${id}/event`, { method: 'POST', body: JSON.stringify({ kind }) });
    expect((await ev('followup')).status).toBe(200);
    expect((await ev('save')).status).toBe(200);
    expect((await ev('save')).status).toBe(200);
    expect((await ev('hack')).status).toBe(400);
    const page = await app.request(`/install?ref=${id}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(`https://mw.test/s/${id}`);
    expect((await app.request('/install?ref=../x')).status).toBe(200);
    const { shares } = (await (await signed(me, 'GET', '/v1/shares')).json()) as {
      shares: Array<{ id: string; followup_count: number; save_count: number; install_click_count: number }>;
    };
    expect(shares.find((s) => s.id === id)).toMatchObject({ followup_count: 1, save_count: 2, install_click_count: 1 });
  });

  it('设置了安装地址时跳转并带上来源', async () => {
    const app2 = createApp({ db, publicUrl: 'https://mw.test', now: () => clock, installUrl: 'https://store.test/mw' });
    const { id } = await create();
    const r = await app2.request(`/install?ref=${id}`);
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe(`https://store.test/mw?utm_source=share-${id}`);
  });

  it('限流：创建过多返回 429；按 Cloudflare 转发的真实 IP 区分访问者', async () => {
    const app2 = createApp({ db, publicUrl: 'https://mw.test', now: () => clock, trustProxy: 'cloudflare', limits: { createPerDevice: 2, readPerIp: 3 } });
    const k = (await generateDeviceKey()).key;
    const post = async () => {
      const text = JSON.stringify({ snapshot: snapshot() });
      const headers = { 'content-type': 'application/json', 'cf-connecting-ip': '1.1.1.1', ...(await signRequest(k, 'POST', '/v1/shares', text, clock)) };
      return app2.request('/v1/shares', { method: 'POST', headers, body: text });
    };
    expect((await post()).status).toBe(201);
    expect((await post()).status).toBe(201);
    expect((await post()).status).toBe(429);
    const get = (ip: string) => app2.request('/s/NoSuchId00', { headers: { 'cf-connecting-ip': ip } });
    for (let i = 0; i < 3; i++) expect((await get('2.2.2.2')).status).toBe(404);
    expect((await get('2.2.2.2')).status).toBe(429);
    expect((await get('3.3.3.3')).status).toBe(404);
  });

  it('站点首页给出标语与 MeshWiki、MeshChat 两个入口（按语言显示）', async () => {
    const r = await app.request('/');
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain('href="/app"');
    expect(html).toContain('href="/chat"');
    expect(html).toContain('人与 AI 同群共创');
    const en = await (await app.request('/', { headers: { cookie: 'mw_lang=en' } })).text();
    expect(en).toContain('People and AI, thinking together');
  });

  it('经本机反向代理（TRUST_PROXY=proxy）时按 X-Forwarded-For 的最后一项区分访问者', async () => {
    const app2 = createApp({ db, publicUrl: 'https://mw.test', now: () => clock, trustProxy: 'proxy', limits: { readPerIp: 2 } });
    const get = (xff: string) => app2.request('/s/NoSuchId00', { headers: { 'x-forwarded-for': xff } });
    expect((await get('9.9.9.1')).status).toBe(404);
    expect((await get('8.8.8.8, 9.9.9.1')).status).toBe(404); // 客户端伪造的前几项不算
    expect((await get('9.9.9.1')).status).toBe(429);
    expect((await get('9.9.9.2')).status).toBe(404);
  });

  it('每台设备的有效分享数有上限', async () => {
    const app2 = createApp({ db, publicUrl: 'https://mw.test', now: () => clock, limits: { sharesPerDevice: 1 } });
    const k = (await generateDeviceKey()).key;
    const post = async () => {
      const text = JSON.stringify({ snapshot: snapshot() });
      return app2.request('/v1/shares', { method: 'POST', headers: { 'content-type': 'application/json', ...(await signRequest(k, 'POST', '/v1/shares', text, clock)) }, body: text });
    };
    expect((await post()).status).toBe(201);
    expect((await post()).status).toBe(409);
  });

  it('测试版安装包：设置后安装页提供下载', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const zip = join(mkdtempSync(join(tmpdir(), 'mw-zip-')), 'b.zip');
    writeFileSync(zip, 'PK');
    const app2 = createApp({ db, publicUrl: 'https://mw.test', now: () => clock, betaZip: zip });
    expect(await (await app2.request('/install')).text()).toContain('/download/meshwiki-beta.zip');
    const r = await app2.request('/download/meshwiki-beta.zip');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('application/zip');
    expect((await app.request('/download/meshwiki-beta.zip')).status).toBe(404);
  });

  it('不存在的分享', async () => {
    expect((await app.request('/v1/shares/NoSuchId00')).status).toBe(404);
    expect((await app.request('/s/../etc')).status).toBe(404);
  });
});
