import { effectiveTier, LIMIT_NAME, MONTHLY_LIMIT_KEYS, monthStart, PLANS, type PlanDef, type PlanInfo, type PlanLimitKey, type PlanScope, type PlanTier } from '@meshwiki/schema';
import type { Db } from './db';

/**
 * 套餐限额的计算与检查（服务器端执行；限额定义在 @meshwiki/schema 的 PLANS）。
 * - 个人工作区（org_id 为空）按创建者的个人套餐计；
 * - 组织工作区按组织的企业套餐计，另有席位（组织名下所有工作区里的不同成员数）。
 */
export interface Subject {
  scope: PlanScope;
  /** 账号 ID 或组织 ID */
  id: string;
  set_tier: PlanTier;
  expires_at: number | null;
  tier: PlanTier;
  def: PlanDef;
}

const num = (v: unknown) => Number(v ?? 0);
const orNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));

function subject(scope: PlanScope, id: string, plan: unknown, expires: unknown, now: number): Subject {
  const tier = effectiveTier(plan, orNull(expires), now);
  return { scope, id, set_tier: (plan as PlanTier) ?? 'free', expires_at: orNull(expires), tier, def: PLANS[scope][tier] };
}

export async function accountPlan(db: Db, accountId: string, now: number): Promise<Subject> {
  const r = (await db.query<{ plan: string; plan_expires_at: string | null }>(`SELECT plan, plan_expires_at FROM accounts WHERE id = $1`, [accountId])).rows[0];
  return subject('personal', accountId, r?.plan, r?.plan_expires_at, now);
}

export async function orgPlan(db: Db, orgId: string, now: number): Promise<Subject | null> {
  const r = (await db.query<{ plan: string; plan_expires_at: string | null }>(`SELECT plan, plan_expires_at FROM organizations WHERE id = $1`, [orgId])).rows[0];
  return r ? subject('enterprise', orgId, r.plan, r.plan_expires_at, now) : null;
}

/** 工作区归属的套餐：组织工作区 → 组织；个人工作区 → 创建者 */
export async function workspacePlan(db: Db, ws: string, now: number): Promise<Subject | null> {
  const w = (await db.query<{ org_id: string | null; created_by: string }>(`SELECT org_id, created_by FROM workspaces WHERE id = $1`, [ws])).rows[0];
  if (!w) return null;
  return (w.org_id && (await orgPlan(db, w.org_id, now))) || accountPlan(db, w.created_by, now);
}

// ---- 用量 ----
export const personalWorkspaceCount = async (db: Db, accountId: string) =>
  num((await db.query<{ n: string }>(`SELECT count(*) AS n FROM workspaces WHERE created_by = $1 AND org_id IS NULL`, [accountId])).rows[0]?.n);
export const orgWorkspaceCount = async (db: Db, orgId: string) => num((await db.query<{ n: string }>(`SELECT count(*) AS n FROM workspaces WHERE org_id = $1`, [orgId])).rows[0]?.n);
export const orgSeatCount = async (db: Db, orgId: string) =>
  num((await db.query<{ n: string }>(`SELECT count(DISTINCT m.account_id) AS n FROM memberships m JOIN workspaces w ON w.id = m.workspace_id WHERE w.org_id = $1`, [orgId])).rows[0]?.n);
export const isOrgSeat = async (db: Db, orgId: string, accountId: string) =>
  (await db.query(`SELECT 1 FROM memberships m JOIN workspaces w ON w.id = m.workspace_id WHERE w.org_id = $1 AND m.account_id = $2 LIMIT 1`, [orgId, accountId])).rows.length > 0;
export const memberCount = async (db: Db, ws: string) => num((await db.query<{ n: string }>(`SELECT count(*) AS n FROM memberships WHERE workspace_id = $1`, [ws])).rows[0]?.n);
export const contributionCount = async (db: Db, ws: string) => num((await db.query<{ n: string }>(`SELECT count(*) AS n FROM contributions WHERE workspace_id = $1`, [ws])).rows[0]?.n);

export function planInfo(s: Subject, usage: PlanInfo['usage']): PlanInfo {
  return { scope: s.scope, tier: s.tier, label: s.def.label, set_tier: s.set_tier, expires_at: s.expires_at, limits: s.def.limits, usage };
}

