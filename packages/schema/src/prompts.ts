/**
 * AI 提示词模板（管理后台“AI 提示词”可改）：缺省文字在服务器 apps/server/src/ai/prompts.ts，
 * 后台改过的存在 pricing_overrides（键 prompt:<key>，值为整段文字），修改记入 pricing_changes。
 * 模板里用 {变量名} 插入运行时的内容（见各项的 vars）；required 里的变量不能删（删了功能会出错）。
 */
export const PROMPT_KEYS = [
  'ppt.outline',
  'ppt.plan',
  'ppt.page.one',
  'ppt.page.two',
  'ppt.page.many',
  'ppt.image.on',
  'ppt.image.off',
  'ppt.illustration',
  'tool.image',
  'tool.video',
  'tool.music',
  'tool.ppt',
] as const;
export type PromptKey = (typeof PROMPT_KEYS)[number];
export const isPromptKey = (v: unknown): v is PromptKey => typeof v === 'string' && (PROMPT_KEYS as readonly string[]).includes(v);

export interface PromptDef {
  group: 'ppt' | 'tool';
  name: string;
  hint: string;
  /** 可用的变量：名称 → 说明 */
  vars: Record<string, string>;
  /** 不能删的变量 */
  required: string[];
}

const PAGES = { pages: '页数' };
export const PROMPT_DEFS: Record<PromptKey, PromptDef> = {
  'ppt.outline': {
    group: 'ppt',
    name: 'PPT 第 1 步：理解需求、生成提纲',
    hint: '按用户原话确定取材范围（全部讨论 / 某位发言者 / 某话题 / 常识），输出纯文字提纲；输出里“范围：”一行会显示在卡片上。用重活模型。',
    vars: { pages: '页数', ask: '用户的原话（发言者：内容）', topic: '对话模型转交时拟的标题', brief: '对话模型转交时的说明', chat: '群聊记录（最近 200 条，没有时为“（没有群聊记录）”）', lang: '输出语言（简体中文 / English）' },
    required: ['ask', 'chat'],
  },
  'ppt.plan': {
    group: 'ppt',
    name: 'PPT 第 2 步：排版大纲（JSON）',
    hint: '按第 1 步的提纲出每页的版式与文字，必须返回 JSON（格式说明不要改动字段名）。{page_rule}、{image_rule} 分别取下面的“页数规则”和“配图规则”。',
    vars: { pages: '页数', topic: '标题', audience: '受众（有时为“ for 某某”，没有为空）', lang: '幻灯片文字的语言（Simplified Chinese / English）', brief: '第 1 步的提纲', page_rule: '页数规则（1 页 / 2 页 / 多页三选一）', image_rule: '配图规则（配图 / 不配图二选一）' },
    required: ['brief', 'page_rule', 'image_rule'],
  },
  'ppt.page.one': { group: 'ppt', name: 'PPT 页数规则：1 页', hint: '1 页为一页纸总结。', vars: PAGES, required: [] },
  'ppt.page.two': { group: 'ppt', name: 'PPT 页数规则：2 页', hint: '封面 + 一页内容。', vars: PAGES, required: [] },
  'ppt.page.many': { group: 'ppt', name: 'PPT 页数规则：3 页及以上', hint: '首页封面、末页结尾。', vars: PAGES, required: [] },
  'ppt.image.on': {
    group: 'ppt',
    name: 'PPT 配图规则：配图',
    hint: '页数超过“获取规则 → PPT 超过多少页才配图”时用：只给封面和结尾页写配图描述（visual），配图按图片引擎按张计费。',
    vars: {},
    required: [],
  },
  'ppt.image.off': { group: 'ppt', name: 'PPT 配图规则：不配图', hint: '页数不超过上述页数时用：不写配图描述。', vars: {}, required: [] },
  'ppt.illustration': {
    group: 'ppt',
    name: 'PPT 配图的画面提示词',
    hint: '交给图片引擎的提示词（封面、结尾页的整页背景图）。',
    vars: { visual: '大纲里该页的配图描述', style: '整套幻灯片的风格', primary: '主色（#RRGGBB）', accent: '强调色（#RRGGBB）' },
    required: ['visual'],
  },
  'tool.image': { group: 'tool', name: '生成图片工具说明', hint: '告诉对话模型什么时候、怎样调用 generate_image（英文效果最稳）。', vars: {}, required: [] },
  'tool.video': { group: 'tool', name: '生成视频工具说明', hint: '告诉对话模型什么时候、怎样调用 generate_video。', vars: {}, required: [] },
  'tool.music': { group: 'tool', name: '生成音乐工具说明', hint: '告诉对话模型什么时候、怎样调用 generate_music。', vars: {}, required: [] },
  'tool.ppt': { group: 'tool', name: '制作 PPT 工具说明', hint: '告诉对话模型什么时候调用 make_ppt（不要反问用户，直接交给第 1 步）。', vars: {}, required: [] },
};

export const PROMPT_MAX = 20_000;

/** 填入变量：{名称} 换成值；没有给值的保持原样 */
export function fillPrompt(tpl: string, vars: Record<string, string | number | undefined>): string {
  return tpl.replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] === undefined ? m : String(vars[k])));
}

/** 模板缺了哪些必需的变量 */
export const missingVars = (key: PromptKey, tpl: string) => PROMPT_DEFS[key].required.filter((v) => !tpl.includes(`{${v}}`));

/** GET /v1/admin/prompts */
export interface AdminPrompts {
  prompts: { key: PromptKey; group: PromptDef['group']; name: string; hint: string; vars: Record<string, string>; default: string; current: string; overridden: boolean }[];
  /** 最近的修改（不含文字内容） */
  log: { key: string; name: string; reason: string; operator: string | null; changed_at: number; reset: boolean }[];
}
