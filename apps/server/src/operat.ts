import type { Context, Hono } from 'hono';
import { createOperat, OpError, type DiscoverDeps, type Mailer, type NetDeps, type Operat, type SmtpConfig } from '@meshwiki/operat';
import { ACTION_KINDS, monthStart, type ActionKind, type ActionUpdate, type KnowledgeBridge } from '@meshwiki/schema';
import { canContribute, type Role } from './accounts';
import { authOf, type CloudCtx } from './cloud';
import { inboxSince } from './bridge/local';
import { MINUTE } from './limit';
import { accountPlan } from './plans';

/**
 * MeshOperat 挂在服务器上（同进程实现，见 docs/MeshOperat-架构设计.md）：
 * - 注入数据库、平台发信、MeshWiki 知识接口、收件人邮箱查询、每月次数检查；
 * - 提供 /v1/op/*（卡片上修改、确认、撤回、撤销，执行记录，缺省落点），只有发起人本人能操作；
 * - 提供 /v1/wiki/inbox：扩展把个人收件箱里的纪要同步到本地知识库。
 * MeshChat 经 subscribe 收到状态变化，更新群里的动作卡片。
 */
export interface OperatService {
  op: Operat;
  /** 订阅状态变化（MeshChat 更新卡片） */
  subscribe(fn: (u: ActionUpdate) => void | Promise<void>): void;
}

export function createOperatService(ctx: Pick<CloudCtx, 'db' | 'now' | 'pricing'>, o: { mailer?: Mailer | null; mailPerDay?: number; knowledge?: KnowledgeBridge | null; timers?: boolean; sendDelayMs?: number; seal?: { seal(p: string): string; open(s: string): string }; makeMailer?: (cfg: SmtpConfig) => Mailer; discover?: DiscoverDeps; net?: NetDeps }): OperatService {
  const { db, now } = ctx;
  const listeners: ((u: ActionUpdate) => void | Promise<void>)[] = [];
  const op = createOperat({
    db,
    now,
    mailer: o.mailer ?? null,
    knowledge: o.knowledge ?? null,
    mailPerDay: o.mailPerDay,
    timers: o.timers,
    sendDelayMs: o.sendDelayMs,
    seal: o.seal,
    makeMailer: o.makeMailer,
    discover: o.discover,
    net: o.net,
    directory: {
      // 来源群里还在群的成员，且开放了“允许同群成员把我加为收件人”；没有来源群时一律不给
      async emails(actor, source, ids) {
        const out: Record<string, string | null> = Object.fromEntries(ids.map((id) => [id, null]));
        if (!source.group_id) return out;
        const inGroup = (await db.query(`SELECT 1 FROM chat_members WHERE group_id = $1 AND account_id = $2 AND left_at IS NULL`, [source.group_id, actor.account_id])).rows.length > 0;
        if (!inGroup) return out;
        const list = [...new Set(ids)].slice(0, 100);
        const rows = (
          await db.query<{ id: string; email: string }>(
            `SELECT a.id, a.email FROM accounts a JOIN chat_members m ON m.account_id = a.id
              WHERE m.group_id = $1 AND m.left_at IS NULL AND (a.op_contactable OR a.id = $2) AND a.id IN (${list.map((_, i) => `$${i + 3}`).join(', ')})`,
            [source.group_id, actor.account_id, ...list],
          )
        ).rows;
        for (const r of rows) out[r.id] = r.email;
        return out;
      },
      self: async (id) => (await db.query<{ email: string }>(`SELECT email FROM accounts WHERE id = $1`, [id])).rows[0]?.email ?? null,
    },
    workspaces: async (id) =>
      (await db.query<{ id: string; name: string; role: Role }>(`SELECT w.id, w.name, m.role FROM workspaces w JOIN memberships m ON m.workspace_id = w.id WHERE m.account_id = $1 ORDER BY w.name`, [id])).rows
        .filter((r) => canContribute(r.role))
        .map((r) => ({ id: r.id, name: r.name })),
    // 每月次数：按发起人的个人套餐（后台“价格与额度”可调）
    async quota(actor) {
      const s = await accountPlan(db, actor.account_id, now());
      const max = ctx.pricing.freeOf('actions', s.scope, s.tier);
      if (max === null) return null;
      const used = await op.countSince(actor.account_id, monthStart(now()));
      return used >= max ? `本月的日程 / 邮件 / 存纪要次数已用完（${max} 次），升级套餐后可继续使用` : null;
    },
    onUpdate: async (u) => {
      for (const fn of listeners) await fn(u);
    },
  });
  return { op, subscribe: (fn) => void listeners.push(fn) };
}

