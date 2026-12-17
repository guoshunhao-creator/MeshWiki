/**
 * MESH豆与 Mesh ID（规则说明见 docs/mesh_mesh_id.md）。
 * 获取规则、扩容价格、Mesh ID 号段在这里；套餐每月赠豆在 plans.config.json；各模型 / 语音档的价格在服务器配置。
 */

/** 获取与兑换规则 */
export const BEAN_RULES = {
  /** 新手注册礼 */
  signup: 2,
  /** 好友通过邀请链接注册 */
  inviteSignup: 2,
  /** 被邀请的好友首次有效 @AI */
  inviteFirstAi: 2,
  /** 每位邀请人每天（UTC）最多获得的邀请奖励次数 */
  inviteRewardsPerDay: 5,
  /** 邀请码归因有效期 */
  inviteRefDays: 30,
  /** 会议听写每天免费分钟（按开启听写的人计，北京时间计日） */
  meetingFreeMinutes: 30,
  /** AI 创作免费体验的规格上限：视频秒数、PPT 页数（图片 1 张、音乐 30 秒片段固定） */
  trialVideoSeconds: 5,
  trialPptPages: 5,
  /** PPT 配图：页数超过它时封面和结尾页配图，否则不配图 */
  pptImagePages: 10,
} as const;

/** 价格：X 豆换 N 次（后台按这个设置；实际每次按单价扣豆，见 perUseCents） */
export interface BeanPrice {
  beans: number;
  uses: number;
}

/**
 * MESH豆精确到小数点后 2 位（像元角分），程序里用“分”（1 豆 = 100 分）的整数计算，避免浮点误差。
 * 每次的单价 = X 豆 / N 次，四舍五入到分，最少 1 分：1 豆 / 10 次 → 10 分（0.10 豆），1 豆 / 3 次 → 33 分（0.33 豆）。
 */
export const perUseCents = (p: BeanPrice) => Math.max(1, Math.round((p.beans * 100) / p.uses));
/**
 * 按时长计费（会议听写）：计费单位跟着定价走——价格写成“X 豆 / N 分钟”，N 是 60 的倍数时按小时计（如 1 豆 / 60 分钟 = 1 豆 / 小时），
 * 否则按分钟计（如 1 豆 / 50 分钟 = 0.02 豆 / 分钟）。累计时长换算成单位数后四舍五入（不足半个单位不收，满半个单位收一个单位）。
 */
export const meetingUnitSec = (p: BeanPrice) => (p.uses % 60 === 0 ? 3600 : 60);
/** 累计 seconds 秒应付：单位数（四舍五入）与金额（分）；听写中每次扣“应付 − 已付” */
export function meetingDue(p: BeanPrice, seconds: number): { units: number; cents: number } {
  const unit = meetingUnitSec(p);
  const units = Math.round(seconds / unit);
  return { units, cents: Math.round((units * unit * p.beans * 100) / 60 / p.uses) };
}
/** 分 → 豆 */
export const centsToBeans = (c: number) => Math.round(c) / 100;
/** 豆 → 分 */
export const beansToCents = (b: number) => Math.round(b * 100);
/** 显示豆数：整数不带小数，否则两位小数（0.1 → “0.10”） */
export const fmtBeans = (b: number) => (Number.isInteger(Math.round(b * 100) / 100) ? String(Math.round(b * 100) / 100) : (Math.round(b * 100) / 100).toFixed(2));

/** 有效的价格（正整数）；无效或未设置时为 null（免费） */
export function normalizePrice(v: unknown): BeanPrice | null {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const beans = Number(o.beans);
  const uses = Number(o.uses);
  return Number.isInteger(beans) && beans > 0 && Number.isInteger(uses) && uses > 0 ? { beans, uses } : null;
}

/** 可直接用豆兑换的永久权益 */
export interface BeanShopItem {
  item: string;
  /** 中文名（界面用 t() 翻译） */
  name: string;
  beans: number;
  /** 是否已开放兑换 */
  available: boolean;
}
export const BEAN_SHOP: BeanShopItem[] = [
  { item: 'chat_group_slot', name: '私有群聊槽位 +1', beans: 3, available: true },
  { item: 'storage_gb', name: '知识库存储 +1 GB', beans: 5, available: false },
];

/** AI 声音朗读：每多少字算一次 */
export const TTS_CHARS_PER_USE = 300;

