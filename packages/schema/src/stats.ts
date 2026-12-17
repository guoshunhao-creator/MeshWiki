/**
 * 增长与运行统计（管理后台“数据与运行”）。口径见 docs/mesh-增长推广指标体系与埋点开发规范.md。
 */

/** 统计按北京时间切日（UTC+8） */
export const STATS_TZ_OFFSET_MS = 8 * 3_600_000;
export const STATS_RANGES = [7, 30, 90] as const;
export type StatsScope = 'all' | 'personal' | 'enterprise';
export const STATS_SCOPES: StatsScope[] = ['all', 'personal', 'enterprise'];

/** 活跃表的行为位：访问 / 发消息 / @AI / MeshWiki */
export const ACT_VISIT = 1;
export const ACT_CHAT = 2;
export const ACT_AI = 4;
export const ACT_WIKI = 8;
/** 计入“活跃用户”的行为（只是打开页面不算） */
export const ACT_ENGAGED = ACT_CHAT | ACT_AI | ACT_WIKI;
/** 端：扩展 / 网页 / MeshChat 手机 / MeshChat 桌面 */
export const STATS_PLATFORMS = ['extension', 'web', 'chat_mobile', 'chat_desktop'] as const;
export type StatsPlatform = (typeof STATS_PLATFORMS)[number];
export const platformBit = (p: StatsPlatform) => 1 << STATS_PLATFORMS.indexOf(p);

/** 服务器埋点事件（只记录业务表里没有的信息） */
export type StatsEventName = 'invite_landing_view' | 'group_ai_mention' | 'notes_generate' | 'paywall_exposure' | 'plan_changed' | 'ai_media';

/** 当前周期与上一个同长度周期的值（比率为 0–1 的小数；无法计算时为 null） */
export interface StatPair {
  cur: number | null;
  prev: number | null;
}

export interface AdminStats {
  range: { days: number; scope: StatsScope; from: number; to: number };
  /** 每天的日期（YYYY-MM-DD，北京时间），与各 series 一一对应 */
  dates: string[];
  acquisition: {
    registrations: StatPair;
    invited: StatPair;
    landing_uv: StatPair;
    cvr: StatPair;
    k: StatPair;
    /** 24 小时内首次 @AI 激活率：受邀新用户 / 全体新用户 */
    activation_invited: StatPair;
    activation_all: StatPair;
    scene_share: StatPair;
    capped_rate: StatPair;
    funnel: { landing: number; joined_guest: number; joined_account: number; registered: number; activated: number };
    top_inviters: { account_id: string; name: string; mesh_id: number | null; invited: number; activated: number }[];
    series: { registrations: number[]; invited: number[]; landing: number[] };
  };
  engagement: {
    dau: StatPair;
    mau: StatPair;
    stickiness: StatPair;
    visitors: StatPair;
    /** 日均有效停留秒数（每个活跃用户每天） */
    seconds: StatPair;
    guest_speakers: StatPair;
    messages: StatPair;
    ai_mentions: StatPair;
    active_groups: StatPair;
    multi_human_groups: StatPair;
    multi_human_ratio: StatPair;
    notes: StatPair;
    notes_archived: StatPair;
    contributions: StatPair;
    chat_to_wiki: StatPair;
    series: { dau: number[]; messages: number[]; ai: number[] };
  };
  economy: {
    issued: StatPair;
    plan_grant: StatPair;
    spent: StatPair;
    circulation: StatPair;
    zero_users: StatPair;
    zero_churn: StatPair;
    fallbacks: StatPair;
    by_item: { item: string; name: string; beans: number }[];
    by_reason: { reason: string; beans: number }[];
    series: { issued: number[]; spent: number[] };
  };
  monetization: {
    personal_tiers: Record<string, number>;
    org_tiers: Record<string, number>;
    personal_upgrades: StatPair;
    personal_cvr: StatPair;
    org_upgrades: StatPair;
    org_cvr: StatPair;
    /** 组织升级时的规模中位数（plan_changed 快照） */
    thresholds: { samples: number; members: number; wiki_entries: number; beans_spent: number } | null;
    paywall: { trigger: string; count: number; users: number }[];
  };
}

export interface AdminRuntime {
  server: {
    started_at: number;
    uptime_s: number;
    node: string;
    os: string;
    rss: number;
    heap_used: number;
    heap_total: number;
    load: number[];
    cpus: number;
    db_bytes: number | null;
  };
  tables: Record<string, number>;
  live: { connections: number; groups: number; streaming: number };
  ai24h: {
    calls: number;
    errors: number;
    avg_ms: number | null;
    p95_ms: number | null;
    tokens_in: number;
    tokens_out: number;
    by_model: { model: string; calls: number; errors: number; avg_ms: number | null }[];
    notes: number;
    notes_errors: number;
    searches: number;
    tts_reads: number;
  };
  errors: { at: number; kind: string; group_id: string | null; group_name: string | null; model: string | null; error: string }[];
  config: { models: number; default_model: string | null; tts_engines: number; search: boolean; asr: boolean; meeting: boolean };
  /** 会议听写区分发言人：阈值与纠正例子（未开启时为 null） */
  speakers?: SpeakerTuningStatus | null;
}

/** 区分发言人的阈值：auto 为按用户的纠正自动调整，fixed 为配置里的固定值（应急） */
export interface SpeakerTuningStatus {
  mode: 'auto' | 'fixed';
  threshold: number;
  default_threshold: number;
  /** 纠正例子：同一个人 / 不同的人 */
  same: number;
  different: number;
  /** 例子少于这个数时用缺省值 */
  min_examples: number;
}

/** 付费墙触发点的名称（plan_limit:<限额键> 由前端按限额名称显示） */
export const PAYWALL_TRIGGERS: Record<string, string> = {
  bean_empty: 'MESH豆不足',
  guest_paid_model: '访客使用付费模型',
};
