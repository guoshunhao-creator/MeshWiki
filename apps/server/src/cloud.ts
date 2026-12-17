import type { SpeakerTuning } from './chat';
import type { Context, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { BeanService } from './beans';
import type { PricingService } from './pricing';
import type { RoleService } from './roles';
import type { StatsService } from './stats';
import { isTimeZone } from '@meshwiki/operat';
import { DEFAULT_CONFIRM_BEANS, FREE_ITEM_NAMES, FREE_ITEMS, mediaPrefsOf, monthStart, type BeansSummary, type FreeItem, isLang, isPlanTier, isThemeId, isThemeMode, normalizeTts, PLANS, PLAN_TIERS } from '@meshwiki/schema';
import type { ShareSnapshot } from '@meshwiki/schema';
import { parseTitle, renameSnapshot, validateSnapshot } from '@meshwiki/share';
import { canContribute, hashAccountPassword, newToken, normalizeEmail, ROLES, tokenHash, validPassword, verifyAccountPassword, type Role } from './accounts';
import { shareId } from './crypto';
import type { Db } from './db';
import { HOUR, MINUTE, type RateLimiter } from './limit';
import {
  accountPlan,
  contributionCount,
  monthlyUsage,
  isOrgSeat,
  memberCount,
  orgPlan,
  orgSeatCount,
  orgWorkspaceCount,
  overLimit,
  personalWorkspaceCount,
  planInfo,
  workspacePlan,
} from './plans';

/**
 * 云端 v1（M6）：账号、会话、设备、团队工作区、邀请、工作区共享内容。
 *
 * 登录状态两种携带方式：
 * - 扩展：Authorization: Bearer <令牌>（登录时由设备签名，设备自动绑定到账号，设备发布过的分享迁入账号）；
 * - 云端网页：HttpOnly Cookie；用 Cookie 的写请求还须带 x-mw-csrf 头（跨站页面无法设置自定义头，防止跨站请求伪造）。
 *
 * 权限：所有工作区数据都按成员关系检查；viewer 只读，editor 可共享内容并邀请只读成员，owner 管理工作区与成员。
 */

export interface CloudCtx {
  db: Db;
  now: () => number;
  limiter: RateLimiter;
  ipOf: (c: Context) => string;
  tooMany: (c: Context) => Response;
  readJson: (c: Context) => Promise<{ text: string; json: Record<string, unknown> } | Response>;
  /** 请求带了有效的设备签名时返回设备公钥，否则 null */
  deviceOf: (c: Context, body: string) => Promise<string | null>;
  /** 对外地址（生成邀请链接） */
  base: string;
  limits: { registerPerIp: number };
  /** 管理接口令牌（环境变量 ADMIN_TOKEN）；未设置时管理接口关闭 */
  adminToken?: string;
  /** MESH豆与 Mesh ID */
  beans: BeanService;
  /** MESH豆的价格与额度（管理后台可调） */
  pricing: PricingService;
  /** 管理员邮箱（小写）：登录后可进入管理后台 */
  admins: Set<string>;
  /** 增长与运行统计（埋点、活跃） */
  stats: StatsService;
  /** 会议听写区分发言人的阈值（管理后台查看、重置纠正例子）；未开启时为空 */
  speakerTuning?: SpeakerTuning | null;
  /** MeshChat 的 AI 角色（系统角色、个人角色、群里开启的角色） */
  roles: RoleService;
}

/** 邀请码归因 Cookie：打开 MeshChat 邀请链接时写入，注册时据此奖励邀请人 */
export const REF_COOKIE = 'mw_ref';

export type OrgRole = 'owner' | 'admin';

export interface Auth {
  account_id: string;
  kind: 'web' | 'device';
  device_key: string | null;
}

export const SESSION_COOKIE = 'mw_session';
const DAY = 86_400_000;
const SESSION_DAYS = { web: 30, device: 365 } as const;
const LOCAL_KEY = /^[A-Za-z0-9:_-]{1,100}$/;
const ID = /^[A-Za-z0-9_-]{6,40}$/;

/** 读取当前登录账号；无效或未登录返回 null。mutating=true 且用 Cookie 时要求 x-mw-csrf 头 */
export async function authOf(db: Db, now: number, c: Context, mutating = false): Promise<Auth | null> {
  const bearer = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
  const cookie = bearer ? undefined : getCookie(c, SESSION_COOKIE);
  const token = bearer ?? cookie;
  if (!token || token.length > 100) return null;
  if (cookie && mutating && !c.req.header('x-mw-csrf')) return null;
  const row = (
    await db.query<{ account_id: string; kind: 'web' | 'device'; device_key: string | null; expires_at: string | number; last_used_at: string | number }>(
      `SELECT account_id, kind, device_key, expires_at, last_used_at FROM sessions WHERE token_hash = $1`,
      [tokenHash(token)],
    )
  ).rows[0];
  if (!row || Number(row.expires_at) <= now) return null;
  // 最近使用时间：一小时内只更新一次，减少写入
  if (now - Number(row.last_used_at) > HOUR) await db.query(`UPDATE sessions SET last_used_at = $1 WHERE token_hash = $2`, [now, tokenHash(token)]);
  const auth: Auth = { account_id: row.account_id, kind: row.kind, device_key: row.device_key };
  authed.set(c.req.raw, auth);
  return auth;
}

/** 本次请求已识别的登录账号（统计活跃用；未调用 authOf 或未登录时为空） */
const authed = new WeakMap<Request, Auth>();
export const authedOf = (c: Context): Auth | undefined => authed.get(c.req.raw);

export function registerCloudRoutes(app: Hono, ctx: CloudCtx) {
  const { db, now, limiter } = ctx;
  const secure = ctx.base.startsWith('https://');
  const fail = (c: Context, status: 400 | 401 | 403 | 404 | 409, error: string) => c.json({ error }, status);
  /** 套餐限额已满：402，带 code: 'plan_limit' 便于前端提示升级 */
  const limited = (c: Context, body: NonNullable<ReturnType<typeof overLimit>>) => c.json(body, 402);

  async function orgRoleOf(org: string, accountId: string): Promise<OrgRole | null> {
    if (!ID.test(org)) return null;
    return (await db.query<{ role: OrgRole }>(`SELECT role FROM org_admins WHERE org_id = $1 AND account_id = $2`, [org, accountId])).rows[0]?.role ?? null;
  }

  async function orgInfo(org: string) {
    const s = (await orgPlan(db, org, now()))!;
    return planInfo(s, { workspaces: await orgWorkspaceCount(db, org), seats: await orgSeatCount(db, org) });
  }

  async function requireAuth(c: Context, mutating: boolean): Promise<Auth | Response> {
    const a = await authOf(db, now(), c, mutating);
    return a ?? fail(c, 401, '请先登录');
  }

  async function roleIn(ws: string, accountId: string): Promise<Role | null> {
    if (!ID.test(ws)) return null;
    const r = (await db.query<{ role: Role }>(`SELECT role FROM memberships WHERE workspace_id = $1 AND account_id = $2`, [ws, accountId])).rows[0];
    return r?.role ?? null;
  }

  async function createSession(accountId: string, client: 'web' | 'device', deviceKey: string | null) {
    const token = newToken();
    const t = now();
    await db.query(
      `INSERT INTO sessions (token_hash, account_id, kind, device_key, created_at, last_used_at, expires_at) VALUES ($1, $2, $3, $4, $5, $5, $6)`,
      [tokenHash(token), accountId, client, deviceKey, t, t + SESSION_DAYS[client] * DAY],
    );
    return token;
  }
  const setWebCookie = (c: Context, token: string) => setCookie(c, SESSION_COOKIE, token, { httpOnly: true, sameSite: 'Lax', secure, path: '/', maxAge: SESSION_DAYS.web * 86_400 });

  /** 建立会话：网页写 Cookie；扩展返回令牌，并在请求带设备签名时绑定设备、迁入该设备发布过的分享 */
  async function issueSession(c: Context, accountId: string, client: 'web' | 'device', bodyText: string, deviceName: string) {
    const t = now();
    const deviceKey = client === 'device' ? await ctx.deviceOf(c, bodyText) : null;
    const token = await createSession(accountId, client, deviceKey);
    let migrated = 0;
    if (deviceKey) {
      await db.query(
        `INSERT INTO devices (device_key, account_id, name, linked_at) VALUES ($1, $2, $3, $4)
         ON CONFLICT (device_key) DO UPDATE SET account_id = $2, name = $3, linked_at = $4`,
        [deviceKey, accountId, deviceName, t],
      );
      migrated = Number(
        (await db.query<{ n: string }>(`WITH u AS (UPDATE shares SET account_id = $1 WHERE owner_key = $2 AND account_id IS NULL RETURNING 1) SELECT count(*) AS n FROM u`, [accountId, deviceKey])).rows[0]?.n ?? 0,
      );
    }
    const account = (await db.query<{ id: string; email: string; display_name: string }>(`SELECT id, email, display_name FROM accounts WHERE id = $1`, [accountId])).rows[0];
    if (client === 'web') {
      setWebCookie(c, token);
      return c.json({ account, migrated_shares: migrated });
    }
    return c.json({ account, token, device_linked: !!deviceKey, migrated_shares: migrated });
  }

  const clientOf = (v: unknown) => (v === 'device' ? 'device' : 'web');
  const deviceNameOf = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 60) : '浏览器扩展');

  // ---- 注册 ----
  app.post('/v1/auth/register', async (c) => {
    if (!limiter.hit(`register:${ctx.ipOf(c)}`, ctx.limits.registerPerIp, HOUR, now())) return ctx.tooMany(c);
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const email = normalizeEmail(body.json.email);
    if (!email) return fail(c, 400, '邮箱格式不正确');
    if (!validPassword(body.json.password)) return fail(c, 400, '密码长度应为 8–200 位');
    const name = typeof body.json.display_name === 'string' && body.json.display_name.trim() ? body.json.display_name.trim().slice(0, 40) : email.split('@')[0]!;
    if ((await db.query(`SELECT 1 FROM accounts WHERE email = $1`, [email])).rows.length) return fail(c, 409, '该邮箱已注册，请直接登录');
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO accounts (id, email, password_hash, display_name, created_at) VALUES ($1, $2, $3, $4, $5)`, [
      id,
      email,
      await hashAccountPassword(body.json.password as string),
      name,
      now(),
    ]);
    // Mesh ID、注册礼；从邀请链接来的记录邀请关系并奖励邀请人
    const ref = getCookie(c, REF_COOKIE);
    await ctx.beans.onRegister(id, name, ref && /^[A-Za-z0-9_-]{4,64}$/.test(ref) ? ref : null);
    if (ref) deleteCookie(c, REF_COOKIE, { path: '/' });
    return issueSession(c, id, clientOf(body.json.client), body.text, deviceNameOf(body.json.device_name));
  });

  // ---- 登录 ----
  app.post('/v1/auth/login', async (c) => {
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const email = normalizeEmail(body.json.email);
    if (!limiter.hit(`login-ip:${ctx.ipOf(c)}`, 30, 10 * MINUTE, now()) || (email && !limiter.hit(`login:${email}`, 10, 10 * MINUTE, now()))) return ctx.tooMany(c);
    const row = email ? (await db.query<{ id: string; password_hash: string }>(`SELECT id, password_hash FROM accounts WHERE email = $1`, [email])).rows[0] : undefined;
    if (!row || typeof body.json.password !== 'string' || !(await verifyAccountPassword(body.json.password, row.password_hash))) return fail(c, 401, '邮箱或密码错误');
    return issueSession(c, row.id, clientOf(body.json.client), body.text, deviceNameOf(body.json.device_name));
  });

  // ---- 退出 ----
  app.post('/v1/auth/logout', async (c) => {
    const bearer = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
    const token = bearer ?? getCookie(c, SESSION_COOKIE);
    if (token) await db.query(`DELETE FROM sessions WHERE token_hash = $1`, [tokenHash(token)]);
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  // ---- 当前账号 ----
  app.get('/v1/me', async (c) => {
    const a = await requireAuth(c, false);
    if (a instanceof Response) return a;
    const row = (await db.query<Record<string, unknown> & { tts_prefs: string | null }>(`SELECT id, email, display_name, avatar, created_at, ui_lang, ai_lang, ui_theme, ui_mode, tts_prefs, mesh_id, confirm_beans, media_prefs, tz, op_contactable FROM accounts WHERE id = $1`, [a.account_id])).rows[0];
    const account = row && (({ tts_prefs, confirm_beans, media_prefs, ...rest }) => ({ ...rest, media_prefs: mediaPrefsOf(media_prefs), tts: tts_prefs ? normalizeTts(JSON.parse(tts_prefs)) : null, confirm_beans: confirm_beans === null || confirm_beans === undefined ? DEFAULT_CONFIRM_BEANS : Number(confirm_beans), is_admin: ctx.admins.has(String(rest.email)) }))(row);
    const workspaces = (
      await db.query(
        `SELECT w.id, w.name, m.role, w.org_id, o.name AS org_name,
                (SELECT count(*) FROM memberships x WHERE x.workspace_id = w.id) AS member_count,
                (SELECT count(*) FROM contributions k WHERE k.workspace_id = w.id) AS contribution_count
           FROM memberships m JOIN workspaces w ON w.id = m.workspace_id LEFT JOIN organizations o ON o.id = w.org_id
          WHERE m.account_id = $1 ORDER BY m.joined_at`,
        [a.account_id],
      )
    ).rows.map((r) => ({ ...r, member_count: Number(r.member_count), contribution_count: Number(r.contribution_count) }));
    const plan = planInfo(await accountPlan(db, a.account_id, now()), { workspaces: await personalWorkspaceCount(db, a.account_id) });
    const orgRows = (
      await db.query<{ id: string; name: string; role: OrgRole }>(
        `SELECT o.id, o.name, x.role FROM org_admins x JOIN organizations o ON o.id = x.org_id WHERE x.account_id = $1 ORDER BY o.created_at`,
        [a.account_id],
      )
    ).rows;
    const orgs = await Promise.all(orgRows.map(async (o) => ({ ...o, plan: await orgInfo(o.id) })));
    return c.json({ account, session: { kind: a.kind, device_linked: !!a.device_key }, plan, orgs, workspaces });
  });

  /** 修改个人资料：显示名称、界面语言、AI 语言、页面风格与明暗（只改传入的字段） */
  app.put('/v1/me', async (c) => {
    const a = await requireAuth(c, true);
    if (a instanceof Response) return a;
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const j = body.json;
    if (j.display_name !== undefined) {
      const name = typeof j.display_name === 'string' ? j.display_name.trim().slice(0, 40) : '';
      if (!name) return fail(c, 400, '请填写显示名称');
      await db.query(`UPDATE accounts SET display_name = $1 WHERE id = $2`, [name, a.account_id]);
    }
    // 界面语言（null 表示不保存到账号）；AI 回复与纪要语言（群里按群主的设置）
    if (j.ui_lang !== undefined) {
      if (j.ui_lang !== null && !isLang(j.ui_lang)) return fail(c, 400, '请填写有效的语言');
      await db.query(`UPDATE accounts SET ui_lang = $1 WHERE id = $2`, [j.ui_lang, a.account_id]);
    }
    if (j.ai_lang !== undefined) {
      if (!isLang(j.ai_lang)) return fail(c, 400, '请填写有效的语言');
      await db.query(`UPDATE accounts SET ai_lang = $1 WHERE id = $2`, [j.ai_lang, a.account_id]);
    }
    // 时区（MeshChat 前端上报，@AI 写日程时换算“下周三下午”）
    if (j.tz !== undefined) {
      if (!isTimeZone(j.tz)) return fail(c, 400, '时区无效');
      await db.query(`UPDATE accounts SET tz = $1 WHERE id = $2`, [j.tz, a.account_id]);
    }
    // 允许同群成员把我加为日程 / 邮件收件人（邮箱不会显示给对方）
    if (j.op_contactable !== undefined) await db.query(`UPDATE accounts SET op_contactable = $1 WHERE id = $2`, [j.op_contactable === true, a.account_id]);
    // 页面风格与明暗（null 表示不保存到账号）
    if (j.ui_theme !== undefined) {
      if (j.ui_theme !== null && !isThemeId(j.ui_theme)) return fail(c, 400, '请选择有效的页面风格');
      await db.query(`UPDATE accounts SET ui_theme = $1 WHERE id = $2`, [j.ui_theme, a.account_id]);
    }
    if (j.ui_mode !== undefined) {
      if (j.ui_mode !== null && !isThemeMode(j.ui_mode)) return fail(c, 400, '请选择有效的明暗设置');
      await db.query(`UPDATE accounts SET ui_mode = $1 WHERE id = $2`, [j.ui_mode, a.account_id]);
    }
    // AI 创作偏好：每类功能的首选引擎（不填为平台推荐顺序）
    if (j.media_prefs !== undefined) await db.query(`UPDATE accounts SET media_prefs = $1::jsonb WHERE id = $2`, [JSON.stringify(mediaPrefsOf(j.media_prefs)), a.account_id]);
    // 多模态生成前确认的阈值（豆；0 为不提醒）
    if (j.confirm_beans !== undefined) {
      const v = Number(j.confirm_beans);
      if (!Number.isFinite(v) || v < 0 || v > 1000) return fail(c, 400, '请选择有效的提醒阈值');
      await db.query(`UPDATE accounts SET confirm_beans = $1 WHERE id = $2`, [Math.round(v * 100) / 100, a.account_id]);
    }
    // MeshChat 朗读声音（null 表示恢复缺省）
    if (j.tts !== undefined) {
      if (j.tts !== null && typeof j.tts !== 'object') return fail(c, 400, '请选择有效的声音');
      await db.query(`UPDATE accounts SET tts_prefs = $1 WHERE id = $2`, [j.tts === null ? null : JSON.stringify(normalizeTts(j.tts)), a.account_id]);
    }
    return c.json({ ok: true });
  });

  // ---- MESH豆：余额、次数包、流水、邀请统计、价格表；兑换永久权益 ----
  /** 当前生效的价格与额度（所有人可见：价格表、获取规则、兑换价、套餐赠豆） */
  app.get('/v1/pricing', (c) => c.json(ctx.pricing.publicView()));
  app.get('/v1/beans', async (c) => {
    const a = await requireAuth(c, false);
    if (a instanceof Response) return a;
    return c.json({ ...(await ctx.beans.summary(a.account_id)), free_usage: await freeUsage(a.account_id), media_prefs: await mediaPrefsFor(a.account_id) });
  });

  const mediaPrefsFor = async (id: string) => mediaPrefsOf((await db.query<{ media_prefs: unknown }>(`SELECT media_prefs FROM accounts WHERE id = $1`, [id])).rows[0]?.media_prefs);
  /** 本月的免费额度与已用：AI 回复、纪要、语音转写按个人套餐（自己建的群），AI 创作体验按自己发起的 */
  async function freeUsage(id: string): Promise<BeansSummary['free_usage']> {
    const s = await accountPlan(db, id, now());
    const used: Record<FreeItem, number> = {
      ai_reply: await monthlyUsage(db, s, 'ai_reply', now()),
      notes: await monthlyUsage(db, s, 'notes', now()),
      voice: await monthlyUsage(db, s, 'voice_seconds', now()),
      'media:image': 0,
      'media:video': 0,
      'media:music': 0,
      'media:ppt': 0,
      // MeshOperat 动作：本人确认执行的（表由 Operat 建，还没建好时按 0）
      actions: Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM op_actions WHERE actor_id = $1 AND status IN ('queued', 'running', 'done', 'undone') AND created_at >= $2`, [id, monthStart(now())]).catch(() => ({ rows: [] as { n: string }[] }))).rows[0]?.n ?? 0),
    };
    for (const r of (
      await db.query<{ tool: string; n: string }>(
        `SELECT tool, count(*) AS n FROM chat_media_jobs WHERE account_id = $1 AND params->>'trial' = 'true' AND status NOT IN ('error', 'canceled') AND created_at >= $2 GROUP BY tool`,
        [id, monthStart(now())],
      )
    ).rows)
      used[`media:${r.tool}` as FreeItem] = Number(r.n);
    return FREE_ITEMS.map((item) => ({ item, name: FREE_ITEM_NAMES[item], used: used[item], max: ctx.pricing.freeOf(item, s.scope, s.tier) }));
  }
  app.post('/v1/beans/buy', async (c) => {
    const a = await requireAuth(c, true);
    if (a instanceof Response) return a;
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const r = await ctx.beans.buy(a.account_id, String(body.json.item ?? ''));
    if (!r.ok) return c.json({ error: r.error, code: 'beans' }, 402);
    return c.json(await ctx.beans.summary(a.account_id));
  });

  // ---- 免登录跳转：已登录的扩展打开云端网页时，用一次性跳转码换网页会话，不必再登录一次 ----
  // 跳转码 60 秒内有效、只能用一次，只存哈希；next 只接受站内 hash 路由（#/plan 等）
  const handoffs = new Map<string, { account_id: string; next: string; expires: number }>();
  // 跳转目标：云端网页的页面（#/…）或 MeshChat（/chat…）
  const NEXT = /^(#\/[A-Za-z0-9/_-]{0,100}|\/chat(\/[A-Za-z0-9/_-]{0,100})?|\/account(#[a-z]{1,20})?|\/admin)$/;
  app.post('/v1/auth/handoff', async (c) => {
    const a = await requireAuth(c, true);
    if (a instanceof Response) return a;
    if (!limiter.hit(`handoff:${a.account_id}`, 30, HOUR, now())) return ctx.tooMany(c);
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const next = typeof body.json.next === 'string' && NEXT.test(body.json.next) ? body.json.next : '';
    const t = now();
    for (const [k, v] of handoffs) if (v.expires <= t) handoffs.delete(k);
    const code = newToken();
    handoffs.set(tokenHash(code), { account_id: a.account_id, next, expires: t + MINUTE });
    return c.json({ url: `${ctx.base}/auth/handoff?code=${code}` });
  });
  app.get('/auth/handoff', async (c) => {
    const code = c.req.query('code') ?? '';
    const key = tokenHash(code);
    const h = handoffs.get(key);
    handoffs.delete(key);
    if (!h || h.expires <= now()) return c.redirect('/app', 302);
    setWebCookie(c, await createSession(h.account_id, 'web', null));
    return c.redirect(h.next.startsWith('/') ? h.next : `/app${h.next}`, 302);
  });

  // ---- 工作区 ----
  app.post('/v1/workspaces', async (c) => {
    const a = await requireAuth(c, true);
    if (a instanceof Response) return a;
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const name = typeof body.json.name === 'string' ? body.json.name.trim().slice(0, 60) : '';
    if (!name) return fail(c, 400, '请填写工作区名称');
    // 建在组织名下（企业套餐计数），或个人工作区（个人套餐计数）
    const org = typeof body.json.org_id === 'string' && body.json.org_id ? body.json.org_id : null;
    if (org) {
      if (!(await orgRoleOf(org, a.account_id))) return fail(c, 403, '只有组织管理员可以在组织下建工作区');
      const over = overLimit((await orgPlan(db, org, now()))!, 'workspaces', await orgWorkspaceCount(db, org));
      if (over) return limited(c, over);
      // 创建者自己也占一个席位
      if (!(await isOrgSeat(db, org, a.account_id))) {
        const seat = overLimit((await orgPlan(db, org, now()))!, 'seats', await orgSeatCount(db, org));
        if (seat) return limited(c, seat);
      }
    } else {
      const over = overLimit(await accountPlan(db, a.account_id, now()), 'workspaces', await personalWorkspaceCount(db, a.account_id));
      if (over) return limited(c, over);
    }
    if (!limiter.hit(`ws-create:${a.account_id}`, 20, HOUR, now())) return ctx.tooMany(c);
    const id = shareId(12);
    const t = now();
    await db.query(`INSERT INTO workspaces (id, name, created_by, created_at, org_id) VALUES ($1, $2, $3, $4, $5)`, [id, name, a.account_id, t, org]);
    await db.query(`INSERT INTO memberships (workspace_id, account_id, role, joined_at) VALUES ($1, $2, 'owner', $3)`, [id, a.account_id, t]);
    return c.json({ id, name, role: 'owner', org_id: org }, 201);
  });

  app.get('/v1/workspaces/:ws', async (c) => {
    const a = await requireAuth(c, false);
    if (a instanceof Response) return a;
    const ws = c.req.param('ws');
    const role = await roleIn(ws, a.account_id);
    if (!role) return fail(c, 404, '工作区不存在或你不是成员');
    const w = (await db.query(`SELECT w.id, w.name, w.created_at, w.org_id, o.name AS org_name FROM workspaces w LEFT JOIN organizations o ON o.id = w.org_id WHERE w.id = $1`, [ws])).rows[0];
    const members = (
      await db.query(`SELECT a.id, a.display_name, m.role, m.joined_at FROM memberships m JOIN accounts a ON a.id = m.account_id WHERE m.workspace_id = $1 ORDER BY m.joined_at`, [ws])
    ).rows;
    const plan = planInfo((await workspacePlan(db, ws, now()))!, { membersPerWorkspace: members.length, contributionsPerWorkspace: await contributionCount(db, ws) });
    return c.json({ workspace: w, role, members, me: a.account_id, plan });
  });

  app.put('/v1/workspaces/:ws', async (c) => {
    const a = await requireAuth(c, true);
    if (a instanceof Response) return a;
    const ws = c.req.param('ws');
    if ((await roleIn(ws, a.account_id)) !== 'owner') return fail(c, 403, '只有所有者可以修改工作区');
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const name = typeof body.json.name === 'string' ? body.json.name.trim().slice(0, 60) : '';
    if (!name) return fail(c, 400, '请填写工作区名称');
    await db.query(`UPDATE workspaces SET name = $1 WHERE id = $2`, [name, ws]);
    return c.json({ ok: true });
  });

  app.delete('/v1/workspaces/:ws', async (c) => {
    const a = await requireAuth(c, true);
    if (a instanceof Response) return a;
    const ws = c.req.param('ws');
    if ((await roleIn(ws, a.account_id)) !== 'owner') return fail(c, 403, '只有所有者可以删除工作区');
    await db.query(`DELETE FROM workspaces WHERE id = $1`, [ws]);
    return c.json({ ok: true });
  });

  // ---- 邀请 ----
  app.post('/v1/workspaces/:ws/invites', async (c) => {
    const a = await requireAuth(c, true);
    if (a instanceof Response) return a;
    const ws = c.req.param('ws');
    const myRole = await roleIn(ws, a.account_id);
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const role = (ROLES.includes(body.json.role as Role) ? body.json.role : 'viewer') as Role;
    if (role === 'owner') return fail(c, 400, '不能邀请所有者；可在成员加入后调整角色');
    if (!myRole || myRole === 'viewer' || (myRole === 'editor' && role !== 'viewer')) return fail(c, 403, '没有邀请该角色的权限');
    const days = Number.isInteger(body.json.days) && (body.json.days as number) >= 1 && (body.json.days as number) <= 30 ? (body.json.days as number) : 7;
    const maxUses = Number.isInteger(body.json.max_uses) && (body.json.max_uses as number) >= 1 && (body.json.max_uses as number) <= 100 ? (body.json.max_uses as number) : 10;
    const code = shareId(16);
    const t = now();
    await db.query(`INSERT INTO invites (code, workspace_id, role, created_by, created_at, expires_at, max_uses) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [
      code,
      ws,
      role,
      a.account_id,
      t,
      t + days * DAY,
      maxUses,
    ]);
    return c.json({ code, url: `${ctx.base}/join/${code}`, role, expires_at: t + days * DAY, max_uses: maxUses }, 201);
  });

  async function inviteOf(code: string) {
    if (!/^[0-9A-Za-z]{16}$/.test(code)) return undefined;
    return (
      await db.query<{ code: string; workspace_id: string; workspace_name: string; inviter: string; role: Role; expires_at: string; max_uses: number; uses: number; revoked_at: string | null }>(
        `SELECT i.*, w.name AS workspace_name, a.display_name AS inviter FROM invites i
           JOIN workspaces w ON w.id = i.workspace_id JOIN accounts a ON a.id = i.created_by WHERE i.code = $1`,
        [code],
      )
    ).rows[0];
  }
  const inviteValid = (i: { expires_at: string; max_uses: number; uses: number; revoked_at: string | null }) => i.revoked_at === null && Number(i.expires_at) > now() && i.uses < i.max_uses;

  app.get('/v1/invites/:code', async (c) => {
    const i = await inviteOf(c.req.param('code'));
    if (!i) return fail(c, 404, '邀请不存在');
    return c.json({ workspace: i.workspace_name, inviter: i.inviter, role: i.role, valid: inviteValid(i) });
  });

  app.post('/v1/invites/:code/accept', async (c) => {
    const a = await requireAuth(c, true);
    if (a instanceof Response) return a;
    const i = await inviteOf(c.req.param('code'));
    if (!i || !inviteValid(i)) return fail(c, 404, '邀请已失效，请向邀请人索取新的链接');
    const existing = await roleIn(i.workspace_id, a.account_id);
    if (!existing) {
      const s = (await workspacePlan(db, i.workspace_id, now()))!;
      const over = overLimit(s, 'membersPerWorkspace', await memberCount(db, i.workspace_id));
      if (over) return limited(c, { ...over, error: `「${i.workspace_name}」成员已满（${s.def.label} 套餐每个工作区最多 ${over.max} 人），请联系邀请人升级套餐` });
      if (s.scope === 'enterprise' && !(await isOrgSeat(db, s.id, a.account_id))) {
        const seat = overLimit(s, 'seats', await orgSeatCount(db, s.id));
        if (seat) return limited(c, { ...seat, error: `该组织的席位已满（${s.def.label} 最多 ${seat.max} 人），请联系管理员升级套餐` });
      }
      await db.query(`INSERT INTO memberships (workspace_id, account_id, role, joined_at) VALUES ($1, $2, $3, $4)`, [i.workspace_id, a.account_id, i.role, now()]);
      await db.query(`UPDATE invites SET uses = uses + 1 WHERE code = $1`, [i.code]);
    }
    return c.json({ workspace_id: i.workspace_id, role: existing ?? i.role, already_member: !!existing });
  });

  // ---- 成员管理 ----
  async function ownerCount(ws: string) {
    return Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM memberships WHERE workspace_id = $1 AND role = 'owner'`, [ws])).rows[0]?.n ?? 0);
  }

  app.put('/v1/workspaces/:ws/members/:account', async (c) => {
    const a = await requireAuth(c, true);
    if (a instanceof Response) return a;
    const { ws, account } = c.req.param();
    if ((await roleIn(ws, a.account_id)) !== 'owner') return fail(c, 403, '只有所有者可以调整角色');
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const role = body.json.role as Role;
    if (!ROLES.includes(role)) return fail(c, 400, '角色无效');
    const cur = await roleIn(ws, account);
    if (!cur) return fail(c, 404, '成员不存在');
    if (cur === 'owner' && role !== 'owner' && (await ownerCount(ws)) <= 1) return fail(c, 409, '工作区至少需要一位所有者');
    await db.query(`UPDATE memberships SET role = $1 WHERE workspace_id = $2 AND account_id = $3`, [role, ws, account]);
    return c.json({ ok: true });
  });

  /** 移除成员（所有者），或自己退出 */
  app.delete('/v1/workspaces/:ws/members/:account', async (c) => {
    const a = await requireAuth(c, true);
    if (a instanceof Response) return a;
    const { ws, account } = c.req.param();
    const myRole = await roleIn(ws, a.account_id);
    if (!myRole || (account !== a.account_id && myRole !== 'owner')) return fail(c, 403, '没有权限');
    const cur = await roleIn(ws, account);
    if (!cur) return fail(c, 404, '成员不存在');
    if (cur === 'owner' && (await ownerCount(ws)) <= 1) return fail(c, 409, '工作区至少需要一位所有者；请先指定其他所有者或删除工作区');
    await db.query(`DELETE FROM memberships WHERE workspace_id = $1 AND account_id = $2`, [ws, account]);
    return c.json({ ok: true });
  });

  // ---- 共享到工作区的内容（主题 / 会话，经出站网关打码的快照） ----
  app.put('/v1/w/:ws/contributions/:key', async (c) => {
    const a = await requireAuth(c, true);
    if (a instanceof Response) return a;
    const { ws, key } = c.req.param();
    const role = await roleIn(ws, a.account_id);
    if (!role) return fail(c, 404, '工作区不存在或你不是成员');
    if (!canContribute(role)) return fail(c, 403, '只读成员不能共享内容');
    if (!LOCAL_KEY.test(key)) return fail(c, 400, '内容标识无效');
    if (!limiter.hit(`contrib:${a.account_id}`, 200, HOUR, now())) return ctx.tooMany(c);
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const v = validateSnapshot(body.json.snapshot);
    if (!v.ok) return fail(c, 400, v.error);
    // 新增内容才计入限额；更新已有内容不受限
    const exists = (await db.query(`SELECT 1 FROM contributions WHERE workspace_id = $1 AND account_id = $2 AND local_key = $3`, [ws, a.account_id, key])).rows.length > 0;
    if (!exists) {
      const over = overLimit((await workspacePlan(db, ws, now()))!, 'contributionsPerWorkspace', await contributionCount(db, ws));
      if (over) return limited(c, over);
    }
    const t = now();
    const r = (
      await db.query<{ id: string; version: number }>(
        `INSERT INTO contributions (id, workspace_id, account_id, local_key, title, snapshot, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $7)
         ON CONFLICT (workspace_id, account_id, local_key)
         DO UPDATE SET title = $5, snapshot = $6::jsonb, updated_at = $7, version = contributions.version + 1
         RETURNING id, version`,
        [shareId(12), ws, a.account_id, key, v.snapshot.title, JSON.stringify(v.snapshot), t],
      )
    ).rows[0]!;
    return c.json({ id: r.id, version: r.version });
  });

  /** 修改自己共享的内容的标题（内容不变） */
  app.put('/v1/w/:ws/contributions/:id/title', async (c) => {
    const a = await requireAuth(c, true);
    if (a instanceof Response) return a;
    const { ws, id } = c.req.param();
    const role = await roleIn(ws, a.account_id);
    if (!role) return fail(c, 404, '工作区不存在或你不是成员');
    if (!canContribute(role)) return fail(c, 403, '只读成员不能共享内容');
    if (!limiter.hit(`contrib:${a.account_id}`, 200, HOUR, now())) return ctx.tooMany(c);
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const title = parseTitle(body.json.title);
    if (!title) return fail(c, 400, '标题长度应为 1–200');
    const row = (await db.query<{ snapshot: ShareSnapshot }>(`SELECT snapshot FROM contributions WHERE workspace_id = $1 AND id = $2 AND account_id = $3`, [ws, id, a.account_id])).rows[0];
    if (!row) return fail(c, 404, '内容不存在');
    await db.query(`UPDATE contributions SET title = $1, snapshot = $2::jsonb, updated_at = $3, version = version + 1 WHERE id = $4`, [title, JSON.stringify(renameSnapshot(row.snapshot, title)), now(), id]);
    return c.json({ id, title });
  });

  app.delete('/v1/w/:ws/contributions/:key', async (c) => {
    const a = await requireAuth(c, true);
    if (a instanceof Response) return a;
    const { ws, key } = c.req.param();
    if (!(await roleIn(ws, a.account_id))) return fail(c, 404, '工作区不存在或你不是成员');
    await db.query(`DELETE FROM contributions WHERE workspace_id = $1 AND account_id = $2 AND local_key = $3`, [ws, a.account_id, key]);
    return c.json({ ok: true });
  });

  app.get('/v1/w/:ws/contributions', async (c) => {
    const a = await requireAuth(c, false);
    if (a instanceof Response) return a;
    const ws = c.req.param('ws');
    if (!(await roleIn(ws, a.account_id))) return fail(c, 404, '工作区不存在或你不是成员');
    const rows = (
      await db.query<Record<string, unknown>>(
        `SELECT k.id, k.local_key, k.title, k.version, k.created_at, k.updated_at, k.account_id, a.display_name AS author,
                jsonb_array_length(k.snapshot->'items') AS item_count, jsonb_array_length(k.snapshot->'sources') AS source_count
           FROM contributions k JOIN accounts a ON a.id = k.account_id
          WHERE k.workspace_id = $1 ORDER BY k.updated_at DESC LIMIT 1000`,
        [ws],
      )
    ).rows;
    return c.json({
      contributions: rows.map((r) => ({
        ...r,
        mine: r.account_id === a.account_id,
        item_count: Number(r.item_count),
        source_count: Number(r.source_count),
        created_at: Number(r.created_at),
        updated_at: Number(r.updated_at),
      })),
    });
  });

  app.get('/v1/w/:ws/contributions/:id', async (c) => {
    const a = await requireAuth(c, false);
    if (a instanceof Response) return a;
    const { ws, id } = c.req.param();
    if (!(await roleIn(ws, a.account_id))) return fail(c, 404, '工作区不存在或你不是成员');
    const r = (
      await db.query<Record<string, unknown>>(
        `SELECT k.id, k.title, k.snapshot, k.version, k.updated_at, k.account_id, a.display_name AS author
           FROM contributions k JOIN accounts a ON a.id = k.account_id WHERE k.workspace_id = $1 AND k.id = $2`,
        [ws, id],
      )
    ).rows[0];
    if (!r) return fail(c, 404, '内容不存在');
    return c.json({ ...r, mine: r.account_id === a.account_id, updated_at: Number(r.updated_at) });
  });

  /** 账号下的公开分享（云端网页“我的分享”；扩展仍用设备签名的 /v1/shares） */
  app.get('/v1/account/shares', async (c) => {
    const a = await requireAuth(c, false);
    if (a instanceof Response) return a;
    const t = now();
    const rows = (
      await db.query<Record<string, unknown>>(
        `SELECT id, title, password_hash IS NOT NULL AS has_password, expires_at, revoked_at, view_count, created_at,
                jsonb_array_length(snapshot->'items') AS item_count
           FROM shares WHERE account_id = $1 ORDER BY created_at DESC LIMIT 500`,
        [a.account_id],
      )
    ).rows;
    return c.json({
      shares: rows.map((r) => ({
        id: r.id,
        url: `${ctx.base}/s/${r.id}`,
        title: r.title,
        has_password: r.has_password,
        item_count: Number(r.item_count),
        view_count: Number(r.view_count),
        created_at: Number(r.created_at),
        status: r.revoked_at !== null ? 'revoked' : r.expires_at !== null && Number(r.expires_at) <= t ? 'expired' : 'active',
      })),
    });
  });

  /** 在云端网页修改自己的分享标题（链接与内容不变） */
  app.put('/v1/account/shares/:id', async (c) => {
    const a = await requireAuth(c, true);
    if (a instanceof Response) return a;
    if (!limiter.hit(`share-title:${a.account_id}`, 200, HOUR, now())) return ctx.tooMany(c);
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const title = parseTitle(body.json.title);
    if (!title) return fail(c, 400, '标题长度应为 1–200');
    const id = c.req.param('id');
    const row = (await db.query<{ snapshot: ShareSnapshot; revoked_at: unknown }>(`SELECT snapshot, revoked_at FROM shares WHERE id = $1 AND account_id = $2`, [id, a.account_id])).rows[0];
    if (!row) return fail(c, 404, '分享不存在');
    if (row.revoked_at !== null) return fail(c, 409, '已撤销的分享不能修改');
    await db.query(`UPDATE shares SET title = $1, snapshot = $2::jsonb, updated_at = $3, version = version + 1 WHERE id = $4`, [title, JSON.stringify(renameSnapshot(row.snapshot, title)), now(), id]);
    return c.json({ id, title });
  });

  /** 某个本地内容（主题 / 会话）已共享到了哪些工作区（扩展用于显示“已共享到 …”） */
  app.get('/v1/contributions', async (c) => {
    const a = await requireAuth(c, false);
    if (a instanceof Response) return a;
    const key = c.req.query('local_key') ?? '';
    if (!LOCAL_KEY.test(key)) return fail(c, 400, '内容标识无效');
    const rows = (
      await db.query(
        `SELECT k.workspace_id, w.name AS workspace_name, k.id, k.title, k.version, k.updated_at FROM contributions k JOIN workspaces w ON w.id = k.workspace_id
          WHERE k.account_id = $1 AND k.local_key = $2`,
        [a.account_id, key],
      )
    ).rows;
    return c.json({ contributions: rows.map((r) => ({ ...r, updated_at: Number(r.updated_at) })) });
  });

  // ---- 套餐目录（公开） ----
  app.get('/v1/plans', (c) => c.json({ tiers: PLAN_TIERS, plans: PLANS }));

  // ---- 组织（企业）：组织名下的工作区按企业套餐计限额与席位；org_admins 只记管理员（所有者 / 管理员） ----
  app.post('/v1/orgs', async (c) => {
    const a = await requireAuth(c, true);
    if (a instanceof Response) return a;
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const name = typeof body.json.name === 'string' ? body.json.name.trim().slice(0, 80) : '';
    if (!name) return fail(c, 400, '请填写组织名称');
    if (!limiter.hit(`org-create:${a.account_id}`, 5, HOUR, now())) return ctx.tooMany(c);
    const id = shareId(12);
    const t = now();
    await db.query(`INSERT INTO organizations (id, name, created_by, created_at) VALUES ($1, $2, $3, $4)`, [id, name, a.account_id, t]);
    await db.query(`INSERT INTO org_admins (org_id, account_id, role, added_at) VALUES ($1, $2, 'owner', $3)`, [id, a.account_id, t]);
    return c.json({ id, name, role: 'owner', plan: await orgInfo(id) }, 201);
  });

  app.get('/v1/orgs/:org', async (c) => {
    const a = await requireAuth(c, false);
    if (a instanceof Response) return a;
    const org = c.req.param('org');
    const role = await orgRoleOf(org, a.account_id);
    if (!role) return fail(c, 404, '组织不存在或你不是管理员');
    const o = (await db.query(`SELECT id, name, created_at FROM organizations WHERE id = $1`, [org])).rows[0];
    const admins = (await db.query(`SELECT a.id, a.display_name, x.role FROM org_admins x JOIN accounts a ON a.id = x.account_id WHERE x.org_id = $1 ORDER BY x.added_at`, [org])).rows;
    const workspaces = (
      await db.query(
        `SELECT w.id, w.name, (SELECT count(*) FROM memberships m WHERE m.workspace_id = w.id) AS member_count FROM workspaces w WHERE w.org_id = $1 ORDER BY w.created_at`,
        [org],
      )
    ).rows.map((r) => ({ ...r, member_count: Number(r.member_count) }));
    return c.json({ org: o, role, admins, workspaces, plan: await orgInfo(org) });
  });

  app.put('/v1/orgs/:org', async (c) => {
    const a = await requireAuth(c, true);
    if (a instanceof Response) return a;
    const org = c.req.param('org');
    if ((await orgRoleOf(org, a.account_id)) !== 'owner') return fail(c, 403, '只有组织所有者可以修改');
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const name = typeof body.json.name === 'string' ? body.json.name.trim().slice(0, 80) : '';
    if (!name) return fail(c, 400, '请填写组织名称');
    await db.query(`UPDATE organizations SET name = $1 WHERE id = $2`, [name, org]);
    return c.json({ ok: true });
  });

  // ---- 管理接口：设置套餐（暂无在线支付；由运营在服务器上调用，需 ADMIN_TOKEN） ----
  const adminOk = (c: Context) => {
    const want = ctx.adminToken;
    const got = c.req.header('x-mw-admin');
    if (!want || !got) return false;
    const h = (v: string) => createHash('sha256').update(v).digest();
    return timingSafeEqual(h(want), h(got));
  };

  app.post('/v1/admin/plan', async (c) => {
    if (!adminOk(c)) return c.json({ error: 'not found' }, 404);
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const { kind, email, org_id, tier, expires_at, reason } = body.json as Record<string, unknown>;
    if (!isPlanTier(tier)) return fail(c, 400, `等级应为 ${PLAN_TIERS.join(' / ')}`);
    const exp = expires_at === null || expires_at === undefined ? null : Number(expires_at);
    if (exp !== null && !Number.isFinite(exp)) return fail(c, 400, 'expires_at 应为毫秒时间戳或 null');
    let id: string | undefined;
    let from: string | undefined;
    if (kind === 'account') {
      const r = (await db.query<{ id: string; plan: string }>(`SELECT id, plan FROM accounts WHERE email = $1`, [normalizeEmail(email)])).rows[0];
      if (!r) return fail(c, 404, '账号不存在');
      ({ id, plan: from } = r);
      await db.query(`UPDATE accounts SET plan = $1, plan_expires_at = $2 WHERE id = $3`, [tier, exp, id]);
    } else if (kind === 'org') {
      const r = typeof org_id === 'string' ? (await db.query<{ id: string; plan: string }>(`SELECT id, plan FROM organizations WHERE id = $1`, [org_id])).rows[0] : undefined;
      if (!r) return fail(c, 404, '组织不存在');
      ({ id, plan: from } = r);
      await db.query(`UPDATE organizations SET plan = $1, plan_expires_at = $2 WHERE id = $3`, [tier, exp, id]);
    } else return fail(c, 400, "kind 应为 'account' 或 'org'");
    await db.query(
      `INSERT INTO plan_changes (id, subject_kind, subject_id, from_tier, to_tier, expires_at, reason, changed_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [shareId(16), kind, id, from, tier, exp, typeof reason === 'string' ? reason.slice(0, 200) : 'admin', now()],
    );
    // 统计：套餐变更时的规模快照（企业转化阈值）
    await ctx.stats.track('plan_changed', { account: kind === 'account' ? id : null, org: kind === 'org' ? id : null, props: { subject_kind: kind, from, to: tier, ...(await ctx.stats.planSnapshot(kind, id!)) } });
    return c.json({ ok: true, kind, id, from, to: tier, expires_at: exp });
  });

  const accountByEmail = async (email: unknown) => (await db.query<{ id: string }>(`SELECT id FROM accounts WHERE email = $1`, [normalizeEmail(email)])).rows[0]?.id;

  /** 运营发放MESH豆（负数为扣回），记录原因 */
  app.post('/v1/admin/beans', async (c) => {
    if (!adminOk(c)) return c.json({ error: 'not found' }, 404);
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const id = await accountByEmail(body.json.email);
    if (!id) return fail(c, 404, '账号不存在');
    const n = Number(body.json.beans);
    if (!Number.isInteger(n) || n === 0 || Math.abs(n) > 100_000) return fail(c, 400, 'beans 应为非零整数');
    await ctx.beans.grant(id, n, typeof body.json.reason === 'string' ? body.json.reason.slice(0, 200) : '运营发放');
    return c.json({ ok: true, own: await ctx.beans.own(id) });
  });

  /** 授予指定 Mesh ID（靓号等）；原编号作废 */
  app.post('/v1/admin/mesh-id', async (c) => {
    if (!adminOk(c)) return c.json({ error: 'not found' }, 404);
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const id = await accountByEmail(body.json.email);
    if (!id) return fail(c, 404, '账号不存在');
    const r = await ctx.beans.grantMeshId(id, Number(body.json.mesh_id));
    if (!r.ok) return fail(c, 400, r.error);
    return c.json(r);
  });
}
