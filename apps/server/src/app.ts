import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { getCookie } from 'hono/cookie';
import { DEFAULT_MEETING_PRICE, isLang, MEDIA_UPLOAD_MAX_BYTES, LANG_KEY, langFromPrefs, PPT_PAGE_PRICE, type Lang, type ModelPreset, type PresetKey, type SharePageData, type ShareSnapshot } from '@meshwiki/schema';
import { defaultPresets } from './ai/presets';
import { accountPlan as accountPlanOf, orgPlan as orgPlanOf } from './plans';
import { HEADER_KEY, HEADER_SIG, HEADER_TIME, parseTitle, renameSnapshot, validateSnapshot, verifyRequest } from '@meshwiki/share';
import { hashPassword, shareId, verifyPassword } from './crypto';
import type { Db } from './db';
import { authedOf, authOf, registerCloudRoutes, type CloudCtx } from './cloud';
import { activityKinds, platformOf, registerActivityRoutes, statsService } from './stats';
import { CHAT_MODULE, ChatHub, mountChat, speakerTuning, type ChatCtx } from './chat';
import { localBridge } from './bridge/local';
import type { LlmProvider } from './ai/llm';
import { defaultMakeLlm, modelResolver, registerAiModelRoutes, type MakeLlm } from './ai/models';
import type { Diarization, MeetingAsr, MeetingEngine, PlatformModel, TtsEngine, WebSearch } from './ai/index';
import type { MediaSetup } from './ai/media';
import type { AsrProvider } from './ai/asr';
import type { TtsProvider } from './ai/tts';
import { beanService } from './beans';
import { pricingService } from './pricing';
import { registerAdminRoutes } from './admin';
import { roleService } from './roles';
import { sealer } from './secret';
import { createOperatService, registerOperatRoutes } from './operat';
import type { DiscoverDeps, Mailer, NetDeps, SmtpConfig } from '@meshwiki/operat';
import { randomBytes } from 'node:crypto';
import { DEFAULT_LIMITS, HOUR, MINUTE, RateLimiter, type Limits } from './limit';
import { renderAppPage, renderHomePage, renderInstallPage, renderSharePage, THEME_BOOT_JS } from './page';

