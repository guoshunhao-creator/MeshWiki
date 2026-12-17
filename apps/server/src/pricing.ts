import {
  BEAN_RULE_KEYS,
  BEAN_RULE_NAMES,
  BEAN_RULES,
  BEAN_SHOP,
  FREE_ITEM_NAMES,
  FREE_ITEMS,
  FREE_LIMIT_KEY,
  MEDIA_TRIAL_DEFAULT,
  ACTIONS_FREE_DEFAULT,
  freeKey,
  type FreeItem,
  normalizePrice,
  PRICE_NOTICE_DAYS,
  PLAN_TIERS,
  PLANS,
  type AdminPricing,
  type BeanPrice,
  type BeanPriceNotice,
  type BeanRuleKey,
  type BeanRules,
  type BeanShopItem,
  type PlanScope,
  type PlanTier,
  type PricingInfo,
  isPresetKey,
  normalizePreset,
  presetKeyOf,
  PRESET_KEYS,
  type AdminModelPresets,
  type ModelPreset,
  type PresetKey,
  isPromptKey,
  missingVars,
  PROMPT_DEFS,
  PROMPT_KEYS,
  PROMPT_MAX,
  type AdminPrompts,
  type PromptKey,
} from '@meshwiki/schema';
import { DEFAULT_PROMPTS } from './ai/prompts';
import type { Db } from './db';
import { shareId } from './crypto';
import type { MeetingEngine, PlatformModel, TtsEngine, WebSearch } from './ai/index';
import type { MediaEngine } from './ai/media';

/**
 * MESH豆的价格与额度（管理后台可调）：缺省值来自服务器配置（模型 / 语音档 / 搜索的 price）与内置配置
 * （获取规则、兑换价、套餐赠豆）；后台改过的值存在 pricing_overrides 表里，覆盖缺省值，立即生效。
 * 每次修改记入 pricing_changes（原值、新值、原因、操作人，以及改动前后的生效值，用于给用户显示调价公告）。
 * 已经买到的次数不受调价影响（次数包存的是剩余次数，调价只影响下一次买包）。
 *
 * 键：price:model:<ID>（@AI 对话）、price:notes:<ID>（用该模型生成纪要）、price:tts:<ID>、price:search、price:meeting:<引擎>（X 豆 / N 分钟）、
 * price:media:ppt（PPT 每页，配图另按图片引擎计）、prompt:<key>（AI 提示词模板，整段文字）、
 * free:meeting:<引擎>（该引擎每天免费分钟；缺省为配置的 freeMinutes，没填时沿用获取规则 meetingFreeMinutes）、plan:<personal|enterprise>:<tier>、rule:<规则>、shop:<权益>。
 * 价格的值为 { beans, uses }，改为免费存 { free: true }。
 */
export interface PricingSources {
  models: PlatformModel[];
  defaultModelId: string | null;
  tts: TtsEngine[];
  search: WebSearch | null;
  /** 会议听写的引擎（价格按分钟） */
  meeting?: MeetingEngine[];
  /** 多模态生成引擎（价格按张 / 秒 / 首 / 段） */
  media?: MediaEngine[];
  /** 各档套餐模型组合的缺省值（meshwiki.models.json，或按 ai.defaultModel 推出） */
  presets?: Record<PresetKey, ModelPreset>;
  /** 会议听写是否开启（后台“模型组合”是否显示校对模型） */
  meetingOn?: boolean;
  /** PPT 每页的缺省价格（配置 ai.media.pptPrice）；undefined 为没有 PPT 功能，null 为免费 */
  pptPrice?: BeanPrice | null;
}

const MAX_BEANS = 10_000;
/** 多模态价格项的名称前缀（单位：图片按张、视频按秒、音乐按首或段） */
const MEDIA_NAMES = { image: '生成图片', video: '生成视频（每秒）', music: '生成音乐' } as const;
const MAX_USES = 100_000;
const AVAILABLE_PLANS = (Object.keys(PLANS) as PlanScope[]).flatMap((scope) => PLAN_TIERS.filter((tier) => PLANS[scope][tier].available).map((tier) => ({ scope, tier })));
/** plans.config.json 里每月次数的原始值（免费额度的缺省值；后台覆盖后写回 PLANS 的 limits，套餐检查直接读它） */
const PLAN_FREE_DEFAULTS = Object.fromEntries(
  (Object.keys(PLANS) as PlanScope[]).flatMap((scope) => PLAN_TIERS.map((tier) => [`${scope}.${tier}`, { ...PLANS[scope][tier].limits }])),
) as Record<string, (typeof PLANS)['personal']['free']['limits']>;
const MEDIA_TOOLS_ORDERED = ['image', 'video', 'music'] as const;
const PPT_KEY = 'price:media:ppt';
const FREE_KEY_RE = /^free:(ai_reply|notes|voice|actions|media:(?:image|video|music|ppt)):(personal|enterprise):(\w+)$/;

