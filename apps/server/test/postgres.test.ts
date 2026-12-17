import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { openDb, openPglite, type Db } from '../src/db';
import { copyDatabase } from '../src/dbCopy';

/**
 * PostgreSQL（DATABASE_URL）支持。需要一个可用的 PostgreSQL，设置环境变量 TEST_DATABASE_URL 才运行，例如：
 *   docker run --rm -d --name mw-pg-test -p 55432:5432 -e POSTGRES_PASSWORD=test postgres:17
 *   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/postgres pnpm --filter @meshwiki/server test
 * 设置后其余测试的内存数据库也都改用该 PostgreSQL（每个测试文件一个临时 schema），全部测试在 PostgreSQL 上跑一遍。
 */
const URL_ = process.env.TEST_DATABASE_URL;

/** 在目标库里建一个临时 schema，返回指向它的连接串 */
async function tempSchema(): Promise<{ url: string; drop: () => Promise<void> }> {
  const { default: pg } = await import('pg');
  const name = `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const c = new pg.Client({ connectionString: URL_ });
  await c.connect();
  await c.query(`CREATE SCHEMA ${name}`);
  await c.end();
  const u = new URL(URL_!);
  u.searchParams.set('options', `-c search_path=${name}`);
  return {
    url: u.toString(),
    drop: async () => {
      const d = new pg.Client({ connectionString: URL_ });
      await d.connect();
      await d.query(`DROP SCHEMA ${name} CASCADE`);
      await d.end();
    },
  };
}

const json = (body: unknown, headers: Record<string, string> = {}) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

async function seed(db: Db) {
  const app = createApp({ db, publicUrl: 'https://mw.test', limits: { registerPerIp: 100 } });
  const r = await app.request('/v1/auth/register', json({ email: 'pg@example.com', password: 'password123', client: 'device', display_name: '小P' }));
  expect(r.status).toBe(200);
  const { token } = (await r.json()) as { token: string };
  const w = await app.request('/v1/workspaces', json({ name: '团队知识库' }, { authorization: `Bearer ${token}` }));
  expect(w.status).toBe(201);
}

describe.skipIf(!URL_)('PostgreSQL', () => {
  it('迁移可重复执行；BIGINT 为数字、NUMERIC 为字符串（与 PGlite 一致）', async () => {
    const s = await tempSchema();
    try {
      await (await openDb(undefined, s.url)).close();
      const db = await openDb(undefined, s.url); // 第二次：已是最新版本，不重复建表
      const r = await db.query<{ b: unknown; n: unknown; c: unknown }>(`SELECT 1::bigint AS b, 1.50::numeric(14,2) AS n, (SELECT count(*) FROM accounts) AS c`);
      expect(r.rows[0]).toEqual({ b: 1, n: '1.50', c: 0 });
      await db.close();
    } finally {
      await s.drop();
    }
  });

  it('从 PGlite 复制到 PostgreSQL：数据完整，复制后能用原密码登录；目标库已有数据时拒绝', async () => {
    const source = await openPglite();
    await seed(source);
    const s = await tempSchema();
    try {
      const r = await copyDatabase(source, s.url, () => {});
      expect(r.rows).toBeGreaterThan(0);
      const db = await openDb(undefined, s.url);
      const app = createApp({ db, publicUrl: 'https://mw.test', limits: { registerPerIp: 100 } });
      const login = await app.request('/v1/auth/login', json({ email: 'pg@example.com', password: 'password123', client: 'device' }));
      expect(login.status).toBe(200);
      const { token } = (await login.json()) as { token: string };
      const me = (await (await app.request('/v1/me', { headers: { authorization: `Bearer ${token}` } })).json()) as { workspaces: { name: string }[] };
      expect(me.workspaces.map((w) => w.name)).toEqual(['团队知识库']);
      // 复制后新增数据正常（自增序号已校正）
      const reg = await app.request('/v1/auth/register', json({ email: 'after@example.com', password: 'password123', client: 'device' }));
      expect(reg.status).toBe(200);
      await db.close();
      await expect(copyDatabase(source, s.url, () => {})).rejects.toThrow(/已有数据/);
    } finally {
      await source.close();
      await s.drop();
    }
  });
});