/** 流水原因（中文说明，界面用 t() 翻译） */
export const BEAN_REASONS: Record<string, string> = {
  signup: '新手注册礼',
  invite_signup: '邀请好友注册',
  invite_first_ai: '好友首次 @AI',
  admin: '运营发放',
  use: '使用付费功能',
  refund: '调用失败退回',
  shop: '兑换权益',
  // 旧版：先买“X 豆 / N 次”的次数包，次数用完再扣豆；升级后剩余次数折算成豆退回
  pack: '购买次数包',
  pack_refund: '次数包折算退回',
};

export type BeanBucket = 'own' | 'plan';

export interface BeanLedgerEntry {
  id: string;
  /** 'account' | 'org' */
  wallet: 'account' | 'org';
  bucket: BeanBucket;
  delta: number;
  reason: string;
  /** 关联项目（如 tts:flash25、model:deepseek、chat_group_slot） */
  item: string | null;
  /** 说明（如被邀请人的名字、项目名） */
  note: string | null;
  created_at: number;
}

/** 近期的调价公告（“我的MESH豆”里显示）：from / to 为生效值，价格为 { beans, uses }，免费为 null，其余为数字 */
export interface BeanPriceNotice {
  key: string;
  /** 中文名（界面用 tx() 翻译；模型 / 声音名原样显示） */
  name: string;
  kind: 'price' | 'shop' | 'plan' | 'rule';
  /** 关联的付费项目（price 类） */
  item: string | null;
  from: BeanPrice | number | null;
  to: BeanPrice | number | null;
  /** 对用户是否变得不划算（更贵 / 更少） */
  worse: boolean;
  changed_at: number;
}

/** 调价公告显示多少天 */
export const PRICE_NOTICE_DAYS = 30;

/** 价格表上的一项（付费模型、AI 声音、联网搜索、会议听写） */
export interface BeanPriceItem {
  item: string;
  name: string;
  price: BeanPrice;
  /** AI 创作引擎：功能与音乐类别（按平台顺序排列） */
  tool?: 'image' | 'video' | 'music';
  variant?: 'song' | 'clip';
  /** AI 生成的计价单位：张、秒、首、段（其余按次或分钟） */
  unit?: 'image' | 'second' | 'song' | 'clip' | 'page';
}

/** 按分钟计价的项目（会议听写 meeting:<引擎>，价格的 uses 是分钟数）；其余按次 */
export const perMinuteItem = (item: string | null | undefined) => !!item && (item === 'meeting' || item.startsWith('meeting:'));

/**
 * 付费功能：同一个模型用于不同功能时分别定价（如对话 model:<ID> 与纪要 notes:<ID>），
 * 朗读与会议听写也各自定价，即使当前价格相同。
 */
export type PriceFeature = 'chat' | 'notes' | 'search' | 'tts' | 'meeting' | 'media';
export const PRICE_FEATURES: PriceFeature[] = ['chat', 'notes', 'search', 'tts', 'meeting', 'media'];
/** 扣豆项目所属的功能：model:<ID> 对话、notes:<ID> 纪要、search、tts:<档>、meeting:<引擎>、media:<引擎>（AI 生成图片 / 视频 / 音乐 / PPT） */
export const priceFeatureOf = (item: string): PriceFeature =>
  item.startsWith('notes:') ? 'notes' : item === 'search' ? 'search' : item.startsWith('tts:') ? 'tts' : perMinuteItem(item) ? 'meeting' : item.startsWith('media:') ? 'media' : 'chat';

/** GET /v1/beans */
export interface BeansSummary {
  mesh_id: number | null;
  /** 自有豆 */
  own: number;
  /** 本月套餐豆：赠送总数与剩余 */
  plan: { monthly: number; left: number };
  ledger: BeanLedgerEntry[];
  invite: { invited: number; activated: number; today: number; per_day: number };
  /** 当前生效的获取规则（管理后台可调） */
  rules: BeanRules;
  prices: BeanPriceItem[];
  shop: BeanShopItem[];
  extra_chat_groups: number;
  /** 近 30 天的调价公告（新的在前） */
  notices: BeanPriceNotice[];
  /** AI 生成前确认的阈值（豆；0 为不提醒） */
  confirm_beans: number;
  /** 本月的免费额度与已用（max 为 null 表示不限）；GET /v1/beans 才有 */
  free_usage?: { item: FreeItem; name: string; used: number; max: number | null }[];
  /** AI 创作偏好：每类功能的首选引擎 */
  media_prefs?: Partial<Record<'image' | 'video' | 'music', string>>;
}