export function pricingService(db: Db, now: () => number, src: PricingSources) {
  // 缺省值：配置文件里的价格（启动时记下，后台改动不影响它们）
  const defaults = new Map<string, BeanPrice | null>();
  for (const m of src.models) defaults.set(`price:model:${m.id}`, m.price ?? null);
  for (const m of src.models) defaults.set(`price:notes:${m.id}`, (m.notesPrice === undefined ? m.price : m.notesPrice) ?? null);
  for (const e of src.tts) defaults.set(`price:tts:${e.id}`, e.price ?? null);
  if (src.search) defaults.set('price:search', src.search.price ?? null);
  for (const e of src.meeting ?? []) defaults.set(`price:meeting:${e.id}`, e.price ?? null);
  for (const e of src.media ?? []) defaults.set(`price:media:${e.id}`, e.price ?? null);
  if (src.pptPrice !== undefined) defaults.set(PPT_KEY, src.pptPrice);
  let overrides = new Map<string, unknown>();

  const priceOverride = (key: string): BeanPrice | null | undefined => {
    if (!overrides.has(key)) return undefined;
    const v = overrides.get(key) as { free?: boolean } | undefined;
    return v?.free ? null : normalizePrice(v);
  };
  const priceOf = (key: string) => {
    const o = priceOverride(key);
    return o === undefined ? (defaults.get(key) ?? null) : o;
  };
  const numOf = (key: string, def: number) => {
    const v = overrides.get(key);
    return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : def;
  };

  /** 听写引擎每天免费分钟的缺省值：配置里的，没填时为获取规则里的会议听写免费分钟 */
  const freeDefault = (e: MeetingEngine) => e.freeDefault ?? rules().meetingFreeMinutes;
  const meetingFree = (e: MeetingEngine) => numOf(`free:meeting:${e.id}`, freeDefault(e));

  /** 免费额度：后台覆盖（数字，或 { unlimited: true } 为不限），否则为缺省值 */
  const freeItemDefault = (item: FreeItem, scope: PlanScope, tier: PlanTier): number | null =>
    item in FREE_LIMIT_KEY ? (PLAN_FREE_DEFAULTS[`${scope}.${tier}`]?.[FREE_LIMIT_KEY[item as keyof typeof FREE_LIMIT_KEY]] ?? null) : item === 'actions' ? ACTIONS_FREE_DEFAULT(tier) : MEDIA_TRIAL_DEFAULT(tier);
  function freeOf(item: FreeItem, scope: PlanScope, tier: PlanTier): number | null {
    const k = freeKey(item, scope, tier);
    if (!overrides.has(k)) return freeItemDefault(item, scope, tier);
    const v = overrides.get(k);
    return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : (v as { unlimited?: boolean })?.unlimited ? null : freeItemDefault(item, scope, tier);
  }

  /** 模型组合：只保留配置里还有的模型；对话列表为空时用平台缺省模型 */
  const modelIds = () => new Set(src.models.map((m) => m.id));
  function cleanPreset(p: ModelPreset): ModelPreset {
    const has = modelIds();
    const chat = p.chat.filter((id) => has.has(id));
    const def = src.defaultModelId && has.has(src.defaultModelId) ? src.defaultModelId : src.models[0]?.id;
    return {
      chat: chat.length ? chat : def ? [def] : [],
      plan: p.plan && has.has(p.plan) ? p.plan : null,
      vision: p.vision.filter((id) => has.has(id)),
      polish: p.polish && has.has(p.polish) ? p.polish : null,
      allowed: p.allowed.filter((id) => has.has(id)),
    };
  }
  const presetDefault = (key: PresetKey): ModelPreset => cleanPreset(src.presets?.[key] ?? normalizePreset({}));
  const presetOfKey = (key: PresetKey): ModelPreset => (overrides.has(`models:${key}`) ? cleanPreset(normalizePreset(overrides.get(`models:${key}`))) : presetDefault(key));
  /** 某档套餐的模型组合（后台覆盖，否则为缺省值） */
  const modelPreset = (scope: PlanScope, tier: PlanTier): ModelPreset => presetOfKey(presetKeyOf(scope, tier));
  const presetLabel = (key: PresetKey) => {
    const [scope, tier] = key.split(':') as [PlanScope, PlanTier];
    return PLANS[scope][tier]?.label ?? key;
  };
  function modelPresetsView(): AdminModelPresets {
    return {
      models: src.models.map((m) => ({ id: m.id, name: m.name, model: m.llm.model, price: m.price ?? null, vision: m.llm.vision !== false })),
      presets: PRESET_KEYS.map((key) => {
        const [scope, tier] = key.split(':') as [PlanScope, PlanTier];
        return { key, label: presetLabel(key), available: !!PLANS[scope][tier]?.available, current: presetOfKey(key), default: presetDefault(key), overridden: overrides.has(`models:${key}`) };
      }),
      meeting: !!src.meetingOn,
    };
  }

  /** AI 创作某项功能的引擎：按后台排序（没排到的按配置顺序接在后面），去掉停用的 */
  function mediaEngines(tool: 'image' | 'video' | 'music'): MediaEngine[] {
    const all = (src.media ?? []).filter((e) => e.tool === tool);
    const order = overrides.get(`order:media:${tool}`);
    const ids = Array.isArray(order) ? (order as string[]) : [];
    const sorted = [...ids.map((id) => all.find((e) => e.id === id)).filter((e): e is MediaEngine => !!e), ...all.filter((e) => !ids.includes(e.id))];
    return sorted.filter((e) => overrides.get(`off:media:${e.id}`) !== true);
  }

  /** PPT 每页的价格（null 为免费） */
  const pptPrice = (): BeanPrice | null => priceOf(PPT_KEY);

  /** AI 提示词模板：后台改过的，否则为缺省文字 */
  const prompt = (key: PromptKey): string => {
    const v = overrides.get(`prompt:${key}`);
    return typeof v === 'string' && v.trim() ? v : DEFAULT_PROMPTS[key];
  };
  async function promptsView(): Promise<AdminPrompts> {
    const log = (
      await db.query<{ key: string; name: string | null; to_value: unknown; reason: string; operator: string | null; changed_at: string }>(
        `SELECT c.key, c.name, c.to_value, c.reason, a.email AS operator, c.changed_at FROM pricing_changes c LEFT JOIN accounts a ON a.id = c.changed_by WHERE c.key LIKE 'prompt:%' ORDER BY c.changed_at DESC, c.seq DESC LIMIT 30`,
      )
    ).rows.map((r) => ({ key: r.key.slice(7), name: r.name ?? nameOf(r.key), reason: r.reason, operator: r.operator, changed_at: Number(r.changed_at), reset: r.to_value === 'default' }));
    return {
      prompts: PROMPT_KEYS.map((key) => ({ key, group: PROMPT_DEFS[key].group, name: PROMPT_DEFS[key].name, hint: PROMPT_DEFS[key].hint, vars: PROMPT_DEFS[key].vars, default: DEFAULT_PROMPTS[key], current: prompt(key), overridden: overrides.has(`prompt:${key}`) })),
      log,
    };
  }

  /** 把当前价格写回各模型 / 语音档 / 搜索（扣豆的地方直接读它们的 price） */
  function apply() {
    // 每月 AI 回复、纪要、语音转写的免费额度写回套餐限额（套餐检查直接读 PLANS）
    for (const { scope, tier } of AVAILABLE_PLANS)
      for (const item of ['ai_reply', 'notes', 'voice'] as const) PLANS[scope][tier].limits[FREE_LIMIT_KEY[item]] = freeOf(item, scope, tier);
    for (const m of src.models) m.price = priceOf(`price:model:${m.id}`);
    for (const m of src.models) m.notesPrice = priceOf(`price:notes:${m.id}`);
    for (const e of src.tts) e.price = priceOf(`price:tts:${e.id}`);
    if (src.search) src.search.price = priceOf('price:search');
    for (const e of src.meeting ?? []) e.price = priceOf(`price:meeting:${e.id}`);
    for (const e of src.meeting ?? []) e.freeMinutes = meetingFree(e);
    for (const e of src.media ?? []) e.price = priceOf(`price:media:${e.id}`);
  }

  async function load() {
    overrides = new Map((await db.query<{ key: string; value: unknown }>(`SELECT key, value FROM pricing_overrides`)).rows.map((r) => [r.key, r.value]));
    apply();
  }

  const planDefault = (scope: PlanScope, tier: PlanTier) => PLANS[scope][tier].limits?.beansPerMonth ?? 0;
  const planBeans = (scope: PlanScope, tier: PlanTier) => numOf(`plan:${scope}:${tier}`, planDefault(scope, tier));
  const rules = (): BeanRules => Object.fromEntries(BEAN_RULE_KEYS.map((k) => [k, numOf(`rule:${k}`, BEAN_RULES[k])])) as BeanRules;
  const shop = (): BeanShopItem[] => BEAN_SHOP.map((s) => ({ ...s, beans: Math.max(1, numOf(`shop:${s.item}`, s.beans)) }));

  /** 某一项当前的生效值（价格为 { beans, uses } 或 null 免费；其余为数字） */
  function effOf(key: string): BeanPrice | number | null {
    if (key.startsWith('price:')) return priceOf(key);
    const plan = /^plan:(personal|enterprise):(\w+)$/.exec(key);
    if (plan) return planBeans(plan[1] as PlanScope, plan[2] as PlanTier);
    if (key.startsWith('rule:')) return rules()[key.slice(5) as BeanRuleKey] ?? null;
    if (key.startsWith('shop:')) return shop().find((s) => s.item === key.slice(5))?.beans ?? null;
    if (key.startsWith('free:meeting:')) {
      const e = src.meeting?.find((x) => `free:meeting:${x.id}` === key);
      return e ? meetingFree(e) : null;
    }
    const fr = FREE_KEY_RE.exec(key);
    if (fr) return freeOf(fr[1] as FreeItem, fr[2] as PlanScope, fr[3] as PlanTier);
    return null;
  }
  /** 某一项的名称（模型 / 声音为配置里的名字；套餐为套餐名；规则与权益为中文名） */
  function nameOf(key: string): string {
    if (key.startsWith('price:model:')) return src.models.find((m) => `price:model:${m.id}` === key)?.name ?? key;
    if (key.startsWith('price:notes:')) return `纪要 · ${src.models.find((m) => `price:notes:${m.id}` === key)?.name ?? key.slice(12)}`;
    if (key.startsWith('price:tts:')) return src.tts.find((e) => `price:tts:${e.id}` === key)?.name ?? key;
    if (key === 'price:search') return '联网搜索';
    if (key === PPT_KEY) return 'PPT（每页）';
    if (key.startsWith('price:meeting:')) return `会议听写 · ${src.meeting?.find((e) => `price:meeting:${e.id}` === key)?.name ?? key.slice(14)}`;
    if (key.startsWith('price:media:')) return `${MEDIA_NAMES[src.media?.find((e) => `price:media:${e.id}` === key)?.tool ?? 'image']} · ${src.media?.find((e) => `price:media:${e.id}` === key)?.name ?? key.slice(12)}`;
    const plan = /^plan:(personal|enterprise):(\w+)$/.exec(key);
    if (plan) return PLANS[plan[1] as PlanScope][plan[2] as PlanTier]?.label ?? key;
    if (key.startsWith('rule:')) return BEAN_RULE_NAMES[key.slice(5) as BeanRuleKey] ?? key;
    if (key.startsWith('shop:')) return BEAN_SHOP.find((s) => s.item === key.slice(5))?.name ?? key;
    if (key.startsWith('free:meeting:')) return `会议听写每天免费 · ${src.meeting?.find((e) => `free:meeting:${e.id}` === key)?.name ?? key.slice(13)}`;
    const fr = FREE_KEY_RE.exec(key);
    if (fr) return `${FREE_ITEM_NAMES[fr[1] as FreeItem]} · ${PLANS[fr[2] as PlanScope][fr[3] as PlanTier]?.label ?? fr[3]}`;
    const om = /^order:media:(\w+)$/.exec(key);
    if (om) return `AI 创作引擎顺序 · ${MEDIA_NAMES[om[1] as keyof typeof MEDIA_NAMES] ?? om[1]}`;
    const off = /^off:media:(.+)$/.exec(key);
    if (off) return `停用引擎 · ${src.media?.find((e) => e.id === off[1])?.name ?? off[1]}`;
    const mp = /^models:(.+)$/.exec(key);
    if (mp && isPresetKey(mp[1])) return `模型组合 · ${presetLabel(mp[1])}`;
    const pr = /^prompt:(.+)$/.exec(key);
    if (pr && isPromptKey(pr[1])) return `AI 提示词 · ${PROMPT_DEFS[pr[1]].name}`;
    return key;
  }

  /**
   * 近期的调价公告：同一项多次修改合并为“最早的原值 → 最新的值”，改回原样的不显示；
   * 套餐赠豆只显示用户自己的个人套餐，已下线的项目不显示。
   */
  async function notices(personalTier: string | null): Promise<BeanPriceNotice[]> {
    const rows = (
      await db.query<{ key: string; name: string | null; from_eff: unknown; to_eff: unknown; changed_at: string; seq: string }>(
        `SELECT key, name, from_eff, to_eff, changed_at, seq FROM pricing_changes WHERE changed_at >= $1 AND to_eff IS NOT NULL ORDER BY changed_at, seq`,
        [now() - PRICE_NOTICE_DAYS * 86_400_000],
      )
    ).rows;
    const merged = new Map<string, { name: string; from: unknown; to: unknown; at: number; seq: number }>();
    for (const r of rows) {
      const m = merged.get(r.key);
      const to = (r.to_eff as { v?: unknown }).v ?? null;
      if (m) Object.assign(m, { to, at: Number(r.changed_at), seq: Number(r.seq) });
      else merged.set(r.key, { name: r.name ?? nameOf(r.key), from: (r.from_eff as { v?: unknown } | null)?.v ?? null, to, at: Number(r.changed_at), seq: Number(r.seq) });
    }
    const ratio = (v: unknown) => (v && typeof v === 'object' ? (v as BeanPrice).beans / (v as BeanPrice).uses : 0);
    const out: (BeanPriceNotice & { seq: number })[] = [];
    for (const [key, m] of merged) {
      if (JSON.stringify(m.from) === JSON.stringify(m.to)) continue;
      // 听写引擎的免费分钟按“规则”类公告显示（变少为不利）
      if (key.startsWith('order:') || key.startsWith('off:') || key.startsWith('models:') || key.startsWith('prompt:')) continue;
      const kind = (key.startsWith('free:') ? 'rule' : key.split(':')[0]) as BeanPriceNotice['kind'];
      // 免费额度：会议听写的、以及用户自己个人套餐的
      if (key.startsWith('free:') && !src.meeting?.some((e) => `free:meeting:${e.id}` === key) && !(FREE_KEY_RE.test(key) && key.endsWith(`:personal:${personalTier}`))) continue;
      if (kind === 'price' && !defaults.has(key)) continue;
      if (kind === 'plan' && key !== `plan:personal:${personalTier}`) continue;
      const worse = kind === 'price' ? ratio(m.to) > ratio(m.from) : kind === 'shop' ? Number(m.to) > Number(m.from) : Number(m.to) < Number(m.from);
      out.push({ key, name: m.name, kind, item: kind === 'price' ? key.slice(6) : null, from: m.from as BeanPriceNotice['from'], to: m.to as BeanPriceNotice['to'], worse, changed_at: m.at, seq: m.seq });
    }
    // 新的在前（同一时间按写入顺序倒排）
    return out.sort((a, b) => b.changed_at - a.changed_at || b.seq - a.seq).map(({ seq: _, ...n }) => n);
  }

  function publicView(): PricingInfo {
    return {
      prices: [
        ...src.models.filter((m) => m.price).map((m) => ({ item: `model:${m.id}`, name: m.name, price: m.price! })),
        ...src.models.filter((m) => m.notesPrice).map((m) => ({ item: `notes:${m.id}`, name: `纪要 · ${m.name}`, price: m.notesPrice! })),
        ...src.tts.filter((e) => e.price).map((e) => ({ item: `tts:${e.id}`, name: e.name, price: e.price! })),
        ...(src.search?.price ? [{ item: 'search', name: '联网搜索', price: src.search.price }] : []),
        ...(src.meeting ?? []).filter((e) => e.price).map((e) => ({ item: `meeting:${e.id}`, name: `会议听写 · ${e.name}`, price: e.price! })),
        ...MEDIA_TOOLS_ORDERED.flatMap((tool) => mediaEngines(tool)).filter((e) => e.price).map((e) => ({ item: `media:${e.id}`, name: `${MEDIA_NAMES[e.tool]} · ${e.name}`, price: e.price!, unit: e.unit, tool: e.tool, variant: e.variant })),
        ...(defaults.has(PPT_KEY) && pptPrice() ? [{ item: 'media:ppt', name: 'PPT（每页）', price: pptPrice()!, unit: 'page' as const }] : []),
      ],
      rules: rules(),
      shop: shop(),
      plan_beans: Object.fromEntries(AVAILABLE_PLANS.map(({ scope, tier }) => [`${scope}.${tier}`, planBeans(scope, tier)])),
      free: Object.fromEntries(AVAILABLE_PLANS.map(({ scope, tier }) => [`${scope}.${tier}`, Object.fromEntries(FREE_ITEMS.map((item) => [item, freeOf(item, scope, tier)])) as Record<FreeItem, number | null>])),
      meeting_free: (src.meeting ?? []).map((e) => ({ id: e.id, name: e.name, minutes: meetingFree(e) })),
    };
  }

  async function adminView(): Promise<AdminPricing> {
    const row = <T,>(key: string, name: string, def: T, cur: T) => ({ key, name, default: def, current: cur, overridden: overrides.has(key) });
    const log = (
      await db.query<{ id: string; key: string; from_value: unknown; to_value: unknown; reason: string; operator: string | null; changed_at: string }>(
        `SELECT c.*, a.email AS operator FROM pricing_changes c LEFT JOIN accounts a ON a.id = c.changed_by WHERE c.key NOT LIKE 'prompt:%' ORDER BY c.changed_at DESC, c.seq DESC LIMIT 50`,
      )
    ).rows.map((r) => ({ id: r.id, key: r.key, from: r.from_value, to: r.to_value, reason: r.reason, operator: r.operator, changed_at: Number(r.changed_at) }));
    return {
      prices: [
        ...src.models.map((m) => ({
          ...row(`price:model:${m.id}`, m.name, defaults.get(`price:model:${m.id}`) ?? null, m.price ?? null),
          kind: 'model' as const,
          model: m.llm.model,
          ...(m.id === src.defaultModelId ? { locked: '缺省模型必须免费' } : {}),
        })),
        ...src.models.map((m) => ({
          ...row(`price:notes:${m.id}`, m.name, defaults.get(`price:notes:${m.id}`) ?? null, m.notesPrice ?? null),
          kind: 'notes' as const,
          model: m.llm.model,
          ...(m.id === src.defaultModelId ? { locked: '缺省模型必须免费' } : {}),
        })),
        ...src.tts.map((e) => ({ ...row(`price:tts:${e.id}`, e.name, defaults.get(`price:tts:${e.id}`) ?? null, e.price ?? null), kind: 'tts' as const, model: e.provider.model })),
        ...(src.search ? [{ ...row('price:search', '联网搜索', defaults.get('price:search') ?? null, src.search.price ?? null), kind: 'search' as const }] : []),
        ...(src.meeting ?? []).map((e) => ({ ...row(`price:meeting:${e.id}`, e.name, defaults.get(`price:meeting:${e.id}`) ?? null, e.price ?? null), kind: 'meeting' as const, model: e.model })),
        ...(defaults.has(PPT_KEY) ? [{ ...row(PPT_KEY, 'PPT（每页）', defaults.get(PPT_KEY) ?? null, pptPrice()), kind: 'ppt' as const, unit: 'page' }] : []),
        ...(src.media ?? []).map((e) => ({ ...row(`price:media:${e.id}`, `${MEDIA_NAMES[e.tool]} · ${e.name}`, defaults.get(`price:media:${e.id}`) ?? null, e.price ?? null), kind: 'media' as const, model: e.model, unit: e.unit })),
      ],
      plans: AVAILABLE_PLANS.map(({ scope, tier }) => row(`plan:${scope}:${tier}`, PLANS[scope][tier].label, planDefault(scope, tier), planBeans(scope, tier))),
      rules: BEAN_RULE_KEYS.map((k) => row(`rule:${k}`, BEAN_RULE_NAMES[k], BEAN_RULES[k], rules()[k])),
      meeting_free: (src.meeting ?? []).map((e) => row(`free:meeting:${e.id}`, e.name, freeDefault(e), meetingFree(e))),
      shop: BEAN_SHOP.map((s) => ({ ...row(`shop:${s.item}`, s.name, s.beans, shop().find((x) => x.item === s.item)!.beans), available: s.available })),
      free: AVAILABLE_PLANS.flatMap(({ scope, tier }) => FREE_ITEMS.map((item) => ({ ...row(freeKey(item, scope, tier), FREE_ITEM_NAMES[item], freeItemDefault(item, scope, tier), freeOf(item, scope, tier)), item, scope, tier }))),
      media_order: MEDIA_TOOLS_ORDERED.map((tool) => {
        const on = mediaEngines(tool);
        const off = (src.media ?? []).filter((e) => e.tool === tool && !on.includes(e));
        return { tool, engines: [...on, ...off].map((e) => ({ id: e.id, name: e.name, model: e.model, price: e.price ?? null, unit: e.unit, off: off.includes(e), ...(e.variant ? { variant: e.variant } : {}) })) };
      }).filter((g) => g.engines.length),
      log,
    };
  }

  /** 校验一项修改；value 为 'default' 表示恢复缺省 */
  function check(key: string, value: unknown): { ok: true; store: unknown } | { ok: false; error: string } {
    if (value === 'default') return { ok: true, store: undefined };
    if (key.startsWith('price:')) {
      const known = defaults.has(key);
      if (!known) return { ok: false, error: `未知的项目：${key}` };
      if (key === `price:model:${src.defaultModelId}` || key === `price:notes:${src.defaultModelId}`) {
        if (value === null || (value as { free?: boolean })?.free) return { ok: true, store: { free: true } };
        return { ok: false, error: '缺省模型必须免费（豆不够时付费模型会降级到它）' };
      }
      if (value === null || (value as { free?: boolean })?.free) return { ok: true, store: { free: true } };
      const p = normalizePrice(value);
      if (!p || p.beans > MAX_BEANS || p.uses > MAX_USES) return { ok: false, error: `价格应为正整数：1–${MAX_BEANS} 豆 / 1–${MAX_USES} ${key.startsWith('price:meeting:') ? '分钟' : '次'}` };
      return { ok: true, store: p };
    }
    const n = Number(value);
    const plan = /^plan:(personal|enterprise):(\w+)$/.exec(key);
    if (plan) {
      if (!AVAILABLE_PLANS.some((p) => p.scope === plan[1] && p.tier === plan[2])) return { ok: false, error: `未知的套餐：${key}` };
      return Number.isInteger(n) && n >= 0 && n <= 1_000_000 ? { ok: true, store: n } : { ok: false, error: '套餐赠豆应为 0–1000000 的整数' };
    }
    const rule = /^rule:(\w+)$/.exec(key);
    if (rule) {
      if (!BEAN_RULE_KEYS.includes(rule[1] as BeanRuleKey)) return { ok: false, error: `未知的规则：${key}` };
      return Number.isInteger(n) && n >= 0 && n <= 1000 ? { ok: true, store: n } : { ok: false, error: '规则数值应为 0–1000 的整数' };
    }
    const fm = /^free:meeting:(.+)$/.exec(key);
    if (fm) {
      if (!src.meeting?.some((e) => e.id === fm[1])) return { ok: false, error: `未知的听写引擎：${key}` };
      return Number.isInteger(n) && n >= 0 && n <= 1440 ? { ok: true, store: n } : { ok: false, error: '每天免费分钟应为 0–1440 的整数' };
    }
    const fr = FREE_KEY_RE.exec(key);
    if (fr) {
      if (!AVAILABLE_PLANS.some((p) => p.scope === fr[2] && p.tier === fr[3])) return { ok: false, error: `未知的套餐：${key}` };
      if (value === null || (value as { unlimited?: boolean })?.unlimited) return fr[1]!.startsWith('media:') ? { ok: false, error: 'AI 创作体验次数不能不限' } : { ok: true, store: { unlimited: true } };
      return Number.isInteger(n) && n >= 0 && n <= 1_000_000 ? { ok: true, store: n } : { ok: false, error: '免费额度应为 0–1000000 的整数' };
    }
    const om = /^order:media:(image|video|music)$/.exec(key);
    if (om) {
      const ids = (src.media ?? []).filter((e) => e.tool === om[1]).map((e) => e.id);
      if (!Array.isArray(value) || new Set(value).size !== value.length || !value.every((v) => ids.includes(v as string))) return { ok: false, error: '引擎顺序不正确' };
      return { ok: true, store: value };
    }
    const off = /^off:media:(.+)$/.exec(key);
    if (off) {
      if (!src.media?.some((e) => e.id === off[1])) return { ok: false, error: `未知的引擎：${key}` };
      return value === true ? { ok: true, store: true } : { ok: true, store: undefined };
    }
    const mp = /^models:(.+)$/.exec(key);
    if (mp) {
      if (!isPresetKey(mp[1])) return { ok: false, error: `未知的套餐：${key}` };
      const p = normalizePreset(value);
      const has = modelIds();
      const bad = [...p.chat, ...p.vision, ...p.allowed, ...(p.plan ? [p.plan] : []), ...(p.polish ? [p.polish] : [])].find((id) => !has.has(id));
      if (bad) return { ok: false, error: `没有这个模型：${bad}` };
      if (!p.chat.length) return { ok: false, error: '至少要有一个对话模型' };
      if (p.allowed.length && !p.allowed.includes(p.chat[0]!)) return { ok: false, error: '缺省对话模型要在可选范围里' };
      return { ok: true, store: p };
    }
    const pr = /^prompt:(.+)$/.exec(key);
    if (pr) {
      if (!isPromptKey(pr[1])) return { ok: false, error: `未知的项目：${key}` };
      if (typeof value !== 'string' || !value.trim() || value.length > PROMPT_MAX) return { ok: false, error: '提示词不能为空，最多 20000 字' };
      const miss = missingVars(pr[1], value);
      if (miss.length) return { ok: false, error: `模板缺少变量：${miss.map((v) => `{${v}}`).join('、')}` };
      return { ok: true, store: value };
    }
    const sh = /^shop:(\w+)$/.exec(key);
    if (sh) {
      if (!BEAN_SHOP.some((s) => s.item === sh[1])) return { ok: false, error: `未知的权益：${key}` };
      return Number.isInteger(n) && n >= 1 && n <= MAX_BEANS ? { ok: true, store: n } : { ok: false, error: `兑换价应为 1–${MAX_BEANS} 的整数` };
    }
    return { ok: false, error: `未知的项目：${key}` };
  }

  /** 批量修改（全部校验通过才写入）；返回改动的项数 */
  async function update(changes: Record<string, unknown>, reason: string, operatorId: string): Promise<{ ok: true; changed: number } | { ok: false; error: string }> {
    const plan: { key: string; store: unknown }[] = [];
    for (const [key, value] of Object.entries(changes)) {
      const r = check(key, value);
      if (!r.ok) return r;
      const before = overrides.get(key);
      if (JSON.stringify(before) === JSON.stringify(r.store)) continue;
      plan.push({ key, store: r.store });
    }
    // 改动前的生效值（写入后重新加载，再取改动后的生效值）
    const before = plan.map(({ key }) => ({ override: overrides.has(key) ? overrides.get(key) : null, eff: effOf(key) }));
    for (const { key, store } of plan) {
      if (store === undefined) await db.query(`DELETE FROM pricing_overrides WHERE key = $1`, [key]);
      else
        await db.query(
          `INSERT INTO pricing_overrides (key, value, updated_by, updated_at) VALUES ($1, $2::jsonb, $3, $4)
           ON CONFLICT (key) DO UPDATE SET value = $2::jsonb, updated_by = $3, updated_at = $4`,
          [key, JSON.stringify(store), operatorId, now()],
        );
    }
    if (plan.length) await load();
    for (const [i, { key, store }] of plan.entries()) {
      await db.query(
        `INSERT INTO pricing_changes (id, key, from_value, to_value, reason, changed_by, changed_at, name, from_eff, to_eff) VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7, $8, $9::jsonb, $10::jsonb)`,
        [
          shareId(16),
          key,
          JSON.stringify(before[i]!.override ?? null),
          JSON.stringify(store ?? 'default'),
          reason,
          operatorId,
          now(),
          nameOf(key),
          // 包一层 { v }：null（免费）也能和“没有记录”区分开
          JSON.stringify({ v: before[i]!.eff }),
          JSON.stringify({ v: effOf(key) }),
        ],
      );
    }
    return { ok: true, changed: plan.length };
  }

  return { load, apply, rules, shop, planBeans, publicView, adminView, update, notices, freeOf, mediaEngines, modelPreset, modelPresetsView, pptPrice, prompt, promptsView };
}

export type PricingService = ReturnType<typeof pricingService>;