/** 已用量达到限额时返回错误信息（402 的响应体），否则 null */
export function overLimit(s: Subject, key: PlanLimitKey, used: number): { error: string; code: 'plan_limit'; limit: PlanLimitKey; scope: PlanScope; tier: PlanTier; max: number } | null {
  const max = s.def.limits[key];
  if (max === null || used < max) return null;
  const who = s.scope === 'enterprise' ? '该组织的' : key === 'workspaces' || key === 'chatGroups' ? '你的' : key === 'membersPerChatGroup' || MONTHLY_LIMIT_KEYS.includes(key) ? '群主的' : '该工作区所属的';
  return {
    error: `${who} ${s.def.label} 套餐${LIMIT_NAME[key]}上限为 ${max}，已达上限；升级套餐后可继续`,
    code: 'plan_limit',
    limit: key,
    scope: s.scope,
    tier: s.tier,
    max,
  };
}

// ---- MeshChat ----
/** 群的套餐：组织群 → 组织；个人群 → 创建者（“群主付费、参会者免费”） */
export async function chatGroupPlan(db: Db, group: string, now: number): Promise<Subject | null> {
  const g = (await db.query<{ org_id: string | null; created_by: string }>(`SELECT org_id, created_by FROM chat_groups WHERE id = $1`, [group])).rows[0];
  if (!g) return null;
  return (g.org_id && (await orgPlan(db, g.org_id, now))) || accountPlan(db, g.created_by, now);
}
export const personalChatGroupCount = async (db: Db, accountId: string) =>
  num((await db.query<{ n: string }>(`SELECT count(*) AS n FROM chat_groups WHERE created_by = $1 AND org_id IS NULL AND dissolved_at IS NULL`, [accountId])).rows[0]?.n);
export const orgChatGroupCount = async (db: Db, orgId: string) =>
  num((await db.query<{ n: string }>(`SELECT count(*) AS n FROM chat_groups WHERE org_id = $1 AND dissolved_at IS NULL`, [orgId])).rows[0]?.n);
export const chatMemberCount = async (db: Db, group: string) =>
  num((await db.query<{ n: string }>(`SELECT count(*) AS n FROM chat_members WHERE group_id = $1 AND left_at IS NULL`, [group])).rows[0]?.n);

/** AI 用量种类 → 对应的按月限额 */
export const USAGE_LIMIT = { ai_reply: 'aiRepliesPerMonth', voice_seconds: 'voiceMinutesPerMonth', notes: 'notesPerMonth' } as const satisfies Record<string, PlanLimitKey>;
/** ai_reply_byok / notes_byok：群主自备模型产生的用量；ai_reply_paid / notes_paid：用MESH豆付费的模型产生的用量。都只记录、不计入套餐 */
export type UsageKind = keyof typeof USAGE_LIMIT | 'ai_reply_byok' | 'notes_byok' | 'ai_reply_paid' | 'notes_paid' | 'web_search';

/** 本月用量（语音按分钟向上取整） */
export async function monthlyUsage(db: Db, s: Subject, kind: keyof typeof USAGE_LIMIT, now: number): Promise<number> {
  const sum = num(
    (
      await db.query<{ n: string | null }>(`SELECT sum(amount) AS n FROM ai_usage WHERE subject_kind = $1 AND subject_id = $2 AND kind = $3 AND created_at >= $4`, [
        s.scope === 'enterprise' ? 'org' : 'account',
        s.id,
        kind,
        monthStart(now),
      ])
    ).rows[0]?.n,
  );
  return kind === 'voice_seconds' ? Math.ceil(sum / 60) : sum;
}

export async function recordUsage(db: Db, s: Subject, kind: UsageKind, amount: number, group: string | null, now: number, tokens?: { in?: number; out?: number }) {
  await db.query(`INSERT INTO ai_usage (id, subject_kind, subject_id, group_id, kind, amount, tokens_in, tokens_out, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [
    crypto.randomUUID(),
    s.scope === 'enterprise' ? 'org' : 'account',
    s.id,
    group,
    kind,
    amount,
    tokens?.in ?? null,
    tokens?.out ?? null,
    now,
  ]);
}
