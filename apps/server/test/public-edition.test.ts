import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { CHAT_MODULE } from '../src/chat';
import { openDb, type Db } from '../src/db';

/**
 * 开源版（MeshChat 换成替身）：只在导出后的开源仓库里运行（私有仓库 CHAT_MODULE 为 true，跳过）。
 * MeshChat 入口显示说明页、接口返回 501；MeshWiki、账号与预设头像照常可用。
 */
describe.skipIf(CHAT_MODULE)('开源版：MeshChat 为非开源模块', () => {
  let db: Db;
  let app: ReturnType<typeof createApp>;
  beforeAll(async () => {
    db = await openDb();
    app = createApp({ db, publicUrl: 'https://mw.test', limits: { registerPerIp: 100 } });
  });
  afterAll(() => db.close());

  it('/chat 显示说明页，/v1/chat/* 返回 501', async () => {
    for (const path of ['/chat', '/chat/g/abc']) {
      const r = await app.request(path);
      expect(r.status).toBe(200);
      expect(await r.text()).toContain('MeshChat 为非开源模块');
    }
    const r = await app.request('/v1/chat/groups');
    expect(r.status).toBe(501);
    expect(((await r.json()) as { error: string }).error).toContain('非开源');
  });

  it('账号可用；头像只能选预设，上传给出提示', async () => {
    const reg = await app.request('/v1/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'oss@example.com', password: 'password123', client: 'device', display_name: '开源' }),
    });
    expect(reg.status).toBe(200);
    const { token } = (await reg.json()) as { token: string };
    const h = { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-mw-csrf': '1' };
    const put = await app.request('/v1/me/avatar', { method: 'PUT', headers: h, body: JSON.stringify({ avatar: 'p-mountain' }) });
    expect(put.status).toBe(200);
    expect((await app.request('/v1/me/avatar', { method: 'PUT', headers: h, body: JSON.stringify({ avatar: 'bad' }) })).status).toBe(400);
    const up = await app.request('/v1/me/avatar', { method: 'POST', headers: { ...h, 'content-type': 'image/png' }, body: new Uint8Array([1, 2, 3]) });
    expect(up.status).toBe(503);
  });
});
