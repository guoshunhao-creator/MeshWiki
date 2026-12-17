import { cpus, loadavg, platform as osPlatform, release } from 'node:os';
import { createHash } from 'node:crypto';
import type { Context, Hono } from 'hono';
import {
  ACT_AI,
  ACT_CHAT,
  ACT_ENGAGED,
  ACT_VISIT,
  ACT_WIKI,
  effectiveTier,
  PLANS,
  platformBit,
  STATS_TZ_OFFSET_MS,
  type AdminRuntime,
  type AdminStats,
  type PlanScope,
  type PlanTier,
  type StatPair,
  type StatsEventName,
  type StatsPlatform,
  type StatsScope,
} from '@meshwiki/schema';
import type { Db } from './db';
import { shareId } from './crypto';
import type { PricingService } from './pricing';

/**
 * 增长与运行统计（口径见 docs/mesh-增长推广指标体系与埋点开发规范.md）：
 * - track()：写埋点事件（只记录业务表里没有的信息；失败只打日志，不影响业务）；
 * - touch()：标记某账号当天的活跃行为（内存去重，只在出现新的行为位时写库）；
 * - dashboard() / runtime()：管理后台“数据与运行”的数据。
 * 统计按北京时间切日；能从业务表推导的（注册、邀请、入群、消息、纪要、知识共享、MESH豆流水、套餐变更）直接查业务表。
 */
const DAY = 86_400_000;
const EVENT_KEEP_DAYS = 400;
const num = (v: unknown) => Number(v ?? 0) || 0;
const ratio = (a: number, b: number) => (b > 0 ? a / b : null);
export const dayOf = (t: number) => Math.floor((t + STATS_TZ_OFFSET_MS) / DAY);
const dayStartMs = (d: number) => d * DAY - STATS_TZ_OFFSET_MS;
const isoDay = (d: number) => new Date(d * DAY).toISOString().slice(0, 10);
/** SQL：毫秒时间戳 → 北京时间天序号 */
const DAY_SQL = (col: string) => `((${col} + ${STATS_TZ_OFFSET_MS}) / ${DAY})`;

/** 当前属于任一组织的账号（组织管理员、组织群成员、组织工作区成员） */
const ENT_ACCOUNTS = `(SELECT account_id FROM org_admins
  UNION SELECT m.account_id FROM chat_members m JOIN chat_groups g ON g.id = m.group_id WHERE g.org_id IS NOT NULL AND m.account_id IS NOT NULL AND m.left_at IS NULL
  UNION SELECT ms.account_id FROM memberships ms JOIN workspaces w ON w.id = ms.workspace_id WHERE w.org_id IS NOT NULL)`;

export interface StatsSources {
  pricing: Pick<PricingService, 'planBeans' | 'publicView' | 'shop'>;
  /** 群聊实时连接（MeshChat 关闭时为空） */
  live?: () => { connections: number; groups: number; streaming: number };
  config: () => AdminRuntime['config'];
}

export interface TrackInput {
  account?: string | null;
  visitor?: string | null;
  org?: string | null;
  group?: string | null;
  platform?: StatsPlatform | 'server';
  props?: Record<string, unknown>;
}

/** 请求来自哪个端：扩展令牌 / MeshChat（路径或来源页）按 UA 分手机与桌面 / 其余为网页 */
export function platformOf(c: Context, deviceToken: boolean, client?: unknown): StatsPlatform {
  if (deviceToken) return 'extension';
  const chat = client === 'chat' || (client === undefined && (c.req.path.startsWith('/v1/chat') || /\/chat(\/|$|\?)/.test(c.req.header('referer') ?? '')));
  if (!chat) return 'web';
  return /Mobi|Android|iPhone|iPad/i.test(c.req.header('user-agent') ?? '') ? 'chat_mobile' : 'chat_desktop';
}

/** 请求对应的活跃行为位 */
export function activityKinds(method: string, path: string): number {
  let k = ACT_VISIT;
  if (method === 'POST' && /^\/v1\/chat\/groups\/[^/]+\/messages$/.test(path)) k |= ACT_CHAT;
  if (/^\/v1\/(w\/|workspaces|contributions|account\/shares)/.test(path) || (path.startsWith('/v1/shares') && method !== 'GET')) k |= ACT_WIKI;
  return k;
}

export const visitorHash = (vid: string) => createHash('sha256').update(`mw-vid:${vid}`).digest('hex').slice(0, 32);