export function registerOperatRoutes(app: Hono, ctx: Pick<CloudCtx, 'db' | 'now' | 'limiter' | 'tooMany' | 'readJson'>, svc: OperatService) {
  const { db, now } = ctx;
  const { op } = svc;

  const signedIn = async (c: Context, mutating: boolean) => {
    const a = await authOf(db, now(), c, mutating);
    if (!a) return c.json({ error: '请先登录' }, 401);
    if (mutating && !ctx.limiter.hit(`op:${a.account_id}`, 60, MINUTE, now())) return ctx.tooMany(c);
    return a;
  };
  const wrap = async (c: Context, f: () => Promise<unknown>) => {
    try {
      return c.json(await f());
    } catch (e) {
      if (e instanceof OpError) return c.json({ error: e.message }, e.status);
      throw e;
    }
  };
  const editsOf = (j: Record<string, unknown>) => ({
    ...(j.params && typeof j.params === 'object' ? { params: j.params as Record<string, unknown> } : {}),
    ...(typeof j.target === 'string' ? { target: j.target } : {}),
  });

  // 执行记录（本人最近的动作）
  app.get('/v1/op/actions', async (c) => {
    const a = await signedIn(c, false);
    if (a instanceof Response) return a;
    return wrap(c, async () => ({ actions: await op.list(a.account_id, Number(c.req.query('limit')) || 50) }));
  });
  app.get('/v1/op/actions/:id', async (c) => {
    const a = await signedIn(c, false);
    if (a instanceof Response) return a;
    return wrap(c, () => op.get(c.req.param('id'), a.account_id));
  });
  // 卡片上修改字段、换执行方式（不执行）
  app.put('/v1/op/actions/:id', async (c) => {
    const a = await signedIn(c, true);
    if (a instanceof Response) return a;
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    return wrap(c, () => op.edit(c.req.param('id'), a.account_id, editsOf(body.json)));
  });
  app.post('/v1/op/actions/:id/:what{execute|cancel|undo}', async (c) => {
    const a = await signedIn(c, true);
    if (a instanceof Response) return a;
    const id = c.req.param('id');
    const what = c.req.param('what');
    if (what === 'cancel') return wrap(c, () => op.cancel(id, a.account_id));
    if (what === 'undo') return wrap(c, () => op.undo(id, a.account_id));
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    return wrap(c, () => op.execute(id, a.account_id, editsOf(body.json)));
  });
  // 可用的执行方式与缺省
  app.get('/v1/op/targets', async (c) => {
    const a = await signedIn(c, false);
    if (a instanceof Response) return a;
    return wrap(c, async () => Object.fromEntries(await Promise.all(ACTION_KINDS.map(async (k) => [k, await op.targets(a.account_id, k)] as const))));
  });
  app.put('/v1/op/defaults', async (c) => {
    const a = await signedIn(c, true);
    if (a instanceof Response) return a;
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const kind = body.json.kind as ActionKind;
    if (!ACTION_KINDS.includes(kind) || typeof body.json.target !== 'string') return c.json({ error: '参数无效' }, 400);
    return wrap(c, async () => (await op.setDefault(a.account_id, kind, body.json.target as string), { ok: true }));
  });

  // 连接管理：自己的邮箱等（凭据加密保存，接口只返回不含凭据的视图）
  app.get('/v1/op/connections', async (c) => {
    const a = await signedIn(c, false);
    if (a instanceof Response) return a;
    return wrap(c, async () => ({ connections: await op.connections.list(a.account_id) }));
  });
  // 按邮箱地址自动检测发信设置（会查 DNS、Thunderbird 配置库，只用域名）
  app.post('/v1/op/connections/discover', async (c) => {
    const a = await signedIn(c, true);
    if (a instanceof Response) return a;
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const r = await op.connections.discover(String(body.json.email ?? ''));
    return r ? c.json(r) : c.json({ error: '请填写有效的邮箱地址' }, 400);
  });
  // CalDAV：登录日历服务器，列出可以放日程的日历（添加前让用户选）
  app.post('/v1/op/connections/caldav-calendars', async (c) => {
    const a = await signedIn(c, true);
    if (a instanceof Response) return a;
    if (!ctx.limiter.hit(`op-conn:${a.account_id}`, 20, 10 * MINUTE, now())) return ctx.tooMany(c);
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const j = body.json;
    return wrap(c, async () => ({ calendars: await op.connections.caldavCalendars({ url: String(j.url ?? ''), username: String(j.username ?? ''), pass: String(j.pass ?? '') }) }));
  });
  // 添加连接（先实际测试：邮箱登录、日历 / 网盘访问、Webhook 推送一次 ping，成功才加密保存）
  app.post('/v1/op/connections', async (c) => {
    const a = await signedIn(c, true);
    if (a instanceof Response) return a;
    if (!ctx.limiter.hit(`op-conn:${a.account_id}`, 20, 10 * MINUTE, now())) return ctx.tooMany(c);
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const j = body.json;
    const s = (k: string) => String(j[k] ?? '');
    if (j.provider === 'smtp') return wrap(c, () => op.connections.addSmtp(a.account_id, { email: s('email'), host: s('host'), port: Number(j.port), secure: j.secure === true, user: typeof j.user === 'string' ? j.user : undefined, pass: s('pass') }));
    if (j.provider === 'caldav') return wrap(c, () => op.connections.addCaldav(a.account_id, { url: s('url'), username: s('username'), pass: s('pass'), calendar_url: s('calendar_url'), calendar_name: s('calendar_name') }));
    if (j.provider === 'webdav') return wrap(c, () => op.connections.addWebdav(a.account_id, { url: s('url'), username: s('username'), pass: s('pass'), folder: s('folder') || undefined }));
    if (j.provider === 'webhook') return wrap(c, () => op.connections.addWebhook(a.account_id, { url: s('url') }));
    if (j.provider === 'git') return wrap(c, () => op.connections.addGit(a.account_id, { host_kind: s('host_kind'), repo: s('repo'), branch: s('branch') || undefined, token: s('token'), folder: s('folder') || undefined }));
    return c.json({ error: '参数无效' }, 400);
  });
  app.delete('/v1/op/connections/:id', async (c) => {
    const a = await signedIn(c, true);
    if (a instanceof Response) return a;
    return wrap(c, async () => (await op.connections.remove(a.account_id, c.req.param('id')), { ok: true }));
  });

  // 扩展同步个人收件箱：rev 大于 after 的条目（含删除标记）
  app.get('/v1/wiki/inbox', async (c) => {
    const a = await signedIn(c, false);
    if (a instanceof Response) return a;
    const after = Math.max(0, Number(c.req.query('after')) || 0);
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit')) || 100));
    const items = await inboxSince(db, a.account_id, after, limit);
    return c.json({ items, last_rev: items.at(-1)?.rev ?? after, more: items.length === limit });
  });
}
