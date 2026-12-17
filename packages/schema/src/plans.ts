import planConfig from './plans.config.json' with { type: 'json' };

/**
 * 套餐（单一事实来源：服务器按此执行限额，网页 / 扩展按此展示）。
 *
 * 两条线：
 * - 个人（personal）：套餐挂在账号上，管个人创建的工作区；
 * - 企业（enterprise）：套餐挂在组织上，管组织名下的工作区和席位（组织工作区里的不同成员数）。
 *
 * 等级：FREE / PRO 现已提供；ULTRA / MAX 为更高等级预留（数据库与界面已支持，暂不开放）。
 * 限额数值在内置配置文件 plans.config.json 中设定（改数值只需改该文件）。
 * 套餐有到期时间；过期后按 FREE 计算（已有数据不删除，只是不能再新增超出 FREE 限额的部分）。
 */
export type PlanScope = 'personal' | 'enterprise';
export const PLAN_TIERS = ['free', 'pro', 'ultra', 'max'] as const;
export type PlanTier = (typeof PLAN_TIERS)[number];

/** 各项限额；null 表示不限。数值在内置配置文件 plans.config.json 中设定 */
export interface PlanLimits {
  /** 可创建的工作区数（个人：本人创建的个人工作区；企业：组织名下的工作区） */
  workspaces: number | null;
  /** 每个工作区的成员数 */
  membersPerWorkspace: number | null;
  /** 每个工作区的共享内容条数（更新已有内容不计） */
  contributionsPerWorkspace: number | null;
  /** 企业席位：组织名下所有工作区里的不同成员总数（个人套餐为 null） */
  seats: number | null;
  /** MeshChat：可创建的群数 */
  chatGroups: number | null;
  /** MeshChat：每个群的人数（含访客） */
  membersPerChatGroup: number | null;
  /** MeshChat：每月 AI 回复次数（记在群创建者或组织名下） */
  aiRepliesPerMonth: number | null;
  /** MeshChat：每月语音转写分钟数 */
  voiceMinutesPerMonth: number | null;
  /** MeshChat：每月生成纪要次数 */
  notesPerMonth: number | null;
  /** 每月赠送的套餐豆（当月有效；企业套餐进组织钱包） */
  beansPerMonth: number | null;
  /** MeshChat：个人 AI 角色数（自己新建或收藏的；定制系统角色不计） */
  aiRoles: number | null;
}
export type PlanLimitKey = keyof PlanLimits;
export const PLAN_LIMIT_KEYS: PlanLimitKey[] = [
  'workspaces',
  'membersPerWorkspace',
  'contributionsPerWorkspace',
  'seats',
  'chatGroups',
  'membersPerChatGroup',
  'aiRepliesPerMonth',
  'voiceMinutesPerMonth',
  'notesPerMonth',
  'beansPerMonth',
  'aiRoles',
];
/** 按自然月计算的限额 */
export const MONTHLY_LIMIT_KEYS: PlanLimitKey[] = ['aiRepliesPerMonth', 'voiceMinutesPerMonth', 'notesPerMonth'];

export interface PlanDef {
  scope: PlanScope;
  tier: PlanTier;
  /** 显示名，如 FREE、PRO、企业 PRO */
  label: string;
  /** 现在是否开放（ULTRA / MAX 为预留，暂不开放） */
  available: boolean;
  summary: string;
  limits: PlanLimits;
  /** 套餐包含的功能 */
  features: PlanFeatures;
}

/** 套餐包含的功能（开关型，与数量限额分开） */
export interface PlanFeatures {
  /** MeshChat：AI 生成图片 / 改图、视频、音乐、PPT（个人套餐看发起人，组织群看组织） */
  aiMedia: boolean;
}

const UNLIMITED = Object.fromEntries(PLAN_LIMIT_KEYS.map((k) => [k, null])) as unknown as PlanLimits;

interface RawPlan {
  label: string;
  available: boolean;
  summary: string;
  /** null：不限（预留等级） */
  limits: Partial<Record<PlanLimitKey, number | null>> | null;
  features?: Partial<PlanFeatures>;
}

/** 读取内置配置并校验：缺项或类型不对时直接报错，避免静默放开限额 */
function buildPlans(raw: Record<PlanScope, Record<PlanTier, RawPlan>>): Record<PlanScope, Record<PlanTier, PlanDef>> {
  const out = {} as Record<PlanScope, Record<PlanTier, PlanDef>>;
  for (const scope of ['personal', 'enterprise'] as const) {
    out[scope] = {} as Record<PlanTier, PlanDef>;
    for (const tier of PLAN_TIERS) {
      const r = raw[scope]?.[tier];
      if (!r || typeof r.label !== 'string') throw new Error(`plans.config.json 缺少 ${scope}.${tier}`);
      let limits = UNLIMITED;
      if (r.limits) {
        limits = {} as PlanLimits;
        for (const k of PLAN_LIMIT_KEYS) {
          const v = r.limits[k];
          if (v !== null && !(typeof v === 'number' && Number.isInteger(v) && v >= 0)) throw new Error(`plans.config.json 中 ${scope}.${tier}.limits.${k} 应为非负整数或 null`);
          limits[k] = v;
        }
      }
      // 预留等级（limits 为 null）包含全部功能
      const features: PlanFeatures = { aiMedia: r.limits ? r.features?.aiMedia === true : true };
      out[scope][tier] = { scope, tier, label: r.label, available: !!r.available, summary: String(r.summary ?? ''), limits, features };
    }
  }
  return out;
}

export const PLANS: Record<PlanScope, Record<PlanTier, PlanDef>> = buildPlans(planConfig as unknown as Record<PlanScope, Record<PlanTier, RawPlan>>);

export const LIMIT_NAME: Record<PlanLimitKey, string> = {
  workspaces: '工作区',
  membersPerWorkspace: '每个工作区成员',
  contributionsPerWorkspace: '每个工作区共享内容',
  seats: '企业席位',
  chatGroups: '群聊',
  membersPerChatGroup: '每个群人数',
  aiRepliesPerMonth: 'AI 回复（每月）',
  voiceMinutesPerMonth: '语音转写分钟（每月）',
  notesPerMonth: '纪要（每月）',
  beansPerMonth: '每月赠送 MESH豆',
  aiRoles: '个人 AI 角色',
};

/** 本自然月（UTC）的起始时间，按月限额从这里开始计算 */
export function monthStart(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

export const isPlanTier = (v: unknown): v is PlanTier => typeof v === 'string' && (PLAN_TIERS as readonly string[]).includes(v);

/** 生效的等级：未到期取设定等级，过期或未知按 FREE */
export function effectiveTier(tier: unknown, expiresAt: number | null | undefined, now: number): PlanTier {
  if (!isPlanTier(tier)) return 'free';
  if (tier !== 'free' && expiresAt != null && expiresAt <= now) return 'free';
  return tier;
}

/** 返回给前端的套餐信息 */
export interface PlanInfo {
  scope: PlanScope;
  tier: PlanTier;
  label: string;
  /** 设定的等级（过期时与 tier 不同） */
  set_tier: PlanTier;
  expires_at: number | null;
  limits: PlanLimits;
  usage: Partial<Record<PlanLimitKey, number>>;
}
