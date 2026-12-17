import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createOperat, memoryMailer, OpError, smtpMailer, type Mailer, type OpDb, type SmtpConfig } from '@meshwiki/operat';
import type { ActionRequest, KnowledgeBridge, KnowledgeItem } from '@meshwiki/schema';
import { loadConfig } from '../../../scripts/config.mjs';
import { CONSOLE_HTML } from './console';

/**
 * MeshOperat 独立调试台（只在开发时用，不依赖 MeshChat）：
 * - 临时数据目录（或 OP_DATA_DIR）里的 PGlite；
 * - 发信：OP_REAL_MAIL=1 且配置了 operat.mail.smtp 时真发，否则只记录在“发件箱”里；
 * - MeshWiki 用内存里的假实现（看写入了什么）；收件人邮箱：成员 ID 直接当作 <ID>@member.test。
 * 启动：pnpm --filter @meshwiki/operat-console dev（缺省 http://localhost:8790，PORT 可改）
 */
const port = Number(process.env.PORT ?? 8790);
const dataDir = process.env.OP_DATA_DIR ?? mkdtempSync(join(tmpdir(), 'meshop-'));
const pg = new PGlite(dataDir);
await pg.waitReady;
const db: OpDb = { query: async <T,>(sql: string, params?: unknown[]) => ({ rows: (await pg.query<T>(sql, params)).rows }) };

const smtp = loadConfig().operat?.mail?.smtp as SmtpConfig | undefined;
const outbox = memoryMailer();
const mailer: Mailer = process.env.OP_REAL_MAIL === '1' && smtp?.host ? smtpMailer({ ...smtp, pass: process.env.OPERAT_SMTP_PASS ?? smtp.pass }) : outbox;

const wiki = new Map<string, KnowledgeItem & { scope: string }>();
const knowledge = {
  async create(_a, scope, item) {
    const id = `k${wiki.size + 1}`;
    wiki.set(id, { ...item, scope: scope.kind === 'workspace' ? `workspace:${scope.id}` : 'personal' });
    return { system: 'meshwiki', scope, id, version: 1 };
  },
  async remove(_a, ref) {
    wiki.delete(ref.id);
  },
} as KnowledgeBridge;

const op = createOperat({
  db,
  mailer,
  knowledge,
  directory: { emails: async (_a, _s, ids) => Object.fromEntries(ids.map((id) => [id, id.startsWith('closed') ? null : `${id}@member.test`])), self: async (id) => `${id}@self.test` },
  workspaces: async () => [{ id: 'ws-demo', name: '演示工作区' }],
  onUpdate: (u) => console.log(`[update] ${u.id} ${u.kind} → ${u.status}`),
});
await op.ready();

const app = new Hono();
const wrap = async (f: () => Promise<unknown>) => {
  try {
    return Response.json(await f());
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: e instanceof OpError ? e.status : 500 });
  }
};
const actorOf = (c: { req: { header: (k: string) => string | undefined } }) => c.req.header('x-actor') ?? 'me';

app.get('/', (c) => c.html(CONSOLE_HTML));
app.post('/op/v1/actions', async (c) => wrap(async () => op.plan((await c.req.json()) as ActionRequest)));
app.get('/op/v1/actions', (c) => wrap(() => op.list(actorOf(c))));
app.get('/op/v1/actions/:id', (c) => wrap(() => op.get(c.req.param('id'), actorOf(c))));
app.put('/op/v1/actions/:id', async (c) => wrap(async () => op.edit(c.req.param('id'), actorOf(c), await c.req.json())));
app.post('/op/v1/actions/:id/execute', async (c) => wrap(async () => op.execute(c.req.param('id'), actorOf(c), await c.req.json().catch(() => ({})))));
app.post('/op/v1/actions/:id/cancel', (c) => wrap(() => op.cancel(c.req.param('id'), actorOf(c))));
app.post('/op/v1/actions/:id/undo', (c) => wrap(() => op.undo(c.req.param('id'), actorOf(c))));
app.get('/op/v1/audit', (c) => wrap(async () => (await pg.query(`SELECT * FROM op_audit ORDER BY at DESC LIMIT 100`)).rows));
// 调试用：看发件箱（模拟发信）与写入的知识
app.get('/debug/outbox', (c) => c.json(outbox.sent.map((m) => ({ ...m, ics: m.ics ? { method: m.ics.method, content: m.ics.content } : undefined }))));
app.get('/debug/wiki', (c) => c.json([...wiki.entries()].map(([id, x]) => ({ id, scope: x.scope, title: x.title, tags: x.tags, local_key: x.local_key }))));

serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => {
  console.log(`MeshOperat 调试台：http://localhost:${port}   数据目录：${dataDir}`);
  console.log(mailer === outbox ? '发信：模拟（只记录在发件箱）' : `发信：真实 SMTP（${smtp!.host}，发件地址 ${smtp!.from}）`);
});
