import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SHARE_SCHEMA, type SharePageData, type ShareSnapshot } from '@meshwiki/schema';
import { generateDeviceKey, signRequest, type DeviceKey } from '@meshwiki/share';
import { createApp } from '../src/app';
import { openDb, type Db } from '../src/db';
import { describeSnapshot, renderSharePage } from '../src/page';

const TEMPLATE = `<!doctype html><html><head><!--mw-head--><script type="module" src="/assets/index-abc.js"></script></head><body><div id="root"><!--mw-body--></div></body></html>`;

const snapshot: ShareSnapshot = {
  schema: SHARE_SCHEMA,
  title: '秘密标题 </script><b>',
  note_md: '',
  created_at: 1,
  sources: [{ platform: 'chatgpt', source_type: 'ai_chat', title: '会话', url: null, captured_at: 1 }],
  items: [
    { role: 'user', content_md: '**如何**理解 `闭包`？</script><img src=x onerror=alert(1)>', content_format: 'markdown', model_name: null, author: null, source_index: 0 },
    { role: 'assistant', content_md: '回答 $& $1', content_format: 'markdown', model_name: null, author: null, source_index: 0 },
  ],
};

let db: Db;
let app: ReturnType<typeof createApp>;
let me: DeviceKey;
const clock = 1_000_000_000_000;

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mw-web-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'assets', 'index-abc.js'), 'console.log(1)');
  db = await openDb();
  app = createApp({ db, publicUrl: 'https://mw.test', now: () => clock, web: { template: TEMPLATE, assetsDir: join(dir, 'assets') } });
  me = (await generateDeviceKey()).key;
});
afterAll(() => db.close());

async function create(extra: Record<string, unknown> = {}) {
  const text = JSON.stringify({ snapshot, ...extra });
  const headers = { 'content-type': 'application/json', ...(await signRequest(me, 'POST', '/v1/shares', text, clock)) };
  const r = await app.request('/v1/shares', { method: 'POST', headers, body: text });
  expect(r.status).toBe(201);
  return ((await r.json()) as { id: string }).id;
}

function pageData(html: string): SharePageData {
  const m = /<script type="application\/json" id="mw-data">([\s\S]*?)<\/script>/.exec(html);
  expect(m).not.toBeNull();
  return JSON.parse(m![1]!) as SharePageData;
}

describe('分享页', () => {
  it('注入数据、链接预览与纯文字预渲染，内容不能闭合脚本', async () => {
    const id = await create();
    const r = await app.request(`/s/${id}`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(r.headers.get('cache-control')).toBe('no-cache');
    const html = await r.text();
    expect(html).toContain('<meta property="og:title" content="秘密标题 &lt;/script&gt;&lt;b&gt;">');
    expect(html).toContain(`<meta property="og:url" content="https://mw.test/s/${id}">`);
    expect(html).toContain('<meta property="og:description" content="如何 理解 闭包 ？');
    // 整页只有模板自带的一个 </script> 闭合和数据脚本的一个
    expect(html.match(/<\/script>/g)?.length).toBe(2);
    expect(html).not.toContain('<img src=x');
    const d = pageData(html);
    expect(d.status).toBe('active');
    if (d.status === 'active') expect(d.snapshot.items[0]?.content_md).toBe(snapshot.items[0]!.content_md);
    // 替换模式字符 $& 原样保留
    expect(html).toContain('回答 $&amp; $1');
  });

  it('带密码的分享页不泄露标题和内容', async () => {
    const id = await create({ password: 'secret1' });
    const html = await (await app.request(`/s/${id}`)).text();
    expect(html).not.toContain('秘密标题');
    expect(html).not.toContain('闭包');
    expect(pageData(html)).toEqual({ status: 'locked', id, url: `https://mw.test/s/${id}` });
  });

  it('密码错误次数过多时暂时拒绝', async () => {
    const id = await create({ password: 'secret1' });
    for (let i = 0; i < 10; i++) expect((await app.request(`/v1/shares/${id}`, { headers: { 'x-mw-password': 'bad' } })).status).toBe(403);
    expect((await app.request(`/v1/shares/${id}`, { headers: { 'x-mw-password': 'secret1' } })).status).toBe(429);
  });

  it('不可用的分享页', async () => {
    const r = await app.request('/s/NoSuchId00');
    expect(r.status).toBe(404);
    expect(pageData(await r.text())).toEqual({ status: 'missing' });
  });

  it('静态资源：按类型返回并长期缓存，拒绝异常文件名', async () => {
    const r = await app.request('/assets/index-abc.js');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('text/javascript');
    expect(r.headers.get('cache-control')).toContain('immutable');
    expect((await app.request('/assets/missing.js')).status).toBe(404);
    expect((await app.request('/assets/.env')).status).toBe(404);
    expect((await app.request('/assets/a.exe')).status).toBe(404);
    expect((await app.request('/assets/..%2Fpackage.json')).status).toBe(404);
  });

  it('没有前端构建产物时输出纯文字页面', () => {
    const html = renderSharePage({ status: 'expired' });
    expect(html).toContain('此分享已过期');
    expect(html).toContain('<style>');
  });

  it('摘要优先用分享者说明，并截断', () => {
    expect(describeSnapshot({ ...snapshot, note_md: '值得一看' })).toBe('值得一看');
    expect(describeSnapshot({ ...snapshot, note_md: 'x'.repeat(300) }, 10)).toBe('xxxxxxxxx…');
  });
});