export interface AppOptions {
  db: Db;
  /** 对外访问地址（生成分享链接用），如 https://share.example.com */
  publicUrl: string;
  now?: () => number;
  /**
   * 访问者 IP 的来源：'cloudflare' 表示经 Cloudflare Tunnel 转发，取 CF-Connecting-IP；
   * 缺省时不信任任何转发头（服务器只监听本机，所有请求视为同一来源）。
   */
  /** 访问者 IP 的来源：cloudflare 读 CF-Connecting-IP；proxy 读本机反向代理（Caddy / Nginx）设置的 X-Forwarded-For 最后一项；不设时视为同一来源 */
  trustProxy?: 'cloudflare' | 'proxy';
  /** 限流上限（测试时可调小） */
  limits?: Partial<Limits>;
  /** 管理接口令牌（设置套餐等）；未设置时管理接口关闭 */
  adminToken?: string;
  /** 测试版扩展安装包（zip）路径；设置后安装说明页提供下载 */
  betaZip?: string;
  /** 安装引导的目标地址（如 Chrome 商店页）；缺省时显示内置的测试版说明页 */
  installUrl?: string;
  /** 分享页前端：构建产物目录 apps/web/dist（含 index.html 与 assets/）；缺省时分享页为纯文字 */
  web?: { template: string; assetsDir: string };
  /** 模块开关：MeshChat 群聊（默认开启）。账号、组织、套餐为公共底座，始终开启 */
  modules?: { chat?: boolean };
  /** MeshChat 前端：构建产物目录 apps/chat/dist（在 /chat 提供，资源在 /chat/assets/） */
  chatWeb?: { template: string; assetsDir: string };
  /** MeshChat 的平台模型（@AI 回复、纪要；所有用户可用）与缺省模型 ID；未提供时用 chatLlm 作为唯一的平台模型 */
  chatModels?: { models: PlatformModel[]; defaultId: string | null };
  /** 单个平台模型（测试用的简写）；chatModels 与它都未提供时 AI 不可用 */
  chatLlm?: LlmProvider;
  /** 覆盖 @AI 的处理（测试用）；缺省时用 chatLlm 生成回复 */
  chatAi?: (ctx: ChatCtx) => ChatCtx['onAiMention'];
  /** MeshChat 的语音识别（C4）；未提供时语音输入不可用 */
  chatAsr?: AsrProvider;
  /** AI 声音的各档（或单个语音合成服务，视为一档免费的 default） */
  chatTts?: TtsEngine[] | TtsProvider | null;
  /** 联网搜索（群开启“联网”后 AI 按需搜索） */
  chatSearch?: WebSearch | null;
  /** 会议听写的引擎（第一个为缺省；也可以是单个引擎的简写）；未提供时沿用 chatAsr、缺省价格；null 或空数组为关闭 */
  chatMeeting?: MeetingEngine[] | MeetingAsr | null;
  /** 会议听写区分发言人（声音特征提取 + 固定阈值）；不提供时不区分 */
  chatDiarization?: Diarization | null;
  /**
   * 会议听写的 AI 校对：model 为平台模型 id（缺省为缺省模型），也可直接给 llm（测试用）；不传或为 null 时不校对。
   * 模拟模型（AI_MOCK）不用于校对
   */
  meetingPolish?: { model?: string; llm?: LlmProvider; timeoutMs?: number } | null;
  /** 管理员邮箱（登录后可进入管理后台） */
  admins?: string[];
  /** 加密用户 API Key 的密钥（32 字节）；缺省时每次启动随机生成（仅测试用，重启后无法解密已保存的 Key） */
  secret?: Buffer;
  /** 用户自备模型的调用实现（测试时替换为模拟） */
  makeLlm?: MakeLlm;
  /** 多模态：生成引擎、文件目录与容量；不提供时不能发图片，也没有生成功能 */
  chatMedia?: MediaSetup | null;
  /** 群文件的缺省目录（数据目录下的 media）；chatMedia.dir 优先；都没有时用临时目录（测试） */
  mediaDir?: string;
  /** 识图模型（平台模型 id）：对话模型不能看图时把图片转成文字；缺省为 id 为 gemini 的模型，没有时为第一个能看图的模型 */
  chatVisionModel?: string;
  /** 各档套餐模型组合的缺省值（meshwiki.models.json 整理后的；不给时按平台缺省模型推出） */
  modelPresets?: Record<PresetKey, ModelPreset>;
  /** MeshOperat（写日程、发邮件、存纪要）：平台发信（不给时没有这一级）、每人每天发信上限；timers 为 false 时到点发信由测试手动 tick */
  operat?: { mailer?: Mailer | null; mailPerDay?: number; timers?: boolean; sendDelayMs?: number; makeMailer?: (cfg: SmtpConfig) => Mailer; discover?: DiscoverDeps; net?: NetDeps };
}

interface ShareRow {
  id: string;
  owner_key: string;
  /** 已登录账号发布的分享 */
  account_id: string | null;
  title: string;
  snapshot: ShareSnapshot;
  password_hash: string | null;
  expires_at: number | string | null;
  revoked_at: number | string | null;
  view_count: number;
  followup_count: number;
  save_count: number;
  install_click_count: number;
  version: number;
  created_at: number | string;
  updated_at: number | string;
}

const DAY = 86_400_000;

/** 分享页的内容安全策略：分享内容来自用户，只允许本站脚本；图片允许外链（Markdown 图片） */
const SHARE_PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https: data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** 群聊页：在分享页策略基础上允许播放合成语音与群文件的音视频（media-src），以及待发图片的本地预览（img-src blob:） */
const CHAT_PAGE_CSP = SHARE_PAGE_CSP.replace("connect-src 'self'", "connect-src 'self'; media-src 'self' blob: data:").replace("img-src 'self' https: data:", "img-src 'self' https: data: blob:");

const ASSET_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
};

/** 访问密码错误次数限制：每个分享 10 分钟内最多错 10 次 */
const PW_WINDOW_MS = 10 * 60_000;
const PW_MAX_FAILS = 10;
/** 服务器渲染页面的语言：浏览器里保存的选择（Cookie）优先，否则按请求头的语言偏好 */
function reqLang(c: Context): Lang {
  const v = getCookie(c, LANG_KEY);
  return isLang(v) ? v : langFromPrefs(c.req.header('accept-language'));
}
const num = (v: number | string | null) => (v === null ? null : Number(v));

/** 公开给接收者的状态 */
function shareStatus(row: ShareRow, now: number): 'active' | 'revoked' | 'expired' {
  if (row.revoked_at !== null) return 'revoked';
  if (row.expires_at !== null && Number(row.expires_at) <= now) return 'expired';
  return 'active';
}