// ---------------- Mesh ID ----------------

export const MESH_ID_FIRST = 10_001;
const FIVE_DIGIT_MAX = 99_999;

/** 是否为保留号：1–10000 系统预留；5 位数中含连续 4 个 6 / 8 / 9 的靓号（含 66666 等五连号） */
export function isReservedMeshId(n: number): boolean {
  if (n < MESH_ID_FIRST) return true;
  if (n > FIVE_DIGIT_MAX) return false;
  return /6666|8888|9999/.test(String(n));
}

/** 靓号等级（展示用） */
export function meshIdTier(n: number | null | undefined): 'vvip' | 'vip' | 'system' | null {
  if (!n) return null;
  if (n === 66_666 || n === 88_888 || n === 99_999) return 'vvip';
  if (n < MESH_ID_FIRST) return 'system';
  if (n <= FIVE_DIGIT_MAX && /6666|8888|9999/.test(String(n))) return 'vip';
  return null;
}

/** 大于 after 的第一个可自动分配的编号 */
export function nextMeshId(after: number): number {
  let n = Math.max(after + 1, MESH_ID_FIRST);
  while (isReservedMeshId(n)) n++;
  return n;
}

// ---------------- 管理后台 ----------------

/** 管理后台的用户列表行 */
export interface AdminUserRow {
  id: string;
  email: string;
  display_name: string;
  mesh_id: number | null;
  created_at: number;
  /** 生效的套餐等级 */
  plan: string;
  /** 自有豆余额 */
  own: number;
}

/** 管理后台看到的豆流水（带操作人） */
export interface AdminLedgerEntry extends BeanLedgerEntry {
  /** 管理员调整时的操作人邮箱 */
  operator: string | null;
}

/** 管理员调整一次最多增减的豆数 */
export const ADMIN_BEANS_MAX = 100_000;

// ---------------- 价格与额度（管理后台可调，存数据库，覆盖缺省值） ----------------

/** 可调的获取规则 */
export type BeanRuleKey = 'signup' | 'inviteSignup' | 'inviteFirstAi' | 'inviteRewardsPerDay' | 'meetingFreeMinutes' | 'trialVideoSeconds' | 'trialPptPages' | 'pptImagePages';
export const BEAN_RULE_KEYS: BeanRuleKey[] = ['signup', 'inviteSignup', 'inviteFirstAi', 'inviteRewardsPerDay', 'meetingFreeMinutes', 'trialVideoSeconds', 'trialPptPages', 'pptImagePages'];
export const BEAN_RULE_NAMES: Record<BeanRuleKey, string> = {
  signup: '新手注册礼（豆）',
  inviteSignup: '好友经邀请注册（豆）',
  inviteFirstAi: '好友首次 @AI（豆）',
  inviteRewardsPerDay: '每天最多邀请奖励（次）',
  meetingFreeMinutes: '会议听写每天免费（分钟）',
  trialVideoSeconds: 'AI 视频体验最长（秒）',
  trialPptPages: 'AI PPT 体验最多（页）',
  pptImagePages: 'PPT 超过多少页才配图（封面、结尾页）',
};

// ---------------- 免费额度（统一，后台可调） ----------------

/**
 * 免费额度的项目（每月）：AI 回复、纪要、语音转写分钟按群主 / 组织的套餐计（只针对免费模型）；
 * AI 创作体验（图片 / 视频 / 音乐 / PPT 各几次）按发起人计，组织群取组织与个人中较多的一个。
 * 键 free:<项目>:<personal|enterprise>:<等级>，值为整数或不限（null）；缺省值：前三项来自 plans.config.json，AI 创作体验 FREE 各 1 次、其余 0。
 * 会议听写每天的免费分钟另有按引擎的键 free:meeting:<引擎>。
 */
