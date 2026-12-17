import { createHmac, randomBytes } from 'node:crypto';
import {
  ACTION_KINDS,
  isEmail,
  OP_SEND_DELAY_MS,
  type ActionKind,
  type ActionParams,
  type ActionRequest,
  type ActionResult,
  type ActionSource,
  type ActionState,
  type ActionStatus,
  type ActionUpdate,
  type ActionWarning,
  type CalendarEventDraft,
  type KnowledgeBridge,
  CONNECTION_KINDS,
  type ActionProvider,
  type ConnectionProvider,
  type MailDiscovery,
  type OpActor,
  type OpConnection,
  type OpPerson,
  type TargetOption,
} from '@meshwiki/schema';
import { LONG_EVENT_MS, normalize, OpError, peopleOf, withPeople } from './actions';
import { CONNECTORS, connectorOf, type ConnectorEnv, type RunCtx } from './connectors';
import { migrateOperat, type OpDb } from './db';
import { smtpMailer, type Mailer, type SmtpConfig } from './mailer';
import { discoverMail, type DiscoverDeps } from './discover';
import { checkCalendar, checkFolder, findCalendars } from './dav';
import { checkRepo } from './git';
import { checkUrl, safeFetch, type NetDeps } from './net';

/** 宿主（apps/server 或调试台）注入的外部能力；Operat 本身不依赖 MeshChat */
export interface OperatDeps {
  db: OpDb;
  now?: () => number;
  /** 平台发信；不提供时这一级不可用 */
  mailer?: Mailer | null;
  /** MeshWiki 知识接口（纪要存入个人知识库 / 团队工作区） */
  knowledge?: KnowledgeBridge | null;
  /** 收件人邮箱：群成员按其“允许被加为收件人”的设置（不允许或不是同一来源的成员为 null）；self 为发起人自己的邮箱 */
  directory?: {
    emails(actor: OpActor, source: ActionSource, accountIds: string[]): Promise<Record<string, string | null>>;
    self(accountId: string): Promise<string | null>;
  };
  /** 本人可写的 MeshWiki 团队工作区 */
  workspaces?: (accountId: string) => Promise<{ id: string; name: string }[]>;
  /** 用量检查（每月次数等）：超出时返回提示文字 */
  quota?: (actor: OpActor, kind: ActionKind) => Promise<string | null>;
  /** 平台发信：每人每天最多次数（缺省 50） */
  mailPerDay?: number;
  /** 发信类确认后的“撤回发送”窗口（缺省 OP_SEND_DELAY_MS） */
  sendDelayMs?: number;
  /** 状态变化回调（MeshChat 更新卡片） */
  onUpdate?: (u: ActionUpdate) => void | Promise<void>;
  /** 用定时器执行到点的发信（缺省是；测试时关掉、手动 tick） */
  timers?: boolean;
  /** 加密保存用户连接的凭据（授权码等）；不提供时不能添加连接 */
  seal?: { seal(plain: string): string; open(sealed: string): string };
  /** 用户邮箱的发信器（缺省 SMTP；测试时替换） */
  makeMailer?: (cfg: SmtpConfig) => Mailer;
  /** 自动检测发信设置用的 DNS 与网络（测试时替换） */
  discover?: DiscoverDeps;
  /** 访问用户填写的外部地址（CalDAV / WebDAV / Webhook；测试时替换，调试台可放开内网） */
  net?: NetDeps;
}

interface ConnRow {
  id: string;
  owner: string;
  provider: ConnectionProvider;
  capabilities: string[] | string;
  label: string;
  /** smtp：host / port / secure / email / user；caldav：url / username / calendar_url / calendar_name；webdav：url / username / folder；webhook：url */
  config: Record<string, unknown> | string;
  /** 加密的 JSON：{ pass } 或 { key } */
  secret: string | null;
  status: 'ok' | 'error';
  created_at: number | string;
}

interface Row {
  id: string;
  kind: ActionKind;
  actor_id: string;
  actor: OpActor;
  source: ActionSource;
  params: ActionParams;
  target: string;
  status: ActionStatus;
  missing: string[];
  warnings: ActionWarning[];
  result: ActionResult | null;
  error: string | null;
  idempotency_key: string;
  run_at: number | string | null;
  created_at: number | string;
  updated_at: number | string;
}

const json = <T,>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));
const newId = () => randomBytes(12).toString('base64url');
const ownerOf = (accountId: string) => `account:${accountId}`;

export type Operat = ReturnType<typeof createOperat>;