/** 有效期：null 表示永久；否则 1–3650 天 */
function parseExpiry(v: unknown, now: number): { ok: true; value: number | null } | { ok: false } {
  if (v === undefined || v === null) return { ok: true, value: null };
  if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 3650) return { ok: true, value: now + v * DAY };
  return { ok: false };
}

function parsePassword(v: unknown): { ok: true; value: string | null } | { ok: false } {
  if (v === undefined || v === null || v === '') return { ok: true, value: null };
  if (typeof v === 'string' && v.length >= 4 && v.length <= 100) return { ok: true, value: v };
  return { ok: false };
}

/** 接收者转化事件 → 计数列 */
const EVENT_COLUMN = { followup: 'followup_count', save: 'save_count' } as const;

export function createApp({ db, publicUrl, now = Date.now, web, installUrl, trustProxy, limits: limitOpts, betaZip, adminToken, modules, chatWeb, chatAi, chatAsr, chatTts, chatSearch, chatMeeting, chatDiarization, meetingPolish, admins, chatLlm, chatModels, secret, makeLlm = defaultMakeLlm, chatMedia, mediaDir, chatVisionModel, modelPresets, operat }: AppOptions) {
  const app = new Hono();
  const limits = { ...DEFAULT_LIMITS, ...limitOpts };
  const limiter = new RateLimiter();
  const ipOf = (c: Context) =>
    trustProxy === 'cloudflare'
      ? c.req.header('cf-connecting-ip') || 'unknown'
      : trustProxy === 'proxy'
        ? c.req.header('x-forwarded-for')?.split(',').pop()?.trim() || 'unknown'
        : 'local';
  const tooMany = (c: Context) => c.json({ error: '操作太频繁，请稍后再试' }, 429);
  const pwFails = new Map<string, { count: number; reset: number }>();
  const base = publicUrl.replace(/\/$/, '');

  // 扩展页面（chrome-extension://）与分享页都会调用接口
  app.use(
    '/v1/*',
    cors({
      origin: (o) => o || '*',
      allowHeaders: ['content-type', 'authorization', 'x-mw-csrf', HEADER_KEY, HEADER_TIME, HEADER_SIG, 'x-mw-password'],
      allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      maxAge: 600,
    }),
  );
  // 读取限流（分享页与公开接口）
  app.use('*', async (c, next) => {
    // 群文件（图片缩略图等）只有群成员能取，一页可能有很多张，不计入读取限流
    if (c.req.method === 'GET' && (c.req.path.startsWith('/s/') || c.req.path.startsWith('/v1/')) && !c.req.path.startsWith('/v1/chat/assets/')) {
      if (!limiter.hit(`read:${ipOf(c)}`, limits.readPerIp, MINUTE, now())) return tooMany(c);
    }
    return next();
  });
  // 请求体上限 2 MB；上传图片（群文件）为 10 MB
  const smallBody = bodyLimit({ maxSize: 2 * 1024 * 1024, onError: (c) => c.json({ error: '内容过大（最多 2 MB）' }, 413) });
  const uploadBody = bodyLimit({ maxSize: MEDIA_UPLOAD_MAX_BYTES, onError: (c) => c.json({ error: '图片过大（最多 10 MB）' }, 413) });
  app.use('/v1/*', (c, next) => (c.req.method === 'POST' && /^\/v1\/chat\/groups\/[^/]+\/assets$/.test(c.req.path) ? uploadBody(c, next) : smallBody(c, next)));
  // 统计：登录用户的当天活跃（访问 / 发消息 / MeshWiki，按接口判断）；402 额度拦截记为付费墙曝光
  app.use('/v1/*', async (c, next) => {
    await next();
    const a = authedOf(c);
    if (a && c.res.status < 400) void stats.touch(a.account_id, activityKinds(c.req.method, c.req.path), platformOf(c, a.kind === 'device'));
    if (c.res.status === 402) {
      try {
        const body = (await c.res.clone().json()) as { code?: string; limit?: string };
        const trigger = body.code === 'beans' ? 'bean_empty' : body.code === 'plan_limit' ? `plan_limit:${body.limit ?? ''}` : null;
        const group = /^\/v1\/chat\/groups\/([A-Za-z0-9_-]{6,40})/.exec(c.req.path)?.[1] ?? null;
        const feature = /\/tts$/.test(c.req.path) ? 'tts' : c.req.path.includes('/notes') ? 'notes' : undefined;
        if (trigger) void stats.track('paywall_exposure', { account: a?.account_id ?? null, group, ...(group ? {} : { org: null }), platform: platformOf(c, a?.kind === 'device'), props: { trigger, ...(feature ? { feature } : {}) } });
      } catch {
        /* 响应不是 JSON */
      }
    }
  });

  /** 校验签名，返回设备公钥；失败时返回错误响应 */
  async function requireDevice(c: Context, body: string): Promise<string | Response> {
    const url = new URL(c.req.url);
    const r = await verifyRequest(
      { key: c.req.header(HEADER_KEY), time: c.req.header(HEADER_TIME), sig: c.req.header(HEADER_SIG) },
      c.req.method,
      url.pathname + url.search,
      body,
      now(),
    );
    return r.ok ? r.publicKey : c.json({ error: r.reason }, 401);
  }

  /** 请求带设备签名时返回设备公钥，否则 null（不报错） */
  async function deviceOf(c: Context, body: string): Promise<string | null> {
    if (!c.req.header(HEADER_SIG)) return null;
    const r = await requireDevice(c, body);
    return typeof r === 'string' ? r : null;
  }

  /** 已登录账号（扩展用令牌）；分享归属除设备外也认账号，同一账号的任一设备都能管理 */
  const accountOf = async (c: Context) => (await authOf(db, now(), c, false))?.account_id ?? null;
  const ownsShare = (row: ShareRow & { account_id?: string | null }, device: string, account: string | null) =>
    row.owner_key === device || (!!account && row.account_id === account);

  async function readJson(c: Context): Promise<{ text: string; json: Record<string, unknown> } | Response> {
    const text = await c.req.text();
    try {
      const json = JSON.parse(text || '{}') as unknown;
      if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error();
      return { text, json: json as Record<string, unknown> };
    } catch {
      return c.json({ error: '请求体不是有效的 JSON' }, 400);
    }
  }

  async function getRow(id: string): Promise<ShareRow | undefined> {
    if (!/^[0-9A-Za-z]{6,20}$/.test(id)) return undefined;
    return (await db.query<ShareRow>(`SELECT * FROM shares WHERE id = $1`, [id])).rows[0];
  }

  const linkOf = (id: string) => `${base}/s/${id}`;

  app.get('/health', (c) => c.json({ ok: true }));

  // ---- 创建分享 ----
  app.post('/v1/shares', async (c) => {
    const body = await readJson(c);
    if (body instanceof Response) return body;
    const owner = await requireDevice(c, body.text);
    if (typeof owner !== 'string') return owner;
    const t = now();
    if (!limiter.hit(`create:${owner}`, limits.createPerDevice, HOUR, t) || !limiter.hit(`create-ip:${ipOf(c)}`, limits.createPerIp, HOUR, t)) return tooMany(c);
    const v = validateSnapshot(body.json.snapshot);
    if (!v.ok) return c.json({ error: v.error }, 400);
    const active = await db.query<{ n: number | string }>(
      `SELECT count(*) AS n FROM shares WHERE owner_key = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > $2)`,
      [owner, t],
    );
    if (Number(active.rows[0]?.n ?? 0) >= limits.sharesPerDevice) return c.json({ error: `有效分享已达上限（${limits.sharesPerDevice} 个），请先在“我的分享”中撤销不需要的` }, 409);
    const exp = parseExpiry(body.json.expires_in_days, t);
    if (!exp.ok) return c.json({ error: '有效期无效' }, 400);
    const pw = parsePassword(body.json.password);
    if (!pw.ok) return c.json({ error: '访问密码长度应为 4–100' }, 400);
    const id = shareId();
    await db.query(
      `INSERT INTO shares (id, owner_key, title, snapshot, password_hash, expires_at, created_at, updated_at, account_id)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $7, $8)`,
      [id, owner, v.snapshot.title, JSON.stringify(v.snapshot), pw.value ? await hashPassword(pw.value) : null, exp.value, t, await accountOf(c)],
    );
    return c.json({ id, url: linkOf(id), expires_at: exp.value }, 201);
  });

  // ---- 我的分享（签名设备；已登录时包括同一账号其他设备的分享） ----
  app.get('/v1/shares', async (c) => {
    const owner = await requireDevice(c, '');
    if (typeof owner !== 'string') return owner;
    const account = await accountOf(c);
    const rows = (
      await db.query<ShareRow>(
        `SELECT id, owner_key, title, password_hash, expires_at, revoked_at, view_count, followup_count, save_count, install_click_count,
                version, created_at, updated_at,
                jsonb_array_length(snapshot->'items') AS item_count
           FROM shares WHERE owner_key = $1 OR ($2::text IS NOT NULL AND account_id = $2) ORDER BY created_at DESC LIMIT 500`,
        [owner, account],
      )
    ).rows as Array<ShareRow & { item_count: number }>;
    const t = now();
    return c.json({
      shares: rows.map((r) => ({
        id: r.id,
        url: linkOf(r.id),
        title: r.title,
        item_count: Number(r.item_count),
        has_password: r.password_hash !== null,
        status: shareStatus(r, t),
        expires_at: num(r.expires_at),
        view_count: r.view_count,
        followup_count: r.followup_count,
        save_count: r.save_count,
        install_click_count: r.install_click_count,
        version: r.version,
        created_at: num(r.created_at),
        updated_at: num(r.updated_at),
      })),
    });
  });

  // ---- 读取分享（公开；有密码时需在请求头提供） ----
  app.get('/v1/shares/:id', async (c) => {
    const row = await getRow(c.req.param('id'));
    if (!row) return c.json({ error: '分享不存在' }, 404);
    const status = shareStatus(row, now());
    if (status !== 'active') return c.json({ error: status === 'revoked' ? '分享者已撤销此分享' : '此分享已过期', status }, 410);
    if (row.password_hash) {
      const pw = c.req.header('x-mw-password');
      if (!pw) return c.json({ error: '需要访问密码', password_required: true }, 401);
      const t = now();
      let f = pwFails.get(row.id);
      if (f && f.reset <= t) f = undefined;
      if (f && f.count >= PW_MAX_FAILS) return c.json({ error: '密码错误次数过多，请 10 分钟后再试', password_required: true }, 429);
      if (!(await verifyPassword(pw, row.password_hash))) {
        pwFails.set(row.id, { count: (f?.count ?? 0) + 1, reset: f?.reset ?? t + PW_WINDOW_MS });
        if (pwFails.size > 10_000) pwFails.clear(); // 防止内存无限增长
        return c.json({ error: '访问密码错误', password_required: true }, 403);
      }
      pwFails.delete(row.id);
    }
    return c.json({ id: row.id, url: linkOf(row.id), snapshot: row.snapshot, version: row.version, expires_at: num(row.expires_at), created_at: num(row.created_at), updated_at: num(row.updated_at) });
  });

  // ---- 更新分享（链接不变） ----
  app.put('/v1/shares/:id', async (c) => {
    const body = await readJson(c);
    if (body instanceof Response) return body;
    const owner = await requireDevice(c, body.text);
    if (typeof owner !== 'string') return owner;
    if (!limiter.hit(`write:${owner}`, limits.writePerDevice, HOUR, now())) return tooMany(c);
    const row = await getRow(c.req.param('id'));
    if (!row || !ownsShare(row, owner, await accountOf(c))) return c.json({ error: '分享不存在' }, 404);
    if (row.revoked_at !== null) return c.json({ error: '已撤销的分享不能修改' }, 409);
    const t = now();
    const sets: string[] = [];
    const params: unknown[] = [];
    const set = (col: string, val: unknown, cast = '') => {
      params.push(val);
      sets.push(`${col} = $${params.length}${cast}`);
    };
    if (body.json.snapshot !== undefined) {
      const v = validateSnapshot(body.json.snapshot);
      if (!v.ok) return c.json({ error: v.error }, 400);
      set('snapshot', JSON.stringify(v.snapshot), '::jsonb');
      set('title', v.snapshot.title);
    } else if (body.json.title !== undefined) {
      // 只改标题（“我的分享”里的修改标题）
      const title = parseTitle(body.json.title);
      if (!title) return c.json({ error: '标题长度应为 1–200' }, 400);
      set('snapshot', JSON.stringify(renameSnapshot(row.snapshot, title)), '::jsonb');
      set('title', title);
    }
    if ('expires_in_days' in body.json) {
      const exp = parseExpiry(body.json.expires_in_days, t);
      if (!exp.ok) return c.json({ error: '有效期无效' }, 400);
      set('expires_at', exp.value);
    }
    if ('password' in body.json) {
      const pw = parsePassword(body.json.password);
      if (!pw.ok) return c.json({ error: '访问密码长度应为 4–100' }, 400);
      set('password_hash', pw.value ? await hashPassword(pw.value) : null);
    }
    if (!sets.length) return c.json({ error: '没有需要修改的内容' }, 400);
    set('updated_at', t);
    params.push(row.id);
    const r = await db.query<{ version: number }>(`UPDATE shares SET ${sets.join(', ')}, version = version + 1 WHERE id = $${params.length} RETURNING version`, params);
    return c.json({ id: row.id, url: linkOf(row.id), version: r.rows[0]?.version });
  });

  // ---- 撤销 ----
  app.delete('/v1/shares/:id', async (c) => {
    const owner = await requireDevice(c, '');
    if (typeof owner !== 'string') return owner;
    if (!limiter.hit(`write:${owner}`, limits.writePerDevice, HOUR, now())) return tooMany(c);
    const row = await getRow(c.req.param('id'));
    if (!row || !ownsShare(row, owner, await accountOf(c))) return c.json({ error: '分享不存在' }, 404);
    if (row.revoked_at === null) await db.query(`UPDATE shares SET revoked_at = $1, updated_at = $1 WHERE id = $2`, [now(), row.id]);
    return c.json({ id: row.id, status: 'revoked' });
  });

  // ---- 浏览计数（不记录访问者身份） ----
  app.post('/v1/shares/:id/view', async (c) => {
    const row = await getRow(c.req.param('id'));
    if (!row || shareStatus(row, now()) !== 'active') return c.json({ ok: false }, 404);
    if (!limiter.hit(`event:${ipOf(c)}`, limits.eventPerIp, 10 * MINUTE, now())) return c.json({ ok: true }); // 超出后静默不计
    await db.query(`UPDATE shares SET view_count = view_count + 1 WHERE id = $1`, [row.id]);
    return c.json({ ok: true });
  });

  // ---- 云端 v1：账号、工作区、邀请、共享内容 ----
  const platform = chatModels ?? { models: chatLlm ? [{ id: 'default', name: '平台默认', llm: chatLlm }] : [], defaultId: chatLlm ? 'default' : null };
  const ttsEngines: TtsEngine[] = !chatTts ? [] : Array.isArray(chatTts) ? chatTts : [{ id: 'default', name: chatTts.model, price: null, provider: chatTts }];
  const single = (m: MeetingAsr): MeetingEngine => ({ id: 'default', name: '语音识别', model: m.provider.name, note: '', ...m });
  const meetingEngines: MeetingEngine[] =
    chatMeeting === undefined
      ? chatAsr
        ? [single({ provider: chatAsr, price: { ...DEFAULT_MEETING_PRICE } })]
        : []
      : !chatMeeting
        ? []
        : Array.isArray(chatMeeting)
          ? chatMeeting
          : [single(chatMeeting)];
  // 价格与额度（管理后台可调，覆盖配置里的缺省值）
  const mediaEngines = chatMedia?.engines ?? [];
  const presets = modelPresets ?? defaultPresets(undefined, platform.models, platform.defaultId, meetingPolish?.model).presets;
  // PPT：多模态开启（配置了 pptPrice，或有任意生成引擎）时提供，不需要图片引擎；没写 pptPrice 时按缺省每页价格
  const pptPrice = !chatMedia ? undefined : chatMedia.pptPrice !== undefined ? chatMedia.pptPrice : mediaEngines.length ? { ...PPT_PAGE_PRICE } : undefined;
  const pricing = pricingService(db, now, { models: platform.models, defaultModelId: platform.defaultId, tts: ttsEngines, search: chatSearch ?? null, meeting: meetingEngines, media: mediaEngines, presets, meetingOn: meetingEngines.length > 0, pptPrice });
  const pricingReady = pricing.load().catch((e) => console.error('[pricing]', e));
  // 价格表：各项付费功能（对话 / 纪要 / 朗读 / 搜索 / 会议听写）的当前价格
  const beans = beanService(db, now, () => pricing.publicView().prices, pricing);
  void pricingReady.then(() => beans.assignMeshIds()).catch((e) => console.error('[mesh-id]', e));
  // 旧版次数包：启动时把剩余次数按单价折算成豆退回（之后每次按单价直接扣豆）
  void pricingReady
    .then(() =>
      beans.convertPacks([
        ...platform.models.map((m) => ({ item: `model:${m.id}`, price: m.price ?? null })),
        ...platform.models.map((m) => ({ item: `notes:${m.id}`, price: m.notesPrice ?? null })),
        ...ttsEngines.map((e) => ({ item: `tts:${e.id}`, price: e.price ?? null })),
        ...(chatSearch ? [{ item: 'search', price: chatSearch.price ?? null }] : []),
      ]),
    )
    .then((r) => r.packs && console.log(`[beans] 旧次数包折算退回：${r.packs} 个，共 ${r.beans} 豆`))
    .catch((e) => console.error('[beans]', e));
  const hub = modules?.chat !== false ? new ChatHub() : null;
  const stats = statsService(db, now, {
    pricing,
    live: hub ? () => hub.totals() : undefined,
    config: () => ({ models: platform.models.length, default_model: platform.defaultId, tts_engines: ttsEngines.length, search: !!chatSearch, asr: !!chatAsr, meeting: meetingEngines.length > 0 }),
  });
  void stats.prune().catch((e) => console.error('[stats]', e));
  registerActivityRoutes(app, { stats, now, hit: (key) => limiter.hit(key, 1, 50_000, now()), auth: (c) => authOf(db, now(), c, true) });
  const speakerTune = chatDiarization && meetingEngines.length ? speakerTuning(db, chatDiarization.threshold) : null;
  const cloudCtx: CloudCtx = { db, now, limiter, ipOf, tooMany, readJson, deviceOf, base, limits, adminToken, beans, pricing, stats, speakerTuning: speakerTune, roles: roleService(db, now), admins: new Set((admins ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean)) };
  registerCloudRoutes(app, cloudCtx);
  registerAdminRoutes(app, cloudCtx);
  // MeshOperat：纪要存入 MeshWiki 用同一个知识接口
  const bridge = localBridge(db, now);
  const seal = sealer(secret ?? randomBytes(32));
  const operatSvc = createOperatService(cloudCtx, { ...operat, knowledge: bridge, seal });
  registerOperatRoutes(app, cloudCtx, operatSvc);
  // 群所属套餐（组织群按组织、个人群按群主）的模型组合
  const models = modelResolver(db, seal, platform, makeLlm, async (g) => {
    const s = (g.org_id && (await orgPlanOf(db, g.org_id, now()))) || (await accountPlanOf(db, g.created_by, now()));
    return pricing.modelPreset(s.scope, s.tier);
  });
  registerAiModelRoutes(app, { ...cloudCtx, seal, makeLlm, models });
  if (hub)
    mountChat(app, {
      cloud: cloudCtx,
      hub,
      platform,
      models,
      bridge,
      operat: operatSvc,
      asr: chatAsr,
      ttsEngines,
      search: chatSearch ?? null,
      meetingEngines,
      meetingPolish,
      diarization: chatDiarization,
      speakerTune,
      media: chatMedia,
      mediaDir,
      ppt: pptPrice !== undefined,
      visionModel: chatVisionModel,
      chatAi,
    });

  // ---- 接收者转化事件（继续追问 / 保存到知识库） ----
  app.post('/v1/shares/:id/event', async (c) => {
    const body = await readJson(c);
    if (body instanceof Response) return body;
    const col = EVENT_COLUMN[body.json.kind as keyof typeof EVENT_COLUMN];
    if (!col) return c.json({ error: '未知事件' }, 400);
    const row = await getRow(c.req.param('id'));
    if (!row || shareStatus(row, now()) !== 'active') return c.json({ ok: false }, 404);
    if (!limiter.hit(`event:${ipOf(c)}`, limits.eventPerIp, 10 * MINUTE, now())) return c.json({ ok: true });
    await db.query(`UPDATE shares SET ${col} = ${col} + 1 WHERE id = $1`, [row.id]);
    return c.json({ ok: true });
  });

  // ---- 安装引导（来源追踪：ref 为带来这次点击的分享 ID） ----
  app.get('/install', async (c) => {
    const ref = c.req.query('ref') ?? '';
    const row = ref ? await getRow(ref) : undefined;
    if (row && limiter.hit(`event:${ipOf(c)}`, limits.eventPerIp, 10 * MINUTE, now())) {
      await db.query(`UPDATE shares SET install_click_count = install_click_count + 1 WHERE id = $1`, [row.id]);
    }
    if (installUrl) {
      const u = new URL(installUrl);
      if (row) u.searchParams.set('utm_source', `share-${row.id}`);
      return c.redirect(u.toString(), 302);
    }
    c.header('X-Robots-Tag', 'noindex, nofollow');
    c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    return c.html(renderInstallPage(row ? linkOf(row.id) : null, betaZip ? '/download/meshwiki-beta.zip' : null, reqLang(c)));
  });

  // ---- 测试版安装包下载 ----
  app.get('/download/meshwiki-beta.zip', async (c) => {
    if (!betaZip) return c.notFound();
    try {
      const buf = await readFile(betaZip);
      return c.body(buf, 200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="meshwiki-beta.zip"', 'cache-control': 'no-cache' });
    } catch {
      return c.notFound();
    }
  });

  // ---- 分享页 ----
  app.get('/s/:id', async (c) => {
    const row = await getRow(c.req.param('id'));
    const status = row ? shareStatus(row, now()) : 'missing';
    let data: SharePageData;
    if (!row) data = { status: 'missing' };
    else if (status !== 'active') data = { status: status as 'revoked' | 'expired' };
    else if (row.password_hash !== null) data = { status: 'locked', id: row.id, url: linkOf(row.id) };
    else data = { status: 'active', id: row.id, url: linkOf(row.id), snapshot: row.snapshot };
    c.header('X-Robots-Tag', 'noindex, nofollow');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Security-Policy', SHARE_PAGE_CSP);
    // 撤销、修改要立即生效：不缓存分享页
    c.header('Cache-Control', 'no-cache');
    return c.html(renderSharePage(data, web?.template, reqLang(c)), row ? (status === 'active' ? 200 : 410) : 404);
  });

  // ---- 云端网页：登录、团队工作区、邀请加入 ----
  const appPage = (c: Context, title: string, titleEn: string, frameable = false) => {
    c.header('X-Robots-Tag', 'noindex, nofollow');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Content-Type-Options', 'nosniff');
    // “我的账号”允许被本站页面（MeshChat）嵌入弹窗
    c.header('Content-Security-Policy', frameable ? SHARE_PAGE_CSP.replace("frame-ancestors 'none'", "frame-ancestors 'self'") : SHARE_PAGE_CSP);
    c.header('Cache-Control', 'no-cache');
    const lang = reqLang(c);
    return c.html(renderAppPage(web?.template, lang === 'en' ? titleEn : title, lang));
  };
  // 站点首页：Mesh 落地页（标语、MeshChat 与 MeshWiki 入口；登录后顶栏显示头像菜单）
  app.get('/', (c) => {
    c.header('X-Robots-Tag', 'noindex, nofollow');
    c.header('Content-Security-Policy', SHARE_PAGE_CSP);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Cache-Control', 'no-cache');
    return c.html(renderHomePage(web?.template, reqLang(c)));
  });
  app.get('/app', (c) => appPage(c, '我的知识空间', 'My knowledge space'));
  app.get('/account', (c) => appPage(c, '我的账号', 'My account', true));
  app.get('/admin', (c) => appPage(c, 'Mesh 管理后台', 'Mesh admin console'));
  app.get('/join/:code', (c) => appPage(c, '加入团队工作区', 'Join team workspace'));

  // ---- MeshChat 前端：/chat 下的所有页面由前端路由处理 ----
  if (CHAT_MODULE && modules?.chat !== false) {
    const chatPage = (c: Context) => {
      c.header('X-Robots-Tag', 'noindex, nofollow');
      c.header('Referrer-Policy', 'no-referrer');
      c.header('X-Content-Type-Options', 'nosniff');
      c.header('Content-Security-Policy', CHAT_PAGE_CSP);
      c.header('Permissions-Policy', 'microphone=(self)');
      c.header('Cache-Control', 'no-cache');
      return c.html(renderAppPage(chatWeb?.template, 'MeshChat'));
    };
    app.get('/chat/assets/:file', (c) => asset(c, chatWeb?.assetsDir));
    app.get('/chat', chatPage);
    app.get('/chat/*', chatPage);
  }

  // ---- 前端静态资源（文件名带内容哈希，可长期缓存） ----
  async function asset(c: Context, dir: string | undefined) {
    const file = c.req.param('file') ?? '';
    const type = ASSET_TYPES[extname(file)];
    if (!dir || !type || !/^[\w-][\w.-]*$/.test(file)) return c.notFound();
    try {
      const buf = await readFile(join(dir, file));
      return c.body(buf, 200, { 'content-type': type, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' });
    } catch {
      return c.notFound();
    }
  }
  app.get('/assets/:file', (c) => asset(c, web?.assetsDir));

  app.get('/theme-boot.js', (c) => c.body(THEME_BOOT_JS, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' }));
  app.get('/favicon.ico', (c) => c.body(null, 204));

  return app;
}