export type FreeItem = 'ai_reply' | 'notes' | 'voice' | 'media:image' | 'media:video' | 'media:music' | 'media:ppt' | 'actions';
export const FREE_ITEMS: FreeItem[] = ['ai_reply', 'notes', 'voice', 'media:image', 'media:video', 'media:music', 'media:ppt', 'actions'];
export const FREE_ITEM_NAMES: Record<FreeItem, string> = {
  ai_reply: 'AI 回复（次 / 月）',
  notes: '纪要（次 / 月）',
  voice: '语音转写（分钟 / 月）',
  'media:image': 'AI 画图体验（次 / 月）',
  'media:video': 'AI 视频体验（次 / 月）',
  'media:music': 'AI 音乐体验（次 / 月）',
  'media:ppt': 'AI PPT 体验（次 / 月）',
  actions: '日程 / 邮件 / 存纪要（次 / 月）',
};
/** 与套餐限额对应的项目（缺省值取 plans.config.json） */
export const FREE_LIMIT_KEY = { ai_reply: 'aiRepliesPerMonth', notes: 'notesPerMonth', voice: 'voiceMinutesPerMonth' } as const;
/** AI 创作体验的缺省次数：FREE（个人、企业）每月各 1 次 */
export const MEDIA_TRIAL_DEFAULT = (tier: string) => (tier === 'free' ? 1 : 0);
/** MeshOperat 动作（写日程、发邮件、存纪要）每月的缺省次数：动作本身免费，只限次数（null 为不限） */
export const ACTIONS_FREE_DEFAULT = (tier: string): number | null => (tier === 'free' ? 30 : tier === 'pro' ? 300 : null);
export const freeKey = (item: FreeItem, scope: string, tier: string) => `free:${item}:${scope}:${tier}`;
export type BeanRules = Record<BeanRuleKey, number>;

/** 当前生效的价格与额度（GET /v1/pricing，所有人可见） */
export interface PricingInfo {
  prices: BeanPriceItem[];
  rules: BeanRules;
  shop: BeanShopItem[];
  /** 套餐每月赠豆：personal.pro → 30 */
  plan_beans: Record<string, number>;
  /** 各套餐的免费额度：'personal.free' → { ai_reply: 200, 'media:image': 1, … }（null 为不限） */
  free: Record<string, Record<FreeItem, number | null>>;
  /** 会议听写各引擎每天的免费分钟 */
  meeting_free: { id: string; name: string; minutes: number }[];
}

/** 管理后台：一个可调项的缺省值与当前值 */
export interface PricingRow<T> {
  key: string;
  name: string;
  default: T;
  current: T;
  /** 是否被后台改过 */
  overridden: boolean;
  /** 不可改的原因（如缺省模型必须免费） */
  locked?: string;
}

/** GET /v1/admin/pricing */
export interface AdminPricing {
  prices: (PricingRow<BeanPrice | null> & { kind: 'model' | 'notes' | 'tts' | 'search' | 'meeting' | 'media' | 'ppt'; model?: string; unit?: string })[];
  plans: PricingRow<number>[];
  rules: PricingRow<number>[];
  /** 会议听写各引擎的每天免费分钟（键 free:meeting:<引擎>） */
  meeting_free?: PricingRow<number>[];
  shop: (PricingRow<number> & { available: boolean })[];
  /** 免费额度（键 free:<项目>:<scope>:<等级>；current 为 null 表示不限） */
  free?: (PricingRow<number | null> & { item: FreeItem; scope: string; tier: string })[];
  /** AI 创作各功能的引擎顺序（第一个为缺省）与停用 */
  media_order?: { tool: 'image' | 'video' | 'music'; engines: { id: string; name: string; model: string; price: BeanPrice | null; unit: string; off: boolean; variant?: string }[] }[];
  log: { id: string; key: string; from: unknown; to: unknown; reason: string; operator: string | null; changed_at: number }[];
}

/** 个人邀请链接：/chat/i/<Mesh ID>（不拉人进群，注册时奖励规则与群邀请链接相同） */
export const personalInvitePath = (meshId: number) => `/chat/i/${meshId}`;
/** 个人邀请的归因标记（写在邀请 Cookie 里；群邀请码是 12 位字母数字，不会与它混淆） */
export const personalRefCode = (meshId: number) => `mesh-${meshId}`;
/** 解析个人邀请标记，返回 Mesh ID；不是个人邀请返回 null */
export function parsePersonalRef(code: string): number | null {
  const m = /^mesh-(\d{1,9})$/.exec(code);
  return m ? Number(m[1]) : null;
}