export function statsService(db: Db, now: () => number, src: StatsSources) {
  const startedAt = now();
  // ---------------- 写入 ----------------
  async function track(name: StatsEventName, o: TrackInput = {}) {
    try {
      let org = o.org;
      if (org === undefined && o.group) org = (await db.query<{ org_id: string | null }>(`SELECT org_id FROM chat_groups WHERE id = $1`, [o.group])).rows[0]?.org_id ?? null;
      await db.query(`INSERT INTO events (id, name, account_id, visitor, org_id, group_id, platform, props, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`, [
        shareId(16),
        name,
        o.account ?? null,
        o.visitor ?? null,
        org ?? null,
        o.group ?? null,
        o.platform ?? 'server',
        JSON.stringify(o.props ?? {}),
        now(),
      ]);
    } catch (e) {
      console.warn('[stats] 写入事件失败：', e instanceof Error ? e.message : e);
    }
  }

  /** 当天已写入的行为位（内存去重；换天时清空） */
  let cacheDay = -1;
  const seen = new Map<string, { kinds: number; platforms: number }>();
  async function touch(accountId: string, kinds: number, platform: StatsPlatform | null, seconds = 0) {
    const day = dayOf(now());
    if (day !== cacheDay) {
      seen.clear();
      cacheDay = day;
    }
    const pbit = platform ? platformBit(platform) : 0;
    const had = seen.get(accountId);
    if (had && (had.kinds | kinds) === had.kinds && (had.platforms | pbit) === had.platforms && !seconds) return;
    seen.set(accountId, { kinds: (had?.kinds ?? 0) | kinds, platforms: (had?.platforms ?? 0) | pbit });
    try {
      await db.query(
        `INSERT INTO activity_days (day, account_id, kinds, platforms, seconds) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (day, account_id) DO UPDATE SET kinds = activity_days.kinds | $3, platforms = activity_days.platforms | $4, seconds = LEAST(activity_days.seconds + $5, 86400)`,
        [day, accountId, kinds, pbit, seconds],
      );
    } catch (e) {
      seen.delete(accountId);
      console.warn('[stats] 写入活跃失败：', e instanceof Error ? e.message : e);
    }
  }

  /** 该账号是否还没有过成功的 @AI */
  const firstAi = async (accountId: string) => !(await db.query(`SELECT 1 FROM events WHERE account_id = $1 AND name = 'group_ai_mention' AND props->>'ok' = 'true' LIMIT 1`, [accountId])).rows.length;

  /** 套餐变更时的规模快照：成员数、知识条目数、累计耗豆 */
  async function planSnapshot(kind: 'account' | 'org', id: string) {
    const q = async (sql: string) => num((await db.query<{ n: string }>(sql, [id])).rows[0]?.n);
    if (kind === 'org')
      return {
        members: await q(`SELECT count(*) AS n FROM (SELECT m.account_id FROM chat_members m JOIN chat_groups g ON g.id = m.group_id WHERE g.org_id = $1 AND m.account_id IS NOT NULL AND m.left_at IS NULL
                           UNION SELECT ms.account_id FROM memberships ms JOIN workspaces w ON w.id = ms.workspace_id WHERE w.org_id = $1) x`),
        wiki_entries: await q(`SELECT count(*) AS n FROM contributions c JOIN workspaces w ON w.id = c.workspace_id WHERE w.org_id = $1`),
        beans_spent: -(await q(`SELECT sum(delta) AS n FROM bean_ledger WHERE wallet_kind = 'org' AND wallet_id = $1 AND delta < 0`)),
      };
    return {
      members: await q(`SELECT count(DISTINCT m.account_id) AS n FROM chat_members m JOIN chat_groups g ON g.id = m.group_id WHERE g.created_by = $1 AND g.org_id IS NULL AND m.account_id IS NOT NULL AND m.left_at IS NULL`),
      wiki_entries: await q(`SELECT count(*) AS n FROM contributions WHERE account_id = $1`),
      beans_spent: -(await q(`SELECT sum(delta) AS n FROM bean_ledger WHERE wallet_kind = 'account' AND wallet_id = $1 AND delta < 0`)),
    };
  }

  /** 清理过期事件（启动时执行一次） */
  async function prune() {
    await db.query(`DELETE FROM events WHERE created_at < $1`, [now() - EVENT_KEEP_DAYS * DAY]);
  }

  // ---------------- 看板 ----------------
  async function dashboard(days: number, scope: StatsScope): Promise<AdminStats> {
    const today = dayOf(now());
    const d2 = today + 1;
    const d1 = d2 - days;
    const d0 = d1 - days;
    const [from, to, prevFrom] = [dayStartMs(d1), dayStartMs(d2), dayStartMs(d0)];
    const userF = (col: string) => (scope === 'all' ? '' : `AND ${col} ${scope === 'enterprise' ? 'IN' : 'NOT IN'} ${ENT_ACCOUNTS}`);
    const orgF = (col: string) => (scope === 'all' ? '' : `AND ${col} IS ${scope === 'enterprise' ? 'NOT ' : ''}NULL`);
    const walletF = scope === 'all' ? '' : `AND wallet_kind = '${scope === 'enterprise' ? 'org' : 'account'}'`;
    const one = async (sql: string, params: unknown[]) => num((await db.query<{ n: string }>(sql, params)).rows[0]?.n);
    /** 按天汇总的序列：sql 需返回 d（天序号）与 n */
    const series = async (sql: string, params: unknown[]) => {
      const out = new Array<number>(days).fill(0);
      for (const r of (await db.query<{ d: string | number; n: string }>(sql, params)).rows) {
        const i = Number(r.d) - d1;
        if (i >= 0 && i < days) out[i] = num(r.n);
      }
      return out;
    };

    /** 一个周期 [a, b) 的各项数值 */
    async function period(a: number, b: number) {
      const da = dayOf(a);
      const db_ = dayOf(b);
      const regs = await one(`SELECT count(*) AS n FROM accounts a WHERE a.created_at >= $1 AND a.created_at < $2 ${userF('a.id')}`, [a, b]);
      const invited = await one(`SELECT count(*) AS n FROM referrals r JOIN accounts a ON a.id = r.invitee_id WHERE a.created_at >= $1 AND a.created_at < $2 ${userF('a.id')}`, [a, b]);
      const landing = await one(`SELECT count(DISTINCT visitor) AS n FROM events WHERE name = 'invite_landing_view' AND account_id IS NULL AND created_at >= $1 AND created_at < $2 ${orgF('org_id')}`, [a, b]);
      const activatedInv = await one(
        `SELECT count(*) AS n FROM referrals r JOIN accounts a ON a.id = r.invitee_id WHERE a.created_at >= $1 AND a.created_at < $2 AND r.first_ai_at IS NOT NULL AND r.first_ai_at - a.created_at <= ${DAY} ${userF('a.id')}`,
        [a, b],
      );
      const activatedAll = await one(
        `SELECT count(*) AS n FROM accounts a WHERE a.created_at >= $1 AND a.created_at < $2 ${userF('a.id')}
           AND EXISTS (SELECT 1 FROM events e WHERE e.account_id = a.id AND e.name = 'group_ai_mention' AND e.props->>'ok' = 'true' AND e.created_at <= a.created_at + ${DAY})`,
        [a, b],
      );
      const rewardsDue = await one(
        `SELECT (SELECT count(*) FROM referrals WHERE created_at >= $1 AND created_at < $2) + (SELECT count(*) FROM referrals WHERE first_ai_at >= $1 AND first_ai_at < $2) AS n`,
        [a, b],
      );
      const rewardsCapped = await one(
        `SELECT (SELECT count(*) FROM referrals WHERE created_at >= $1 AND created_at < $2 AND signup_reward = 'capped') + (SELECT count(*) FROM referrals WHERE first_ai_at >= $1 AND first_ai_at < $2 AND ai_reward = 'capped') AS n`,
        [a, b],
      );
      const activeUsers = await one(`SELECT count(DISTINCT account_id) AS n FROM activity_days WHERE day >= $1 AND day < $2 AND kinds & ${ACT_ENGAGED} <> 0 ${userF('account_id')}`, [da, db_]);
      const dauSum = await one(`SELECT count(*) AS n FROM activity_days WHERE day >= $1 AND day < $2 AND kinds & ${ACT_ENGAGED} <> 0 ${userF('account_id')}`, [da, db_]);
      const visitSum = await one(`SELECT count(*) AS n FROM activity_days WHERE day >= $1 AND day < $2 ${userF('account_id')}`, [da, db_]);
      const seconds = await one(`SELECT sum(seconds) AS n FROM activity_days WHERE day >= $1 AND day < $2 AND kinds & ${ACT_ENGAGED} <> 0 ${userF('account_id')}`, [da, db_]);
      const mau = await one(`SELECT count(DISTINCT account_id) AS n FROM activity_days WHERE day >= $1 AND day < $2 AND kinds & ${ACT_ENGAGED} <> 0 ${userF('account_id')}`, [db_ - 30, db_]);
      const msgWhere = `FROM chat_messages m JOIN chat_groups g ON g.id = m.group_id WHERE m.sender = 'user' AND m.created_at >= $1 AND m.created_at < $2 ${orgF('g.org_id')}`;
      const messages = await one(`SELECT count(*) AS n ${msgWhere}`, [a, b]);
      const guestSpeakers = await one(`SELECT count(DISTINCT m.member_id) AS n ${msgWhere} AND EXISTS (SELECT 1 FROM chat_members cm WHERE cm.id = m.member_id AND cm.account_id IS NULL)`, [a, b]);
      const groupsRow = (
        await db.query<{ active: string; multi: string }>(
          `SELECT count(*) AS active, count(*) FILTER (WHERE humans >= 2) AS multi FROM (SELECT m.group_id, count(DISTINCT m.member_id) AS humans ${msgWhere} GROUP BY m.group_id) x`,
          [a, b],
        )
      ).rows[0];
      const activeGroups = num(groupsRow?.active);
      const multiGroups = num(groupsRow?.multi);
      const aiMentions = await one(`SELECT count(*) AS n FROM events WHERE name = 'group_ai_mention' AND created_at >= $1 AND created_at < $2 ${orgF('org_id')}`, [a, b]);
      const notes = await one(`SELECT count(*) AS n FROM chat_notes n JOIN chat_groups g ON g.id = n.group_id WHERE n.created_at >= $1 AND n.created_at < $2 ${orgF('g.org_id')}`, [a, b]);
      const contribWhere = `FROM contributions c JOIN workspaces w ON w.id = c.workspace_id WHERE c.created_at >= $1 AND c.created_at < $2 ${orgF('w.org_id')}`;
      const contributions = await one(`SELECT count(*) AS n ${contribWhere}`, [a, b]);
      const archived = await one(`SELECT count(*) AS n ${contribWhere} AND c.kind = 'chat-notes'`, [a, b]);
      // MESH豆
      const issued = scope === 'enterprise' ? 0 : await one(`SELECT sum(delta) AS n FROM bean_ledger WHERE wallet_kind = 'account' AND bucket = 'own' AND delta > 0 AND reason NOT IN ('refund', 'pack_refund') AND created_at >= $1 AND created_at < $2`, [a, b]);
      const spent = -(await one(`SELECT sum(delta) AS n FROM bean_ledger WHERE (delta < 0 OR reason = 'refund') AND created_at >= $1 AND created_at < $2 ${walletF}`, [a, b]));
      const grant = (await planGrantPerDay(scope)) * ((b - a) / DAY);
      const zeroRow =
        scope === 'enterprise'
          ? null
          : (
              await db.query<{ zero: string; churned: string }>(
                `WITH r AS (SELECT wallet_id, id, created_at, delta, SUM(delta) OVER (PARTITION BY wallet_id ORDER BY created_at, id) AS bal FROM bean_ledger WHERE wallet_kind = 'account' AND bucket = 'own'),
                      z AS (SELECT wallet_id, min(created_at) AS t FROM r WHERE delta < 0 AND bal <= 0 AND created_at >= $1 AND created_at < $2 AND created_at <= $3 GROUP BY wallet_id)
                 SELECT count(*) AS zero,
                        count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM bean_ledger l WHERE l.wallet_kind = 'account' AND l.wallet_id = z.wallet_id AND l.created_at > z.t AND l.created_at <= z.t + ${7 * DAY})) AS churned
                   FROM z`,
                [a, b, now() - 7 * DAY],
              )
            ).rows[0];
      const fallbacks = await one(`SELECT count(*) AS n FROM events WHERE name = 'paywall_exposure' AND props->>'trigger' IN ('bean_empty', 'guest_paid_model') AND created_at >= $1 AND created_at < $2 ${orgF('org_id')}`, [a, b]);
      // 套餐转化
      const personalUp = await one(`SELECT count(DISTINCT subject_id) AS n FROM plan_changes WHERE subject_kind = 'account' AND from_tier = 'free' AND to_tier <> 'free' AND changed_at >= $1 AND changed_at < $2`, [a, b]);
      const freeActive = await one(
        `SELECT count(DISTINCT d.account_id) AS n FROM activity_days d JOIN accounts a ON a.id = d.account_id
          WHERE d.day >= $1 AND d.day < $2 AND d.kinds & ${ACT_ENGAGED} <> 0 AND (a.plan = 'free' OR (a.plan_expires_at IS NOT NULL AND a.plan_expires_at <= $3))`,
        [da, db_, now()],
      );
      const orgUp = await one(`SELECT count(DISTINCT subject_id) AS n FROM plan_changes WHERE subject_kind = 'org' AND from_tier = 'free' AND to_tier <> 'free' AND changed_at >= $1 AND changed_at < $2`, [a, b]);
      const activeOrgs = await one(`SELECT count(DISTINCT g.org_id) AS n FROM chat_messages m JOIN chat_groups g ON g.id = m.group_id WHERE g.org_id IS NOT NULL AND m.sender = 'user' AND m.created_at >= $1 AND m.created_at < $2`, [a, b]);
      return {
        regs,
        invited,
        landing,
        cvr: ratio(invited, landing),
        k: ratio(invited, activeUsers),
        activation_invited: ratio(activatedInv, invited),
        activation_all: ratio(activatedAll, regs),
        scene_share: ratio(invited, regs),
        capped_rate: ratio(rewardsCapped, rewardsDue),
        dau: dauSum / days,
        mau,
        stickiness: ratio(dauSum / days, mau),
        visitors: visitSum / days,
        seconds: ratio(seconds, dauSum),
        guest_speakers: guestSpeakers,
        messages,
        ai_mentions: aiMentions,
        active_groups: activeGroups,
        multi_human_groups: multiGroups,
        multi_human_ratio: ratio(multiGroups, activeGroups),
        notes,
        notes_archived: archived,
        contributions,
        chat_to_wiki: ratio(archived, multiGroups),
        issued,
        plan_grant: Math.round(grant),
        spent,
        circulation: ratio(spent, issued + grant),
        zero_users: zeroRow ? num(zeroRow.zero) : null,
        zero_churn: zeroRow ? ratio(num(zeroRow.churned), num(zeroRow.zero)) : null,
        fallbacks,
        personal_upgrades: scope === 'enterprise' ? null : personalUp,
        personal_cvr: scope === 'enterprise' ? null : ratio(personalUp, freeActive + personalUp),
        org_upgrades: scope === 'personal' ? null : orgUp,
        org_cvr: scope === 'personal' ? null : ratio(orgUp, activeOrgs),
      };
    }

    const cur = await period(from, to);
    const prev = await period(prevFrom, from);
    const pair = (k: keyof typeof cur): StatPair => ({ cur: cur[k] as number | null, prev: prev[k] as number | null });

    // 漏斗（当前周期）
    const joined = (
      await db.query<{ guest: string; account: string }>(
        `SELECT count(*) FILTER (WHERE m.role = 'guest') AS guest, count(*) FILTER (WHERE m.role <> 'guest') AS account
           FROM chat_members m JOIN chat_groups g ON g.id = m.group_id WHERE m.role <> 'owner' AND m.joined_at >= $1 AND m.joined_at < $2 ${orgF('g.org_id')}`,
        [from, to],
      )
    ).rows[0];
    const activated = await one(
      `SELECT count(*) AS n FROM referrals r JOIN accounts a ON a.id = r.invitee_id WHERE a.created_at >= $1 AND a.created_at < $2 AND r.first_ai_at IS NOT NULL AND r.first_ai_at - a.created_at <= ${DAY} ${userF('a.id')}`,
      [from, to],
    );
    const topInviters = (
      await db.query<{ account_id: string; name: string; mesh_id: number | null; invited: string; activated: string }>(
        `SELECT r.inviter_id AS account_id, a.display_name AS name, a.mesh_id, count(*) AS invited, count(r.first_ai_at) AS activated
           FROM referrals r JOIN accounts a ON a.id = r.inviter_id WHERE r.created_at >= $1 AND r.created_at < $2
          GROUP BY r.inviter_id, a.display_name, a.mesh_id ORDER BY count(*) DESC, a.display_name LIMIT 5`,
        [from, to],
      )
    ).rows.map((r) => ({ account_id: r.account_id, name: r.name, mesh_id: r.mesh_id, invited: num(r.invited), activated: num(r.activated) }));

    // 耗豆分布与发放构成
    const names = new Map<string, string>([...src.pricing.publicView().prices.map((p) => [p.item, p.name] as const), ...src.pricing.shop().map((s) => [s.item, s.name] as const)]);
    const byItem = (
      await db.query<{ item: string | null; n: string }>(`SELECT item, -sum(delta) AS n FROM bean_ledger WHERE (delta < 0 OR reason = 'refund') AND created_at >= $1 AND created_at < $2 ${walletF} GROUP BY item ORDER BY 2 DESC`, [from, to])
    ).rows.map((r) => ({ item: r.item ?? '', name: names.get(r.item ?? '') ?? r.item ?? '', beans: num(r.n) }));
    const byReason =
      scope === 'enterprise'
        ? []
        : (
            await db.query<{ reason: string; n: string }>(
              `SELECT reason, sum(delta) AS n FROM bean_ledger WHERE wallet_kind = 'account' AND bucket = 'own' AND delta > 0 AND reason NOT IN ('refund', 'pack_refund') AND created_at >= $1 AND created_at < $2 GROUP BY reason ORDER BY 2 DESC`,
              [from, to],
            )
          ).rows.map((r) => ({ reason: r.reason, beans: num(r.n) }));

    // 套餐分布（当前）
    const tiers = async (table: 'accounts' | 'organizations') => {
      const out: Record<string, number> = {};
      for (const r of (await db.query<{ plan: string; plan_expires_at: string | null }>(`SELECT plan, plan_expires_at FROM ${table}`)).rows) {
        const t = effectiveTier(r.plan, r.plan_expires_at === null ? null : Number(r.plan_expires_at), now());
        out[t] = (out[t] ?? 0) + 1;
      }
      return out;
    };
    // 组织升级时的规模中位数
    const snaps = (
      await db.query<{ props: { members?: number; wiki_entries?: number; beans_spent?: number } }>(
        `SELECT props FROM events WHERE name = 'plan_changed' AND props->>'subject_kind' = 'org' AND props->>'from' = 'free' AND props->>'to' <> 'free'`,
      )
    ).rows.map((r) => r.props);
    const median = (xs: number[]) => {
      const s = [...xs].sort((x, y) => x - y);
      const m = s.length >> 1;
      return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
    };
    const paywall = (
      await db.query<{ trigger: string; n: string; users: string }>(
        `SELECT props->>'trigger' AS trigger, count(*) AS n, count(DISTINCT coalesce(account_id, visitor, id)) AS users FROM events
          WHERE name = 'paywall_exposure' AND created_at >= $1 AND created_at < $2 ${orgF('org_id')} GROUP BY 1 ORDER BY 2 DESC`,
        [from, to],
      )
    ).rows.map((r) => ({ trigger: r.trigger ?? '', count: num(r.n), users: num(r.users) }));

    const engagedDay = `SELECT day AS d, count(*) AS n FROM activity_days WHERE day >= $1 AND day < $2 AND kinds & ${ACT_ENGAGED} <> 0 ${userF('account_id')} GROUP BY day`;
    return {
      range: { days, scope, from, to },
      dates: Array.from({ length: days }, (_, i) => isoDay(d1 + i)),
      acquisition: {
        registrations: pair('regs'),
        invited: pair('invited'),
        landing_uv: pair('landing'),
        cvr: pair('cvr'),
        k: pair('k'),
        activation_invited: pair('activation_invited'),
        activation_all: pair('activation_all'),
        scene_share: pair('scene_share'),
        capped_rate: pair('capped_rate'),
        funnel: { landing: cur.landing, joined_guest: num(joined?.guest), joined_account: num(joined?.account), registered: cur.invited, activated },
        top_inviters: topInviters,
        series: {
          registrations: await series(`SELECT ${DAY_SQL('a.created_at')} AS d, count(*) AS n FROM accounts a WHERE a.created_at >= $1 AND a.created_at < $2 ${userF('a.id')} GROUP BY 1`, [from, to]),
          invited: await series(`SELECT ${DAY_SQL('a.created_at')} AS d, count(*) AS n FROM referrals r JOIN accounts a ON a.id = r.invitee_id WHERE a.created_at >= $1 AND a.created_at < $2 ${userF('a.id')} GROUP BY 1`, [from, to]),
          landing: await series(
            `SELECT ${DAY_SQL('created_at')} AS d, count(DISTINCT visitor) AS n FROM events WHERE name = 'invite_landing_view' AND account_id IS NULL AND created_at >= $1 AND created_at < $2 ${orgF('org_id')} GROUP BY 1`,
            [from, to],
          ),
        },
      },
      engagement: {
        dau: pair('dau'),
        mau: pair('mau'),
        stickiness: pair('stickiness'),
        visitors: pair('visitors'),
        seconds: pair('seconds'),
        guest_speakers: pair('guest_speakers'),
        messages: pair('messages'),
        ai_mentions: pair('ai_mentions'),
        active_groups: pair('active_groups'),
        multi_human_groups: pair('multi_human_groups'),
        multi_human_ratio: pair('multi_human_ratio'),
        notes: pair('notes'),
        notes_archived: pair('notes_archived'),
        contributions: pair('contributions'),
        chat_to_wiki: pair('chat_to_wiki'),
        series: {
          dau: await series(engagedDay, [d1, d2]),
          messages: await series(
            `SELECT ${DAY_SQL('m.created_at')} AS d, count(*) AS n FROM chat_messages m JOIN chat_groups g ON g.id = m.group_id WHERE m.sender = 'user' AND m.created_at >= $1 AND m.created_at < $2 ${orgF('g.org_id')} GROUP BY 1`,
            [from, to],
          ),
          ai: await series(`SELECT ${DAY_SQL('created_at')} AS d, count(*) AS n FROM events WHERE name = 'group_ai_mention' AND created_at >= $1 AND created_at < $2 ${orgF('org_id')} GROUP BY 1`, [from, to]),
        },
      },
      economy: {
        issued: pair('issued'),
        plan_grant: pair('plan_grant'),
        spent: pair('spent'),
        circulation: pair('circulation'),
        zero_users: pair('zero_users'),
        zero_churn: pair('zero_churn'),
        fallbacks: pair('fallbacks'),
        by_item: byItem,
        by_reason: byReason,
        series: {
          issued:
            scope === 'enterprise'
              ? new Array<number>(days).fill(0)
              : await series(`SELECT ${DAY_SQL('created_at')} AS d, sum(delta) AS n FROM bean_ledger WHERE wallet_kind = 'account' AND bucket = 'own' AND delta > 0 AND reason NOT IN ('refund', 'pack_refund') AND created_at >= $1 AND created_at < $2 GROUP BY 1`, [from, to]),
          spent: await series(`SELECT ${DAY_SQL('created_at')} AS d, -sum(delta) AS n FROM bean_ledger WHERE (delta < 0 OR reason = 'refund') AND created_at >= $1 AND created_at < $2 ${walletF} GROUP BY 1`, [from, to]),
        },
      },
      monetization: {
        personal_tiers: scope === 'enterprise' ? {} : await tiers('accounts'),
        org_tiers: scope === 'personal' ? {} : await tiers('organizations'),
        personal_upgrades: pair('personal_upgrades'),
        personal_cvr: pair('personal_cvr'),
        org_upgrades: pair('org_upgrades'),
        org_cvr: pair('org_cvr'),
        thresholds: snaps.length
          ? { samples: snaps.length, members: median(snaps.map((s) => num(s.members))), wiki_entries: median(snaps.map((s) => num(s.wiki_entries))), beans_spent: median(snaps.map((s) => num(s.beans_spent))) }
          : null,
        paywall,
      },
    };
  }

  /** 当前各付费 / 赠豆套餐每天应发的套餐豆（按当前套餐折算，每月按 30 天） */
  async function planGrantPerDay(scope: StatsScope) {
    let total = 0;
    const add = async (table: 'accounts' | 'organizations', ps: PlanScope) => {
      for (const r of (await db.query<{ plan: string; plan_expires_at: string | null; n: string }>(`SELECT plan, plan_expires_at, count(*) AS n FROM ${table} GROUP BY plan, plan_expires_at`)).rows) {
        const tier: PlanTier = effectiveTier(r.plan, r.plan_expires_at === null ? null : Number(r.plan_expires_at), now());
        if (PLANS[ps][tier]?.available) total += src.pricing.planBeans(ps, tier) * num(r.n);
      }
    };
    if (scope !== 'enterprise') await add('accounts', 'personal');
    if (scope !== 'personal') await add('organizations', 'enterprise');
    return total / 30;
  }

  // ---------------- 运行 ----------------
  async function runtime(): Promise<AdminRuntime> {
    const t = now();
    const since = t - DAY;
    const mem = process.memoryUsage();
    let dbBytes: number | null = null;
    try {
      dbBytes = num((await db.query<{ n: string }>(`SELECT pg_database_size(current_database()) AS n`)).rows[0]?.n) || null;
    } catch {
      /* 数据库不支持时不显示 */
    }
    const tables: Record<string, number> = {};
    for (const name of ['accounts', 'organizations', 'chat_groups', 'chat_messages', 'chat_notes', 'shares', 'contributions', 'bean_ledger', 'events']) {
      tables[name] = num((await db.query<{ n: string }>(`SELECT count(*) AS n FROM ${name}`)).rows[0]?.n);
    }
    const ai = (
      await db.query<{ ok: string | null; model: string | null; ms: string | null; tin: string | null; tout: string | null }>(
        `SELECT props->>'ok' AS ok, props->>'model' AS model, props->>'latency_ms' AS ms, props->>'tokens_in' AS tin, props->>'tokens_out' AS tout FROM events WHERE name = 'group_ai_mention' AND created_at >= $1`,
        [since],
      )
    ).rows;
    const lat = ai.map((r) => num(r.ms)).filter((x) => x > 0).sort((x, y) => x - y);
    const byModel = new Map<string, { calls: number; errors: number; ms: number[] }>();
    for (const r of ai) {
      const m = byModel.get(r.model ?? '') ?? { calls: 0, errors: 0, ms: [] };
      m.calls++;
      if (r.ok !== 'true') m.errors++;
      if (num(r.ms) > 0) m.ms.push(num(r.ms));
      byModel.set(r.model ?? '', m);
    }
    const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((s, x) => s + x, 0) / xs.length) : null);
    const notes = (await db.query<{ n: string; e: string }>(`SELECT count(*) AS n, count(*) FILTER (WHERE props->>'ok' <> 'true') AS e FROM events WHERE name = 'notes_generate' AND created_at >= $1`, [since])).rows[0];
    const errors = (
      await db.query<{ name: string; group_id: string | null; group_name: string | null; model: string | null; error: string | null; created_at: string }>(
        `SELECT e.name, e.group_id, g.name AS group_name, e.props->>'model' AS model, e.props->>'error' AS error, e.created_at FROM events e LEFT JOIN chat_groups g ON g.id = e.group_id
          WHERE e.name IN ('group_ai_mention', 'notes_generate') AND e.props->>'ok' = 'false' ORDER BY e.created_at DESC LIMIT 20`,
      )
    ).rows.map((r) => ({ at: Number(r.created_at), kind: r.name === 'notes_generate' ? 'notes' : 'ai', group_id: r.group_id, group_name: r.group_name, model: r.model, error: r.error ?? '' }));
    return {
      server: {
        started_at: startedAt,
        uptime_s: Math.round(process.uptime()),
        node: process.version,
        os: `${osPlatform()} ${release()}`,
        rss: mem.rss,
        heap_used: mem.heapUsed,
        heap_total: mem.heapTotal,
        load: loadavg().map((x) => Math.round(x * 100) / 100),
        cpus: cpus().length,
        db_bytes: dbBytes,
      },
      tables,
      live: src.live?.() ?? { connections: 0, groups: 0, streaming: 0 },
      ai24h: {
        calls: ai.length,
        errors: ai.filter((r) => r.ok !== 'true').length,
        avg_ms: avg(lat),
        p95_ms: lat.length ? lat[Math.min(lat.length - 1, Math.floor(lat.length * 0.95))]! : null,
        tokens_in: ai.reduce((s, r) => s + num(r.tin), 0),
        tokens_out: ai.reduce((s, r) => s + num(r.tout), 0),
        by_model: [...byModel].map(([model, m]) => ({ model, calls: m.calls, errors: m.errors, avg_ms: avg(m.ms) })).sort((x, y) => y.calls - x.calls),
        notes: num(notes?.n),
        notes_errors: num(notes?.e),
        searches: num((await db.query<{ n: string }>(`SELECT sum(amount) AS n FROM ai_usage WHERE kind = 'web_search' AND created_at >= $1`, [since])).rows[0]?.n),
        tts_reads: num((await db.query<{ n: string }>(`SELECT count(*) AS n FROM tts_reads WHERE updated_at >= $1`, [since])).rows[0]?.n),
      },
      errors,
      config: src.config(),
    };
  }

  return { track, touch, firstAi, planSnapshot, prune, dashboard, runtime };
}

export type StatsService = ReturnType<typeof statsService>;

/** 心跳：页面可见且 5 分钟内有操作时，端侧每 60 秒调用一次，累加有效停留 */
export const PING_SECONDS = 60;

export function registerActivityRoutes(app: Hono, o: { stats: StatsService; now: () => number; hit: (key: string) => boolean; auth: (c: Context) => Promise<{ account_id: string; kind: 'web' | 'device' } | null> }) {
  app.post('/v1/activity/ping', async (c) => {
    const a = await o.auth(c);
    if (!a) return c.json({ ok: false }, 401);
    let client: unknown;
    try {
      client = ((await c.req.json()) as { client?: unknown })?.client;
    } catch {
      /* 无请求体 */
    }
    // 每个账号 50 秒内只计一次（多个标签页同时打开不重复累计）
    if (o.hit(`ping:${a.account_id}`)) await o.stats.touch(a.account_id, ACT_VISIT, platformOf(c, a.kind === 'device', client === 'chat' ? 'chat' : 'web'), PING_SECONDS);
    return c.json({ ok: true });
  });
}

export { ACT_AI, ACT_CHAT, ACT_WIKI };
