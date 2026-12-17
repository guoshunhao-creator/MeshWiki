import type { Context, Hono } from 'hono';
import { ADMIN_BEANS_MAX, effectiveTier, isPlanTier, PLANS, STATS_RANGES, STATS_SCOPES, type AdminLedgerEntry, type AdminUserRow, type BeanBucket, type StatsScope } from '@meshwiki/schema';
import { authOf, type Auth, type CloudCtx } from './cloud';
import { MINUTE } from './limit';
import { shareId } from './crypto';
import { hashAccountPassword, validPassword } from './accounts';

/** 临时密码：12 位，去掉易混的 0 O 1 l I */
const TEMP_CHARS = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function tempPassword(len = 12): string {
  let out = '';
  while (out.length < len) {
    for (const b of crypto.getRandomValues(new Uint8Array(len * 2))) {
      if (b < 224 && out.length < len) out += TEMP_CHARS[b % 56]; // 224 = 56 × 4，拒绝采样避免偏差
    }
  }
  return out;
}

/**
 * 管理后台（/app#/admin）：管理员为服务器配置 server.admins（或环境变量 ADMIN_EMAILS）里的邮箱，用普通账号登录。
 * 提供：用户列表与搜索、查看用户的MESH豆、增减自有豆、修改套餐、重置密码（都需填原因，记录操作人）；价格与额度；数据与运行（统计看板、运行状态）。
 */
