import type { BeanPrice } from './beans';
/**
 * 用户自备的大模型（BYOK）：用户在账号页添加模型与 API Key，群主在 MeshChat 群设置中选择该群使用的模型。
 * 所有服务商都走 OpenAI 兼容的 /chat/completions 接口；预设只是帮用户填好地址与常用模型名，模型名可以自由填写。
 * 用自备模型产生的 AI 回复与纪要不计入套餐的每月次数（费用由用户自己的 Key 承担）。
 */
export interface AiPreset {
  id: string;
  label: string;
  baseUrl: string;
  /** 常用模型名（建议值，可自由填写） */
  models: string[];
  /** 服务商特有参数 */
  extraBody?: Record<string, unknown>;
  /** 获取 API Key 的地址 */
  keyUrl?: string;
  note?: string;
}

export const AI_PRESETS: AiPreset[] = [
  {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash-lite'],
    extraBody: { reasoning_effort: 'low' },
    keyUrl: 'https://aistudio.google.com/apikey',
  },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-chat', 'deepseek-reasoner'], keyUrl: 'https://platform.deepseek.com/api_keys' },
  {
    id: 'qwen',
    label: '通义千问（阿里云百炼）',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-plus', 'qwen-max', 'qwen-turbo'],
    keyUrl: 'https://bailian.console.aliyun.com/',
  },
  { id: 'kimi', label: 'Kimi（月之暗面）', baseUrl: 'https://api.moonshot.cn/v1', models: ['kimi-latest', 'moonshot-v1-32k'], keyUrl: 'https://platform.moonshot.cn/console/api-keys' },
  {
    id: 'doubao',
    label: '豆包（火山方舟）',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    models: [],
    keyUrl: 'https://console.volcengine.com/ark',
    note: '模型名填写方舟控制台里的接入点 ID 或模型 ID',
  },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', models: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o'], keyUrl: 'https://platform.openai.com/api-keys' },
  {
    id: 'cloudflare',
    label: 'Cloudflare Workers AI',
    baseUrl: 'https://api.cloudflare.com/client/v4/accounts/<ACCOUNT_ID>/ai/v1',
    // 2026-12-04 实测：免费套餐可用，流式与 JSON 输出正常
    models: ['@cf/openai/gpt-oss-120b', '@cf/qwen/qwen3.8-27b', '@cf/meta/llama-3.3-70b-instruct-fp8-fast'],
    extraBody: { reasoning_effort: 'low' },
    keyUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    note: '把接口地址中的 <ACCOUNT_ID> 换成你的 Cloudflare Account ID；API Key 填有 Workers AI 权限的 API Token',
  },
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    // 2026-12-05 实测：免费账号可用，流式与 JSON 输出正常
    models: ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b'],
    extraBody: { reasoning_effort: 'low' },
    keyUrl: 'https://console.groq.com/keys',
    note: '免费账号有每分钟 token 上限，讨论很长时生成纪要可能失败',
  },
  { id: 'custom', label: '其他（OpenAI 兼容接口）', baseUrl: '', models: [], note: '填写服务商提供的 OpenAI 兼容地址（通常以 /v1 结尾，须为 https）' },
];

/** 每个账号最多保存的自备模型数 */
export const AI_MODELS_MAX = 10;

/** 返回给前端的自备模型（不含 API Key，只给出末 4 位） */
export interface AiModelInfo {
  id: string;
  name: string;
  preset: string;
  base_url: string;
  model: string;
  extra_body: Record<string, unknown> | null;
  key_hint: string;
  created_at: number;
  updated_at: number;
  last_test: { ok: boolean; at: number; message: string } | null;
  /** 正在使用该模型的群数 */
  group_count: number;
}

/**
 * 群的纪要模型设置：chat 为与对话模型一致（建群时的状态；切换对话模型时会先固定为切换前的模型，纪要模型不随之变化）；platform 为平台缺省模型；platform:<ID> 为指定的平台模型；其他为群主自备模型的 ID。
 * 对话模型的选择也用 platform:<ID> 表示平台模型（PUT 群设置的 ai_model_id）。
 */
export const NOTES_MODEL_CHAT = 'chat';
export const NOTES_MODEL_PLATFORM = 'platform';
export const PLATFORM_MODEL_PREFIX = 'platform:';
export const platformChoice = (id: string) => `${PLATFORM_MODEL_PREFIX}${id}`;
/** 选择值是平台模型时返回其 ID */
export const platformIdOf = (choice: unknown): string | null =>
  typeof choice === 'string' && choice.startsWith(PLATFORM_MODEL_PREFIX) ? choice.slice(PLATFORM_MODEL_PREFIX.length) : null;

/** 平台提供的模型（服务器配置，所有用户可直接使用，计入套餐的每月 AI 次数） */
export interface PlatformModelInfo {
  id: string;
  name: string;
  model: string;
  /** 平台缺省模型（新群使用） */
  default: boolean;
  /** 付费模型的价格（X 豆 / N 次，由提问者付）；null 为免费 */
  price: BeanPrice | null;
  /** 用它生成纪要的价格（由生成纪要的人付）；null 为免费 */
  notes_price: BeanPrice | null;
}

/** 群使用的 AI 模型（群成员可见） */
export interface ChatAiModel {
  source: 'platform' | 'owner';
  /** 显示名，如“Groq”“我的 DeepSeek” */
  name: string;
  model: string;
  /** 群主自备时的模型 ID（仅群主用于切换） */
  id: string | null;
  /** 平台模型的 ID（source 为 platform 时） */
  platform_id?: string | null;
  /** 是否为平台缺省模型 */
  is_default?: boolean;
  /** 付费平台模型的价格（对话模型为 @AI 的价格，纪要模型为生成纪要的价格）；null 为免费 */
  price?: BeanPrice | null;
}