export function createOperat(deps: OperatDeps) {
  const { db } = deps;
  const now = deps.now ?? Date.now;
  const net: NetDeps = deps.net ?? {};
  const env: ConnectorEnv = { mailer: deps.mailer ?? null, knowledge: deps.knowledge ?? null, net };
  const ready = migrateOperat(db);
  // 没人等待时（如启动后立即关闭）也不留下未处理的错误；等待 ready 的地方照常拿到错误
  ready.catch(() => {});
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const rowOf = (r: Row): Row => ({ ...r, actor: json(r.actor), source: json(r.source), params: json(r.params), missing: json(r.missing), warnings: json(r.warnings), result: r.result == null ? null : json(r.result) });
  async function load(id: string): Promise<Row | null> {
    await ready;
    const r = (await db.query<Row>(`SELECT * FROM op_actions WHERE id = $1`, [id])).rows[0];
    return r ? rowOf(r) : null;
  }

  async function audit(r: Row, event: string, summary: string) {
    await db.query(`INSERT INTO op_audit (id, action_id, actor_id, kind, event, target, summary, at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [newId(), r.id, r.actor_id, r.kind, event, r.target, summary.slice(0, 300), now()]);
  }

  // ---------------- 落点 ----------------

  /**
   * 落点 ID：内置连接器为 provider 名；工作区为 meshwiki_ws:<ID>；用户连接为 conn:<ID>；本群的纪要位置为 group:<群 ID>。
   * 顺序：写纪要时本群位置在最前、其次本人的 MeshWiki；日程与邮件时本人的连接在最前
   */
  async function targetsFor(actorId: string, kind: ActionKind, source?: ActionSource): Promise<TargetOption[]> {
    const own: TargetOption[] = [];
    const builtin: TargetOption[] = [];
    for (const c of CONNECTORS) {
      if (!c.kinds.includes(kind)) continue;
      const why = c.unavailable(env);
      if (c.provider === 'meshwiki_ws') {
        if (why || !deps.workspaces) continue;
        for (const w of await deps.workspaces(actorId)) builtin.push({ id: `meshwiki_ws:${w.id}`, provider: 'meshwiki_ws', level: c.level, label: w.name });
        continue;
      }
      // 平台发信、MeshWiki 没有开启时不列出（不是用户能解决的）
      if (why === 'no_mailer' || why === 'no_meshwiki') continue;
      if (c.provider === 'smtp' || c.provider === 'caldav' || c.provider === 'webdav' || c.provider === 'webhook' || c.provider === 'git') {
        for (const r of await connRows(actorId)) if (r.provider === c.provider && CONNECTION_KINDS[r.provider].includes(kind)) own.push({ id: `conn:${r.id}`, provider: r.provider, level: c.level, label: r.label, ...(r.status !== 'ok' ? { unavailable: 'conn_error' } : {}) });
        continue;
      }
      if (c.provider === 'group') continue;
      builtin.push({ id: c.provider, provider: c.provider, level: c.level, ...(why ? { unavailable: why } : {}) });
    }
    if (kind !== 'notes.write') return [...own, ...builtin];
    const group = source?.group_id ? await groupTarget(source.group_id) : null;
    const [first, ...rest] = builtin;
    return [...(group ? [{ id: `group:${source!.group_id}`, provider: 'group' as const, level: group.level, label: group.label }] : []), ...(first ? [first] : []), ...own, ...rest];
  }

  // ---------------- 用户连接（L2：自己的邮箱、日历、网盘、Webhook） ----------------

  const connJson = (r: ConnRow) => ({ ...r, capabilities: json<string[]>(r.capabilities), config: json<Record<string, unknown>>(r.config) });
  type Conn = ReturnType<typeof connJson>;
  async function connRows(actorId: string) {
    return (await db.query<ConnRow>(`SELECT * FROM op_connections WHERE owner = $1 ORDER BY created_at`, [ownerOf(actorId)])).rows.map(connJson);
  }
  const makeMailer = deps.makeMailer ?? smtpMailer;
  const secretOf = (r: Conn): Record<string, string> => {
    if (!deps.seal || !r.secret) throw new OpError('连接不可用，请在连接管理里重新添加');
    const plain = deps.seal.open(r.secret);
    // 早期的邮箱连接直接存授权码
    return plain.startsWith('{') ? (JSON.parse(plain) as Record<string, string>) : { pass: plain };
  };
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  /** 落点是用户连接时：查出连接、解密凭据（邮箱另建发信器） */
  async function connCtx(actorId: string, target: string): Promise<Pick<RunCtx, 'conn' | 'label'>> {
    if (!target.startsWith('conn:')) return {};
    const r = (await connRows(actorId)).find((x) => `conn:${x.id}` === target);
    if (!r) throw new OpError('连接不可用，请在连接管理里重新添加');
    const secret = secretOf(r);
    const c = r.config;
    const mailer = r.provider === 'smtp' ? makeMailer({ host: str(c.host), port: Number(c.port), secure: c.secure === true, user: str(c.user), pass: secret.pass ?? '', from: str(c.email), via: '' }) : undefined;
    return { conn: { config: c, secret, ...(mailer ? { mailer, email: str(c.email) } : {}) }, label: r.label };
  }
  const connView = (r: Conn): OpConnection => {
    const c = r.config;
    const pick = ['host', 'port', 'secure', 'email', 'url', 'username', 'calendar_url', 'calendar_name', 'folder', 'host_kind', 'repo', 'branch'] as const;
    return {
      id: r.id,
      provider: r.provider,
      label: r.label,
      target: `conn:${r.id}`,
      kinds: CONNECTION_KINDS[r.provider] ?? [],
      config: Object.fromEntries(pick.filter((k) => c[k] !== undefined).map((k) => [k, c[k]])) as OpConnection['config'],
      status: r.status,
      created_at: Number(r.created_at),
    };
  };
  async function saveConn(actorId: string, provider: ConnectionProvider, label: string, config: Record<string, unknown>, secret: Record<string, string>, sameAs: (r: Conn) => boolean): Promise<OpConnection> {
    if (!deps.seal) throw new OpError('服务器未配置加密密钥，不能保存连接', 503);
    const rows = await connRows(actorId);
    const old = rows.find((r) => r.provider === provider && sameAs(r));
    if (!old && rows.length >= 10) throw new OpError('连接已达上限（10 个），请先删除不用的');
    const t = now();
    const id = old?.id ?? newId();
    const sealed = deps.seal.seal(JSON.stringify(secret));
    if (old) await db.query(`UPDATE op_connections SET label = $2, config = $3::jsonb, secret = $4, status = 'ok', updated_at = $5 WHERE id = $1`, [id, label, JSON.stringify(config), sealed, t]);
    else
      await db.query(`INSERT INTO op_connections (id, owner, provider, capabilities, label, config, secret, status, created_at, updated_at) VALUES ($1, $2, $3, $4::jsonb, $5, $6::jsonb, $7, 'ok', $8, $8)`, [
        id,
        ownerOf(actorId),
        provider,
        JSON.stringify(CONNECTION_KINDS[provider]),
        label,
        JSON.stringify(config),
        sealed,
        t,
      ]);
    return connView((await connRows(actorId)).find((r) => r.id === id)!);
  }

  /** iCloud 的另一套服务器（国际 ↔ 中国大陆） */
  const icloudAlt = (url: string) => {
    const h = new URL(url).hostname;
    return h === 'caldav.icloud.com' ? 'https://caldav.icloud.com.cn/' : h === 'caldav.icloud.com.cn' ? 'https://caldav.icloud.com/' : null;
  };

  /** 文件夹路径：去掉 . 与 .. 和不能用的字符，缺省 MeshChat */
  const cleanFolder = (v: unknown) =>
    String(v ?? 'MeshChat')
      .replace(/\\/g, '/')
      .split('/')
      .map((x) => x.trim().replace(/[:*?"<>|]/g, ''))
      .filter((x) => x && x !== '.' && x !== '..')
      .join('/')
      .slice(0, 120) || 'MeshChat';

  /** 登录失败的常见原因换成好懂的话 */
  function smtpError(e: unknown): string {
    const err = e as { code?: string; responseCode?: number; message?: string };
    if (err.code === 'EAUTH' || err.responseCode === 535 || err.responseCode === 534) return '登录失败：邮箱地址或授权码不对（多数邮箱要用授权码，不是登录密码）';
    if (err.code === 'ENOTFOUND' || err.code === 'EDNS') return '找不到发信服务器，请检查服务器地址';
    if (err.code === 'ETIMEDOUT' || err.code === 'ECONNECTION' || err.code === 'ECONNREFUSED' || err.code === 'ESOCKET') return '连不上发信服务器，请检查服务器地址和端口';
    return `连接失败：${(err.message ?? String(e)).slice(0, 200)}`;
  }

  // ---------------- 本群的纪要位置（群主设置，用群主的连接写入） ----------------

  const groupOwner = (groupId: string) => `group:${groupId}`;
  /** 群主可选作本群纪要位置的落点：团队工作区、网盘、Webhook（不含个人 MeshWiki 与下载） */
  const groupable = (o: TargetOption) => !o.unavailable && (o.provider === 'meshwiki_ws' || o.provider === 'webdav' || o.provider === 'webhook' || o.provider === 'git');
  async function groupTarget(groupId: string): Promise<{ target: string; account: string; label: string; provider: TargetOption['provider']; level: TargetOption['level'] } | null> {
    const row = (await db.query<{ target: string; account_id: string | null }>(`SELECT target, account_id FROM op_defaults WHERE owner = $1 AND kind = 'notes.write'`, [groupOwner(groupId)])).rows[0];
    if (!row?.account_id) return null;
    const opt = (await targetsFor(row.account_id, 'notes.write')).find((o) => o.id === row.target && groupable(o));
    return opt ? { target: row.target, account: row.account_id, label: opt.label ?? '', provider: opt.provider, level: opt.level } : null;
  }

  async function chooseTarget(actorId: string, kind: ActionKind, wanted: string | undefined, options: TargetOption[]): Promise<string> {
    const ok = (id: string | undefined) => !!id && options.some((o) => o.id === id && !o.unavailable);
    if (ok(wanted)) return wanted!;
    // 群主设了本群的纪要位置：缺省用它
    const group = options.find((o) => o.provider === 'group');
    if (group) return group.id;
    const def = (await db.query<{ target: string }>(`SELECT target FROM op_defaults WHERE owner = $1 AND kind = $2`, [ownerOf(actorId), kind])).rows[0]?.target;
    if (ok(def)) return def!;
    const first = options.find((o) => !o.unavailable);
    if (!first) throw new OpError('没有可用的执行方式', 503);
    return first.id;
  }

  /** 落点 → 连接器（conn:<ID> 目前都是用户邮箱 SMTP；以后按连接的 provider 区分） */
  const connProvider = new Map<string, ActionProvider>();
  const providerOfTarget = (target: string) =>
    connectorOf((target.startsWith('meshwiki_ws:') ? 'meshwiki_ws' : target.startsWith('group:') ? 'group' : target.startsWith('conn:') ? (connProvider.get(target) ?? 'smtp') : target) as never);
  /** 记下用户连接的服务商（providerOfTarget 是同步的） */
  async function learnConn(actorId: string, target: string) {
    if (!target.startsWith('conn:') || connProvider.has(target)) return;
    const r = (await connRows(actorId)).find((x) => `conn:${x.id}` === target);
    if (r) connProvider.set(target, r.provider);
  }

  // ---------------- 收件人 ----------------

  /** 群成员的邮箱一律由服务器查（忽略前端传来的），没开放的标为 closed */
  async function resolvePeople(kind: ActionKind, params: ActionParams, actor: OpActor, source: ActionSource): Promise<ActionParams> {
    const list = peopleOf(kind, params);
    const ids = list.filter((p) => p.account_id).map((p) => p.account_id!);
    if (!ids.length) return params;
    const emails = deps.directory ? await deps.directory.emails(actor, source, ids) : {};
    const next: OpPerson[] = list.map((p) => {
      if (!p.account_id) return p;
      const email = emails[p.account_id] ?? null;
      const { email: _drop, closed: _c, ...rest } = p;
      return email ? { ...rest, email } : { ...rest, closed: true };
    });
    return withPeople(kind, params, next);
  }

  function warningsOf(r: Pick<Row, 'kind' | 'params' | 'target' | 'warnings'>): ActionWarning[] {
    const out: ActionWarning[] = r.warnings.filter((w) => w.code === 'too_many');
    const list = peopleOf(r.kind, r.params);
    const ext = list.filter((p) => !p.account_id && p.email).map((p) => p.name || p.email!);
    if (ext.length) out.push({ code: 'external', names: ext });
    const closed = list.filter((p) => p.closed).map((p) => p.name);
    if (closed.length) out.push({ code: 'closed', names: closed });
    const provider = providerOfTarget(r.target).provider;
    const members = list.filter((p) => p.account_id && !p.closed).map((p) => p.name);
    if (provider === 'mailto' && members.length) out.push({ code: 'members_hidden', names: members });
    if ((provider === 'ics' || provider === 'caldav') && list.length) out.push({ code: 'invite_manually', names: list.map((p) => p.name) });
    if (r.kind === 'calendar.create_event') {
      const ev = r.params as CalendarEventDraft;
      if (ev.start && ev.start < now()) out.push({ code: 'past' });
      if (ev.end - ev.start > LONG_EVENT_MS) out.push({ code: 'long_event' });
    }
    return out;
  }

  /** 给前端的视图：去掉群成员的邮箱 */
  async function stateOf(r: Row): Promise<ActionState> {
    await learnConn(r.actor_id, r.target);
    const list = peopleOf(r.kind, r.params).map((p) => (p.account_id ? { name: p.name, account_id: p.account_id, ...(p.closed ? { closed: true } : {}) } : p));
    const c = providerOfTarget(r.target);
    return {
      id: r.id,
      kind: r.kind,
      status: r.status,
      params: withPeople(r.kind, r.params, list),
      target: r.target,
      targets: r.status === 'draft' ? await targetsFor(r.actor_id, r.kind, r.source) : [{ id: r.target, provider: c.provider, level: c.level, ...(r.result?.label ? { label: r.result.label } : {}) }],
      missing: r.missing,
      warnings: warningsOf(r),
      result: r.result,
      error: r.error,
      run_at: r.run_at == null ? null : Number(r.run_at),
      undoable: r.status === 'done' && !!c.undo && !(r.kind === 'mail.send'),
      source: r.source,
      created_at: Number(r.created_at),
      updated_at: Number(r.updated_at),
    };
  }

  async function emit(r: Row) {
    if (!deps.onUpdate) return;
    try {
      await deps.onUpdate({ id: r.id, kind: r.kind, status: r.status, source: r.source, actor_id: r.actor_id, state: await stateOf(r) });
    } catch (e) {
      console.error('[operat] onUpdate', e);
    }
  }

  async function save(r: Row, patch: Partial<Pick<Row, 'params' | 'target' | 'status' | 'missing' | 'warnings' | 'result' | 'error' | 'run_at'>>) {
    Object.assign(r, patch, { updated_at: now() });
    await db.query(`UPDATE op_actions SET params = $2::jsonb, target = $3, status = $4, missing = $5::jsonb, warnings = $6::jsonb, result = $7::jsonb, error = $8, run_at = $9, updated_at = $10 WHERE id = $1`, [
      r.id,
      JSON.stringify(r.params),
      r.target,
      r.status,
      JSON.stringify(r.missing),
      JSON.stringify(r.warnings),
      r.result == null ? null : JSON.stringify(r.result),
      r.error,
      r.run_at,
      r.updated_at,
    ]);
  }

  // ---------------- 执行 ----------------

  /** 确认执行前必须满足的条件（按落点） */
  function blocker(r: Row): string | null {
    const must = r.missing.filter((m) => m !== 'recipients' && !m.startsWith('email:'));
    if (must.length) return '还有必填内容没有填写';
    const provider = providerOfTarget(r.target).provider;
    if (provider === 'platform_mail' || provider === 'smtp') {
      const list = peopleOf(r.kind, r.params).filter((p) => p.email && !p.closed);
      if (!list.length && !(r.kind === 'calendar.create_event' && (r.params as CalendarEventDraft).copy_me !== false)) return '没有可以发送的收件人';
    }
    return null;
  }

  async function run(id: string) {
    timers.delete(id);
    const r = await load(id);
    if (!r || r.status !== 'queued') return;
    await save(r, { status: 'running' });
    await emit(r);
    await learnConn(r.actor_id, r.target);
    let c = providerOfTarget(r.target);
    try {
      // 本群的纪要位置：换成群主设的落点，用群主的身份与连接写入
      let target = r.target;
      let account = r.actor_id;
      let groupLabel: string | undefined;
      if (target.startsWith('group:')) {
        const g = await groupTarget(target.slice(6));
        if (!g) throw new OpError('本群的纪要位置已不可用，请换一种方式');
        target = g.target;
        account = g.account;
        groupLabel = g.label;
        await learnConn(account, target);
        c = providerOfTarget(target);
      }
      const label = target.startsWith('meshwiki_ws:') ? (await targetsFor(account, r.kind)).find((t) => t.id === target)?.label : undefined;
      const actor = account === r.actor_id ? r.actor : { ...r.actor, account_id: account };
      const out = await c.run(env, { id: r.id, kind: r.kind, params: r.params as never, actor, selfEmail: (await deps.directory?.self(r.actor_id)) ?? null, arg: target.includes(':') ? target.slice(target.indexOf(':') + 1) : null, label, now: now(), ...(await connCtx(account, target)) });
      const result = groupLabel !== undefined ? { ...out, label: groupLabel } : out;
      await save(r, { status: 'done', result, error: null });
      await audit(r, 'done', `${c.provider}${result.sent ? ` sent=${result.sent}` : ''}${result.failed ? ` failed=${result.failed}` : ''}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await save(r, { status: 'failed', error: msg.slice(0, 300) });
      await audit(r, 'fail', msg);
    }
    await emit(r);
  }

  function schedule(id: string, at: number) {
    if (deps.timers === false) return;
    clearTimeout(timers.get(id));
    const t = setTimeout(() => void run(id).catch((e) => console.error('[operat]', e)), Math.max(0, at - now()));
    t.unref?.();
    timers.set(id, t);
  }

  /** 启动时：接着执行排队中的发信；执行到一半被中断的记为失败（可能已部分发出，不自动重发） */
  const resumed = ready.then(async () => {
    const stuck = (await db.query<Row>(`SELECT * FROM op_actions WHERE status = 'running'`)).rows.map(rowOf);
    for (const r of stuck) {
      await save(r, { status: 'failed', error: '服务器重启，执行中断' });
      await emit(r);
    }
    if (deps.timers === false) return;
    for (const r of (await db.query<{ id: string; run_at: string | number }>(`SELECT id, run_at FROM op_actions WHERE status = 'queued'`)).rows) schedule(r.id, Number(r.run_at));
  });
  resumed.catch(() => {});

  async function mustOwn(id: string, actorId: string): Promise<Row> {
    const r = await load(id);
    if (!r) throw new OpError('动作不存在', 404);
    if (r.actor_id !== actorId) throw new OpError('只有发起人可以操作', 403);
    return r;
  }

  /** 修改待确认的动作（卡片上改字段、换落点），不执行 */
  async function edit(id: string, actorId: string, edits: { params?: Partial<ActionParams>; target?: string }): Promise<ActionState> {
    const r = await mustOwn(id, actorId);
    if (r.status !== 'draft') throw new OpError('动作已处理', 409);
    if (edits.params) {
      const n = normalize(r.kind, { ...r.params, ...edits.params }, r.actor);
      r.params = await resolvePeople(r.kind, n.params, r.actor, r.source);
      r.missing = n.missing;
      r.warnings = n.truncated ? [{ code: 'too_many' }] : [];
    }
    if (edits.target !== undefined) {
      const options = await targetsFor(actorId, r.kind, r.source);
      if (!options.some((o) => o.id === edits.target && !o.unavailable)) throw new OpError('这个执行方式不可用');
      r.target = edits.target;
    }
    await save(r, {});
    await audit(r, 'edit', r.target);
    await emit(r);
    return stateOf(r);
  }


  return {
    ready: () => resumed,

    /** 规范化参数、查收件人邮箱、列出落点并选好缺省的，存为待确认的动作 */
    async plan(req: ActionRequest): Promise<ActionState> {
      await ready;
      if (!ACTION_KINDS.includes(req.kind)) throw new OpError('不支持的动作');
      const key = String(req.idempotency_key ?? '').slice(0, 200);
      if (!key) throw new OpError('缺少幂等键');
      const old = (await db.query<Row>(`SELECT * FROM op_actions WHERE actor_id = $1 AND idempotency_key = $2`, [req.actor.account_id, key])).rows[0];
      if (old) return stateOf(rowOf(old));
      const n = normalize(req.kind, req.params, req.actor);
      const params = await resolvePeople(req.kind, n.params, req.actor, req.source);
      const options = await targetsFor(req.actor.account_id, req.kind, req.source);
      const target = await chooseTarget(req.actor.account_id, req.kind, req.target, options);
      const t = now();
      const r: Row = {
        id: newId(),
        kind: req.kind,
        actor_id: req.actor.account_id,
        actor: req.actor,
        source: req.source,
        params,
        target,
        status: 'draft',
        missing: n.missing,
        warnings: n.truncated ? [{ code: 'too_many' }] : [],
        result: null,
        error: null,
        idempotency_key: key,
        run_at: null,
        created_at: t,
        updated_at: t,
      };
      await db.query(
        `INSERT INTO op_actions (id, kind, actor_id, actor, source, params, target, status, missing, warnings, idempotency_key, created_at, updated_at)
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7, 'draft', $8::jsonb, $9::jsonb, $10, $11, $11)`,
        [r.id, r.kind, r.actor_id, JSON.stringify(r.actor), JSON.stringify(r.source), JSON.stringify(params), target, JSON.stringify(r.missing), JSON.stringify(r.warnings), key, t],
      );
      await audit(r, 'plan', target);
      return stateOf(r);
    },

    edit,

    /**
     * 确认执行（只有发起人本人）：可同时带上最后的修改。
     * 发信类先排队 OP_SEND_DELAY_MS（期间可撤回），其余立即执行；重复确认返回当前状态
     */
    async execute(id: string, actorId: string, edits?: { params?: Partial<ActionParams>; target?: string }): Promise<ActionState> {
      let r = await mustOwn(id, actorId);
      if (r.status !== 'draft') return stateOf(r);
      if (edits && (edits.params || edits.target !== undefined)) {
        await edit(id, actorId, edits);
        r = (await load(id))!;
      }
      await learnConn(actorId, r.target);
      const why = blocker(r);
      if (why) throw new OpError(why);
      const over = deps.quota ? await deps.quota(r.actor, r.kind) : null;
      if (over) throw new OpError(over, 429);
      const c = providerOfTarget(r.target);
      if (c.provider === 'platform_mail') {
        const day = Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM op_actions WHERE actor_id = $1 AND target = 'platform_mail' AND status IN ('queued', 'running', 'done', 'undone') AND updated_at >= $2`, [actorId, now() - 86_400_000])).rows[0]?.n ?? 0);
        if (day >= (deps.mailPerDay ?? 50)) throw new OpError('今天通过平台发信的次数已达上限，明天再试或改用其他方式', 429);
      }
      // 记住本人这次的方式（本群位置是群的设置，不记）
      if (!r.target.startsWith('group:')) await db.query(`INSERT INTO op_defaults (owner, kind, target) VALUES ($1, $2, $3) ON CONFLICT (owner, kind) DO UPDATE SET target = $3`, [ownerOf(actorId), r.kind, r.target]);
      const at = c.delayed ? now() + (deps.sendDelayMs ?? OP_SEND_DELAY_MS) : now();
      await save(r, { status: 'queued', run_at: at });
      await audit(r, 'execute', r.target);
      if (c.delayed) {
        await emit(r);
        schedule(r.id, at);
        return stateOf(r);
      }
      await run(r.id);
      return stateOf((await load(id))!);
    },

    async get(id: string, actorId: string): Promise<ActionState> {
      return stateOf(await mustOwn(id, actorId));
    },

    /** 取消：确认前，或发信的等待窗口内（撤回发送） */
    async cancel(id: string, actorId: string): Promise<ActionState> {
      const r = await mustOwn(id, actorId);
      if (r.status !== 'draft' && r.status !== 'queued') throw new OpError('已经执行，不能取消', 409);
      clearTimeout(timers.get(id));
      timers.delete(id);
      await save(r, { status: 'cancelled', run_at: null });
      await audit(r, 'cancel', '');
      await emit(r);
      return stateOf(r);
    },

    /** 撤销已完成的动作（删除写入的纪要、发出日程取消通知）；邮件不能撤销 */
    async undo(id: string, actorId: string): Promise<ActionState> {
      const r = await mustOwn(id, actorId);
      await learnConn(actorId, r.target);
      const c = providerOfTarget(r.target);
      if (r.status !== 'done' || !c.undo || r.kind === 'mail.send') throw new OpError('这个动作不能撤销', 409);
      await c.undo(env, { id: r.id, kind: r.kind, params: r.params as never, actor: r.actor, selfEmail: (await deps.directory?.self(r.actor_id)) ?? null, arg: r.target.includes(':') ? r.target.slice(r.target.indexOf(':') + 1) : null, now: now(), result: r.result ?? undefined, ...(await connCtx(r.actor_id, r.target)) });
      await save(r, { status: 'undone' });
      await audit(r, 'undo', '');
      await emit(r);
      return stateOf(r);
    },

    /** 执行到点的发信（定时器关掉时手动调用） */
    async tick(): Promise<number> {
      await ready;
      const due = (await db.query<{ id: string }>(`SELECT id FROM op_actions WHERE status = 'queued' AND run_at <= $1`, [now()])).rows;
      for (const d of due) await run(d.id);
      return due.length;
    },

    /** 本人最近的动作（执行记录） */
    async list(actorId: string, limit = 50): Promise<ActionState[]> {
      await ready;
      const rows = (await db.query<Row>(`SELECT * FROM op_actions WHERE actor_id = $1 ORDER BY created_at DESC LIMIT $2`, [actorId, Math.min(200, limit)])).rows;
      return Promise.all(rows.map((r) => stateOf(rowOf(r))));
    },

    /** 本人在某时刻之后确认执行的次数（用量统计；取消、失败、待确认不计） */
    async countSince(actorId: string, since: number): Promise<number> {
      await ready;
      return Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM op_actions WHERE actor_id = $1 AND status IN ('queued', 'running', 'done', 'undone') AND created_at >= $2`, [actorId, since])).rows[0]?.n ?? 0);
    },

    /** 可用的落点（连接管理页、卡片的“换一种方式”） */
    targets: (actorId: string, kind: ActionKind) => ready.then(() => targetsFor(actorId, kind)),

    async setDefault(actorId: string, kind: ActionKind, target: string) {
      await ready;
      if (!(await targetsFor(actorId, kind)).some((o) => o.id === target && !o.unavailable)) throw new OpError('这个执行方式不可用');
      await db.query(`INSERT INTO op_defaults (owner, kind, target) VALUES ($1, $2, $3) ON CONFLICT (owner, kind) DO UPDATE SET target = $3`, [ownerOf(actorId), kind, target]);
    },

    /** 连接管理：本人的连接；添加前都先实际测试（登录 / 访问 / 推送一次），成功才加密保存 */
    connections: {
      list: async (actorId: string): Promise<OpConnection[]> => {
        await ready;
        return (await connRows(actorId)).map(connView);
      },
      /** 按邮箱地址自动检测发信设置 */
      discover: (email: string): Promise<MailDiscovery | null> => discoverMail(email, deps.discover),
      async addSmtp(actorId: string, o: { email: string; host: string; port: number; secure: boolean; user?: string; pass: string }): Promise<OpConnection> {
        await ready;
        if (!deps.seal) throw new OpError('服务器未配置加密密钥，不能保存连接', 503);
        const email = String(o.email ?? '').trim().toLowerCase();
        const host = String(o.host ?? '').trim().toLowerCase();
        const port = Number(o.port);
        const pass = String(o.pass ?? '');
        const user = String(o.user ?? '').trim() || email;
        if (!isEmail(email)) throw new OpError('请填写有效的邮箱地址');
        if (!/^[a-z0-9.-]{3,253}$/.test(host) || !host.includes('.')) throw new OpError('请填写有效的发信服务器地址');
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new OpError('端口无效');
        if (!pass || pass.length > 500) throw new OpError('请填写授权码或密码');
        try {
          await makeMailer({ host, port, secure: o.secure === true, user, pass, from: email, via: '' }).verify?.();
        } catch (e) {
          throw new OpError(smtpError(e));
        }
        return saveConn(actorId, 'smtp', email, { host, port, secure: o.secure === true, email, user }, { pass }, (r) => r.config.email === email);
      },
      /** CalDAV：登录服务器，列出本人的日历（添加前让用户选） */
      async caldavCalendars(o: { url: string; username: string; pass: string }) {
        const url = (await checkUrl(String(o.url ?? ''), net)).toString();
        const auth = { user: String(o.username ?? '').trim(), pass: String(o.pass ?? '').trim() };
        try {
          return await findCalendars(url, auth, net);
        } catch (e) {
          // iCloud 分国际与中国大陆（云上贵州）两套服务器，账号只能登录所属的那一套：登录失败时自动换另一套再试
          const alt = icloudAlt(url);
          if (!alt || !(e instanceof OpError) || !e.message.startsWith('登录失败')) throw e;
          return findCalendars(alt, auth, net);
        }
      },
      async addCaldav(actorId: string, o: { url: string; username: string; pass: string; calendar_url: string; calendar_name?: string }): Promise<OpConnection> {
        await ready;
        const username = String(o.username ?? '').trim();
        const pass = String(o.pass ?? '').trim();
        if (!username || !pass) throw new OpError('请填写用户名和密码');
        const server = (await checkUrl(String(o.url ?? ''), net)).toString();
        const cal = (await checkUrl(String(o.calendar_url ?? ''), net)).toString();
        await checkCalendar(cal, { user: username, pass }, net);
        const name = String(o.calendar_name ?? '').trim().slice(0, 60);
        const host = new URL(server).host;
        return saveConn(actorId, 'caldav', `${name || host} · ${username}`.slice(0, 120), { url: server, username, calendar_url: cal, calendar_name: name }, { pass }, (r) => r.config.calendar_url === cal && r.config.username === username);
      },
      /** WebDAV 网盘：检查文件夹能访问后保存（纪要写到 folder 下按年份分的文件夹） */
      async addWebdav(actorId: string, o: { url: string; username: string; pass: string; folder?: string }): Promise<OpConnection> {
        await ready;
        const username = String(o.username ?? '').trim();
        const pass = String(o.pass ?? '');
        if (!username || !pass) throw new OpError('请填写用户名和密码');
        const url = (await checkUrl(String(o.url ?? ''), net)).toString();
        const folder = cleanFolder(o.folder);
        await checkFolder(url, { user: username, pass }, net);
        const host = new URL(url).host;
        return saveConn(actorId, 'webdav', `${host}/${folder} · ${username}`.slice(0, 120), { url, username, folder }, { pass }, (r) => r.config.url === url && r.config.username === username && r.config.folder === folder);
      },
      /** Webhook：生成签名密钥，先推送一次 ping（地址要返回 2xx）再保存；密钥只在这里返回一次 */
      async addWebhook(actorId: string, o: { url: string }): Promise<{ connection: OpConnection; secret: string }> {
        await ready;
        const url = (await checkUrl(String(o.url ?? ''), net)).toString();
        const key = randomBytes(24).toString('base64url');
        const body = JSON.stringify({ event: 'ping', at: now() });
        const r = await safeFetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'MeshOperat-Webhook/1', 'x-meshop-event': 'ping', 'x-meshop-signature': `sha256=${createHmac('sha256', key).update(body).digest('hex')}` }, body }, net);
        if (r.status < 200 || r.status >= 300) throw new OpError(`Webhook 返回错误（${r.status}）`);
        const connection = await saveConn(actorId, 'webhook', new URL(url).host + new URL(url).pathname.slice(0, 40), { url }, { key }, (x) => x.config.url === url);
        return { connection, secret: key };
      },
      /** Git 仓库（GitHub / Gitee）：检查令牌能写这个仓库后保存 */
      async addGit(actorId: string, o: { host_kind: string; repo: string; branch?: string; token: string; folder?: string }): Promise<OpConnection> {
        await ready;
        const host = o.host_kind === 'gitee' ? 'gitee' : 'github';
        const repo = String(o.repo ?? '').trim().replace(/^https?:\/\/(github\.com|gitee\.com)\//, '').replace(/\.git$/, '').replace(/\/+$/, '');
        const token = String(o.token ?? '').trim();
        if (!token || token.length > 500) throw new OpError('请填写访问令牌');
        const branch = await checkRepo({ host, repo, branch: String(o.branch ?? '').trim() || undefined }, token, net);
        const folder = cleanFolder(o.folder);
        return saveConn(actorId, 'git', `${host === 'gitee' ? 'Gitee' : 'GitHub'} ${repo}/${folder}`.slice(0, 120), { host_kind: host, repo, branch, folder }, { token }, (r) => r.config.repo === repo && r.config.host_kind === host && r.config.folder === folder);
      },
      async remove(actorId: string, id: string) {
        await ready;
        await db.query(`DELETE FROM op_connections WHERE id = $1 AND owner = $2`, [id, ownerOf(actorId)]);
        await db.query(`DELETE FROM op_defaults WHERE owner = $1 AND target = $2`, [ownerOf(actorId), `conn:${id}`]);
        connProvider.delete(`conn:${id}`);
      },
    },

    /** 本群的纪要位置（群主在群设置里选；调用方负责确认是群主） */
    groupNotes: {
      get: async (groupId: string) => {
        await ready;
        const g = await groupTarget(groupId);
        return g ? { target: g.target, provider: g.provider, label: g.label } : null;
      },
      /** 群主可选的位置：他的团队工作区、网盘、Webhook */
      options: async (ownerId: string) => {
        await ready;
        return (await targetsFor(ownerId, 'notes.write')).filter(groupable);
      },
      async set(groupId: string, ownerId: string, target: string | null) {
        await ready;
        if (target === null) {
          await db.query(`DELETE FROM op_defaults WHERE owner = $1 AND kind = 'notes.write'`, [groupOwner(groupId)]);
          return null;
        }
        if (!(await targetsFor(ownerId, 'notes.write')).some((o) => o.id === target && groupable(o))) throw new OpError('这个位置不可用');
        await db.query(`INSERT INTO op_defaults (owner, kind, target, account_id) VALUES ($1, 'notes.write', $2, $3) ON CONFLICT (owner, kind) DO UPDATE SET target = $2, account_id = $3`, [groupOwner(groupId), target, ownerId]);
        const g = await groupTarget(groupId);
        return g ? { target: g.target, provider: g.provider, label: g.label } : null;
      },
    },

    /** 停掉定时器（测试、关闭服务时） */
    close() {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    },
  };
}