export function registerAdminRoutes(app: Hono, ctx: CloudCtx) {
  const { db, now, limiter } = ctx;
  const fail = (c: Context, status: 400 | 401 | 403 | 404, error: string) => c.json({ error }, status);

  async function requireAdmin(c: Context, mutating: boolean): Promise<(Auth & { email: string }) | Response> {
    const a = await authOf(db, now(), c, mutating);
    if (!a) return fail(c, 401, '请先登录');
    const email = (await db.query<{ email: string }>(`SELECT email FROM accounts WHERE id = $1`, [a.account_id])).rows[0]?.email ?? '';
    if (!ctx.admins.has(email)) return fail(c, 403, '需要管理员权限');
    return { ...a, email };
  }

  /** 用户列表：q 按邮箱 / 名称模糊搜索，纯数字时也按 Mesh ID 精确匹配；按注册时间倒序，每页 50 */
  app.get('/v1/admin/users', async (c) => {
    const a = await requireAdmin(c, false);
    if (a instanceof Response) return a;
    const q = (c.req.query('q') ?? '').trim().slice(0, 100);
    const offset = Math.max(0, Number(c.req.query('offset')) || 0);
    const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const meshId = /^\d{1,9}$/.test(q) ? Number(q) : -1;
    const where = q ? `WHERE a.email ILIKE $1 OR a.display_name ILIKE $1 OR a.mesh_id = $2` : '';
    const params = q ? [like, meshId] : [];
    const rows = (
      await db.query<{ id: string; email: string; display_name: string; mesh_id: number | null; created_at: string; plan: string; plan_expires_at: string | null; own: string | null }>(
        `SELECT a.id, a.email, a.display_name, a.mesh_id, a.created_at, a.plan, a.plan_expires_at,
                (SELECT sum(l.delta) FROM bean_ledger l WHERE l.wallet_kind = 'account' AND l.wallet_id = a.id AND l.bucket = 'own') AS own
           FROM accounts a ${where} ORDER BY a.created_at DESC, a.id LIMIT 50 OFFSET ${offset}`,
        params,
      )
    ).rows;
    const total = Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM accounts a ${where}`, params)).rows[0]?.n ?? 0);
    const users: AdminUserRow[] = rows.map((r) => ({
      id: r.id,
      email: r.email,
      display_name: r.display_name,
      mesh_id: r.mesh_id,
      created_at: Number(r.created_at),
      plan: effectiveTier(r.plan, r.plan_expires_at === null ? null : Number(r.plan_expires_at), now()),
      own: Number(r.own ?? 0),
    }));
    return c.json({ users, total });
  });

  async function detail(id: string) {
    const row = (await db.query<{ id: string; email: string; display_name: string; created_at: string; plan: string; plan_expires_at: string | null }>(`SELECT id, email, display_name, created_at, plan, plan_expires_at FROM accounts WHERE id = $1`, [id])).rows[0];
    if (!row) return null;
    const { plan: setTier, plan_expires_at, ...acc } = row;
    const expires = plan_expires_at === null ? null : Number(plan_expires_at);
    const planChanges = (
      await db.query<{ id: string; from_tier: string; to_tier: string; expires_at: string | null; reason: string; changed_at: string; operator: string | null }>(
        `SELECT p.id, p.from_tier, p.to_tier, p.expires_at, p.reason, p.changed_at, o.email AS operator FROM plan_changes p LEFT JOIN accounts o ON o.id = p.changed_by
          WHERE p.subject_kind = 'account' AND p.subject_id = $1 ORDER BY p.changed_at DESC LIMIT 20`,
        [id],
      )
    ).rows.map((r) => ({ ...r, expires_at: r.expires_at === null ? null : Number(r.expires_at), changed_at: Number(r.changed_at) }));
    const ledger: AdminLedgerEntry[] = (
      await db.query<{ id: string; wallet_kind: 'account' | 'org'; bucket: BeanBucket; delta: string; reason: string; item: string | null; note: string | null; created_at: string; operator: string | null }>(
        `SELECT l.*, o.email AS operator FROM bean_ledger l LEFT JOIN accounts o ON l.reason = 'admin' AND o.id = l.actor_id
          WHERE l.wallet_kind = 'account' AND l.wallet_id = $1 ORDER BY l.created_at DESC, l.seq DESC LIMIT 100`,
        [id],
      )
    ).rows.map((r) => ({ id: r.id, wallet: r.wallet_kind, bucket: r.bucket, delta: Number(r.delta), reason: r.reason, item: r.item, note: r.note, created_at: Number(r.created_at), operator: r.operator }));
    const actions = (
      await db.query<{ id: string; kind: string; reason: string; created_at: string; operator: string | null }>(
        `SELECT x.id, x.kind, x.reason, x.created_at, o.email AS operator FROM admin_actions x LEFT JOIN accounts o ON o.id = x.actor_id
          WHERE x.account_id = $1 ORDER BY x.created_at DESC LIMIT 20`,
        [id],
      )
    ).rows.map((r) => ({ ...r, created_at: Number(r.created_at) }));
    return {
      account: { ...acc, created_at: Number(acc.created_at) },
      plan: { tier: effectiveTier(setTier, expires, now()), set_tier: setTier, expires_at: expires, changes: planChanges },
      beans: await ctx.beans.summary(id),
      ledger,
      actions,
    };
  }

  /** 用户详情：账号、MESH豆概况、最近 100 条流水（带操作人） */
  app.get('/v1/admin/users/:id', async (c) => {
    const a = await requireAdmin(c, false);
    if (a instanceof Response) return a;
    const d = await detail(c.req.param('id'));
    return d ? c.json(d) : fail(c, 404, '账号不存在');
  });

  /** 价格与额度：各项的缺省值、当前值与最近的修改记录 */
  app.get('/v1/admin/pricing', async (c) => {
    const a = await requireAdmin(c, false);
    if (a instanceof Response) return a;
    return c.json(await ctx.pricing.adminView());
  });

  /** 修改价格与额度：changes 为 { 键: 新值 | 'default' }，reason 必填；全部校验通过才写入 */
  app.put('/v1/admin/pricing', async (c) => {
    const a = await requireAdmin(c, true);
    if (a instanceof Response) return a;
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const changes = body.json.changes;
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) return fail(c, 400, '没有需要修改的内容');
    const reason = typeof body.json.reason === 'string' ? body.json.reason.trim().slice(0, 200) : '';
    if (!reason) return fail(c, 400, '请填写调整原因');
    const r = await ctx.pricing.update(changes as Record<string, unknown>, reason, a.account_id);
    if (!r.ok) return fail(c, 400, r.error);
    return c.json({ changed: r.changed, ...(await ctx.pricing.adminView()) });
  });

  /** 按套餐的模型组合（对话缺省与备用、重活、识图、会议校对、可选范围）：修改走 PUT /v1/admin/pricing，键 models:<scope>:<tier> */
  app.get('/v1/admin/model-presets', async (c) => {
    const a = await requireAdmin(c, false);
    if (a instanceof Response) return a;
    return c.json(ctx.pricing.modelPresetsView());
  });

  /** AI 提示词模板（PPT 两步、配图、各生成工具的说明）：修改走 PUT /v1/admin/pricing，键 prompt:<key>，值为整段文字或 'default' */
  app.get('/v1/admin/prompts', async (c) => {
    const a = await requireAdmin(c, false);
    if (a instanceof Response) return a;
    return c.json(await ctx.pricing.promptsView());
  });

  // ---- AI 角色（系统角色的增删改查；每次修改须填原因，记录操作人） ----
  app.get('/v1/admin/roles', async (c) => {
    const a = await requireAdmin(c, false);
    if (a instanceof Response) return a;
    return c.json(await ctx.roles.adminView());
  });
  /** 公共部分：管理员 + 原因；run 返回校验结果，成功后返回最新列表 */
  async function roleChange(c: Context, run: (j: Record<string, unknown>, reason: string, operator: string) => Promise<{ ok: true } | { ok: false; error: string; status?: number }>) {
    const a = await requireAdmin(c, true);
    if (a instanceof Response) return a;
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const reason = typeof body.json.reason === 'string' ? body.json.reason.trim().slice(0, 200) : '';
    if (!reason) return fail(c, 400, '请填写修改原因');
    const r = await run(body.json, reason, a.account_id);
    if (!r.ok) return c.json({ error: r.error }, (r.status ?? 400) as 400);
    return c.json(await ctx.roles.adminView());
  }
  app.post('/v1/admin/roles', (c) => roleChange(c, (j, reason, op) => ctx.roles.adminCreate(j, reason, op)));
  app.put('/v1/admin/roles/:id', (c) => roleChange(c, (j, reason, op) => ctx.roles.adminUpdate(c.req.param('id'), j, reason, op)));
  app.post('/v1/admin/roles/:id/reset', (c) => roleChange(c, (_j, reason, op) => ctx.roles.adminReset(c.req.param('id'), reason, op)));
  app.post('/v1/admin/roles/:id/delete', (c) => roleChange(c, (_j, reason, op) => ctx.roles.adminDelete(c.req.param('id'), reason, op)));

  /** 数据与运行：增长指标看板（days 为 7 / 30 / 90，scope 为 all / personal / enterprise） */
  app.get('/v1/admin/stats', async (c) => {
    const a = await requireAdmin(c, false);
    if (a instanceof Response) return a;
    const days = Number(c.req.query('days'));
    const scope = c.req.query('scope') as StatsScope;
    return c.json(await ctx.stats.dashboard((STATS_RANGES as readonly number[]).includes(days) ? days : 30, STATS_SCOPES.includes(scope) ? scope : 'all'));
  });

  /** 数据与运行：服务运行状态、近 24 小时 AI 调用与最近错误 */
  app.get('/v1/admin/runtime', async (c) => {
    const a = await requireAdmin(c, false);
    if (a instanceof Response) return a;
    return c.json({ ...(await ctx.stats.runtime()), speakers: (await ctx.speakerTuning?.status()) ?? null });
  });

  /** 区分发言人：清空纠正例子（阈值回到缺省值，重新从纠正中学习） */
  app.post('/v1/admin/speakers/reset', async (c) => {
    const a = await requireAdmin(c, true);
    if (a instanceof Response) return a;
    if (!ctx.speakerTuning) return fail(c, 404, '未开启区分发言人');
    await ctx.speakerTuning.reset();
    return c.json(await ctx.speakerTuning.status());
  });

  /** 修改个人套餐：tier 为已开放的等级；days 为有效天数（空为长期）；reason 必填；记入 plan_changes（带操作人） */
  app.post('/v1/admin/users/:id/plan', async (c) => {
    const a = await requireAdmin(c, true);
    if (a instanceof Response) return a;
    if (!limiter.hit(`admin-plan:${a.account_id}`, 60, MINUTE, now())) return ctx.tooMany(c);
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const { tier, days } = body.json;
    if (!isPlanTier(tier) || !PLANS.personal[tier].available) return fail(c, 400, '请选择已开放的套餐');
    const d = days === null || days === undefined || days === '' ? null : Number(days);
    if (d !== null && !(Number.isInteger(d) && d > 0 && d <= 3650)) return fail(c, 400, '有效天数应为 1–3650 的整数，或留空表示长期');
    const reason = typeof body.json.reason === 'string' ? body.json.reason.trim().slice(0, 200) : '';
    if (!reason) return fail(c, 400, '请填写修改原因');
    const id = c.req.param('id');
    const cur = (await db.query<{ plan: string }>(`SELECT plan FROM accounts WHERE id = $1`, [id])).rows[0];
    if (!cur) return fail(c, 404, '账号不存在');
    const exp = tier === 'free' || d === null ? null : now() + d * 86_400_000;
    await db.query(`UPDATE accounts SET plan = $1, plan_expires_at = $2 WHERE id = $3`, [tier, exp, id]);
    await db.query(`INSERT INTO plan_changes (id, subject_kind, subject_id, from_tier, to_tier, expires_at, reason, changed_at, changed_by) VALUES ($1, 'account', $2, $3, $4, $5, $6, $7, $8)`, [
      shareId(16),
      id,
      cur.plan,
      tier,
      exp,
      reason,
      now(),
      a.account_id,
    ]);
    await ctx.stats.track('plan_changed', { account: id, props: { subject_kind: 'account', from: cur.plan, to: tier, ...(await ctx.stats.planSnapshot('account', id)) } });
    return c.json(await detail(id));
  });

  /**
   * 重置密码：password 留空时生成 12 位临时密码；reason 必填；记入 admin_actions（带操作人）。
   * 该账号的所有登录（网页、扩展、设备）立即失效；新密码只在这次返回里出现一次，由管理员转告用户。
   */
  app.post('/v1/admin/users/:id/password', async (c) => {
    const a = await requireAdmin(c, true);
    if (a instanceof Response) return a;
    if (!limiter.hit(`admin-password:${a.account_id}`, 20, MINUTE, now())) return ctx.tooMany(c);
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const given = typeof body.json.password === 'string' ? body.json.password : '';
    if (given && !validPassword(given)) return fail(c, 400, '密码长度应为 8–200 位');
    const reason = typeof body.json.reason === 'string' ? body.json.reason.trim().slice(0, 200) : '';
    if (!reason) return fail(c, 400, '请填写重置原因');
    const id = c.req.param('id');
    if (!(await db.query(`SELECT 1 FROM accounts WHERE id = $1`, [id])).rows.length) return fail(c, 404, '账号不存在');
    const password = given || tempPassword();
    await db.query(`UPDATE accounts SET password_hash = $1 WHERE id = $2`, [await hashAccountPassword(password), id]);
    await db.query(`DELETE FROM sessions WHERE account_id = $1`, [id]);
    await db.query(`INSERT INTO admin_actions (id, account_id, kind, reason, actor_id, created_at) VALUES ($1, $2, 'password_reset', $3, $4, $5)`, [shareId(16), id, reason, a.account_id, now()]);
    return c.json({ ...(await detail(id)), password: given ? null : password });
  });

  /** 增减自有豆：delta 为非零整数，reason 必填；扣减后不能为负 */
  app.post('/v1/admin/users/:id/beans', async (c) => {
    const a = await requireAdmin(c, true);
    if (a instanceof Response) return a;
    if (!limiter.hit(`admin-beans:${a.account_id}`, 60, MINUTE, now())) return ctx.tooMany(c);
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const delta = Number(body.json.delta);
    if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > ADMIN_BEANS_MAX) return fail(c, 400, `调整数量应为非零整数，单次最多 ${ADMIN_BEANS_MAX}`);
    const reason = typeof body.json.reason === 'string' ? body.json.reason.trim().slice(0, 200) : '';
    if (!reason) return fail(c, 400, '请填写调整原因');
    const id = c.req.param('id');
    if (!(await db.query(`SELECT 1 FROM accounts WHERE id = $1`, [id])).rows.length) return fail(c, 404, '账号不存在');
    const r = await ctx.beans.adjust(id, delta, reason, a.account_id);
    if (!r.ok) return fail(c, 400, `扣减后余额不能为负（当前自有豆 ${r.own}）`);
    return c.json(await detail(id));
  });
}
