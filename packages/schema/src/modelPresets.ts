import { PLAN_TIERS, type PlanScope, type PlanTier } from './plans';

/**
 * 按套餐的“模型组合”：每档套餐用哪些平台模型、按什么顺序。
 * - 缺省值在服务器的 meshwiki.models.json（不入库，模板 meshwiki.models.example.json），引用 meshwiki.config.json 里 ai.models 的 id；
 * - 管理后台“模型组合”可以覆盖（存在 pricing_overrides，键 models:<scope>:<tier>），覆盖后以后台为准；
 * - 群按所属套餐取组合（组织群按组织套餐，个人群按群主的个人套餐）；群主在群设置里选的模型优先，但只能在本档允许的范围内选。
 */
export interface ModelPreset {
  /** 对话（@AI 的回答与工具调度）：第一个为缺省，其余为限流或出错时依次换用的备用（备用只用免费模型） */
  chat: string[];
  /** 重活：PPT 的提纲与大纲、纪要（群里纪要模型为“平台默认”时）；不填为对话缺省模型 */
  plan: string | null;
  /** 识图（对话模型看不到图片时把图片转成文字）：按顺序尝试；空为平台的识图顺序 */
  vision: string[];
  /** 会议听写的 AI 校对；不填为配置 ai.asr.meeting.polish.model */
  polish: string | null;
  /** 群主可以选的平台模型；空为全部 */
  allowed: string[];
}

/** 可以单独配置组合的套餐档位 */
export const PRESET_KEYS = ['personal:free', 'personal:pro', 'enterprise:free', 'enterprise:pro', 'enterprise:ultra'] as const;
export type PresetKey = (typeof PRESET_KEYS)[number];
export const isPresetKey = (v: unknown): v is PresetKey => typeof v === 'string' && (PRESET_KEYS as readonly string[]).includes(v);

/** 某档套餐用哪套组合：没有单独配置的档位用同一范围里低一档的（如个人 ULTRA 用个人 PRO） */
export function presetKeyOf(scope: PlanScope, tier: PlanTier): PresetKey {
  for (let i = PLAN_TIERS.indexOf(tier); i >= 0; i--) {
    const k = `${scope}:${PLAN_TIERS[i]}`;
    if (isPresetKey(k)) return k;
  }
  return scope === 'enterprise' ? 'enterprise:free' : 'personal:free';
}

const ID_RE = /^[A-Za-z0-9][\w.-]{0,63}$/;
const ids = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && ID_RE.test(x)))] : []);
const one = (v: unknown): string | null => (typeof v === 'string' && ID_RE.test(v) ? v : null);

/** 整理成合法的组合（不检查模型是否存在） */
export function normalizePreset(v: unknown): ModelPreset {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  return { chat: ids(o.chat), plan: one(o.plan), vision: ids(o.vision), polish: one(o.polish), allowed: ids(o.allowed) };
}

/** 后台“模型组合”页的数据 */
export interface AdminModelPresets {
  /** 平台模型（服务器配置）：价格为对话单价，null 为免费 */
  models: { id: string; name: string; model: string; price: { beans: number; uses: number } | null; vision: boolean }[];
  presets: { key: PresetKey; label: string; available: boolean; current: ModelPreset; default: ModelPreset; overridden: boolean }[];
  /** 会议听写是否开启（关闭时不显示校对模型） */
  meeting: boolean;
}
