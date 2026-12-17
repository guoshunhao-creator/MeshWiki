/**
 * MeshChat 朗读（文字转语音）：
 * - 本机声音：浏览器自带的语音合成，免费，可选的声音取决于设备；
 * - AI 声音：服务器调用云端语音合成，分若干档（服务器配置 ai.tts.engines，各档价格不同，如 1 豆 / 15 次），由听的人付MESH豆（见 beans.ts）。
 *   服务商：gemini（Gemini TTS，音色 CLOUD_VOICES，支持全部语气）、google（Google Cloud TTS Chirp 3 HD，音色与 Gemini 同名，不支持语气）、
 *   azure（Azure 神经语音，中文音色 AZURE_VOICES，部分音色支持部分语气）。各档自带音色表（TtsEngineInfo.voices）。
 * 声音偏好是个人设置：登录后存账号（accounts.tts_prefs），访客存本浏览器；本机声音的具体选择只存本设备。
 */

import type { BeanPrice } from './beans';

/** 'local' 为本机声音，否则为服务器配置的语音档 ID（如 flash25） */
export type TtsEngine = string;
export const TTS_LOCAL = 'local';

/** 服务器提供的一档 AI 声音（GET /v1/chat/tts） */
export interface TtsEngineInfo {
  id: string;
  name: string;
  model: string;
  /** 价格；null 为免费 */
  price: BeanPrice | null;
  /** 这一档可选的音色（第一个为缺省） */
  voices: CloudVoice[];
}

/** 预置的 AI 音色（trait 为中文特点，name 为中文名，界面用 t() 翻译） */
export interface CloudVoice {
  id: string;
  gender: 'female' | 'male';
  trait: string;
  /** 显示名（如“晓晓”）；不填时显示 id */
  name?: string;
  /** 支持的语气（TTS_STYLES 的 id，“自然”总是支持）；不填为全部支持 */
  styles?: string[];
}
export const CLOUD_VOICES: CloudVoice[] = [
  { id: 'Kore', gender: 'female', trait: '干练' },
  { id: 'Leda', gender: 'female', trait: '青春' },
  { id: 'Aoede', gender: 'female', trait: '轻快' },
  { id: 'Sulafat', gender: 'female', trait: '温暖' },
  { id: 'Vindemiatrix', gender: 'female', trait: '温柔' },
  { id: 'Gacrux', gender: 'female', trait: '成熟' },
  { id: 'Puck', gender: 'male', trait: '活泼' },
  { id: 'Charon', gender: 'male', trait: '知性' },
  { id: 'Orus', gender: 'male', trait: '沉稳' },
  { id: 'Achird', gender: 'male', trait: '亲切' },
  { id: 'Fenrir', gender: 'male', trait: '激昂' },
  { id: 'Algenib', gender: 'male', trait: '低沉' },
];

/** Google Cloud TTS（Chirp 3 HD）：音色与 Gemini 同名，不支持语气 */
export const GOOGLE_VOICES: CloudVoice[] = CLOUD_VOICES.map((v) => ({ ...v, styles: [] }));

/**
 * Azure 神经语音的中文音色（id 为音色名中间的部分，完整名为 zh-CN-<id>Neural）。
 * azure 为本项目语气 → Azure 语气（mstts:express-as style）；没有的语气按“自然”念。
 */
const AZURE: (CloudVoice & { name: string; azure: Record<string, string> })[] = [
  { id: 'Xiaoxiao', name: '晓晓', gender: 'female', trait: '温暖', azure: { gentle: 'gentle', cheerful: 'cheerful', calm: 'calm', news: 'newscast' } },
  { id: 'Xiaoyi', name: '晓伊', gender: 'female', trait: '活泼', azure: { gentle: 'gentle', cheerful: 'cheerful' } },
  { id: 'Xiaohan', name: '晓涵', gender: 'female', trait: '温柔', azure: { gentle: 'gentle', cheerful: 'cheerful', calm: 'calm' } },
  { id: 'Xiaomo', name: '晓墨', gender: 'female', trait: '知性', azure: { gentle: 'gentle', cheerful: 'cheerful', calm: 'calm' } },
  { id: 'Yunxi', name: '云希', gender: 'male', trait: '阳光', azure: { cheerful: 'cheerful', news: 'newscast', story: 'narration-relaxed' } },
  { id: 'Yunyang', name: '云扬', gender: 'male', trait: '播音', azure: { news: 'newscast-casual', calm: 'narration-professional' } },
  { id: 'Yunjian', name: '云健', gender: 'male', trait: '激昂', azure: { cheerful: 'cheerful', story: 'narration-relaxed' } },
  { id: 'Yunze', name: '云泽', gender: 'male', trait: '沉稳', azure: { calm: 'calm', cheerful: 'cheerful', story: 'documentary-narration' } },
];
export const AZURE_VOICES: (CloudVoice & { azure: Record<string, string> })[] = AZURE.map((v) => ({ ...v, styles: Object.keys(v.azure) }));

/** 各服务商的音色表 */
export function voicesOf(provider: string): CloudVoice[] {
  return provider === 'azure' ? AZURE_VOICES : provider === 'google' ? GOOGLE_VOICES : CLOUD_VOICES;
}
/** 这个音色是否支持某个语气（“自然”总是支持） */
export const voiceHasStyle = (v: CloudVoice | undefined, style: string) => style === 'natural' || !v?.styles || v.styles.includes(style);

/** 语气（AI 声音用；prompt 为给语音模型的英文说明，为空表示不加） */
export interface TtsStyle {
  id: string;
  label: string;
  prompt: string;
}
export const TTS_STYLES: TtsStyle[] = [
  { id: 'natural', label: '自然', prompt: '' },
  { id: 'gentle', label: '温柔', prompt: 'gently and warmly, at a relaxed pace' },
  { id: 'cheerful', label: '欢快', prompt: 'cheerfully, with bright energy' },
  { id: 'calm', label: '沉稳', prompt: 'in a calm, steady and professional tone' },
  { id: 'news', label: '播报', prompt: 'like a news anchor: clear, formal and well-paced' },
  { id: 'story', label: '讲故事', prompt: 'like telling a story: expressive and engaging' },
];

/** 语速（本机声音与 AI 声音都适用） */
export const TTS_RATES = [0.8, 1, 1.2, 1.5] as const;

export interface TtsPrefs {
  engine: TtsEngine;
  /** AI 音色（所选档音色表里的 id；换档后不在新档里时用新档的第一个） */
  voice: string;
  /** 语气（TTS_STYLES 的 id） */
  style: string;
  rate: number;
}
export const DEFAULT_TTS: TtsPrefs = { engine: 'local', voice: 'Kore', style: 'natural', rate: 1 };

/** 每次请求 AI 朗读的最多字数（客户端按句分段请求；音频为 WAV，约 1 分钟 3MB，不宜太长） */
export const TTS_MAX_CHARS = 300;

/** 是否为某个服务商的音色 */
export const isCloudVoice = (v: unknown): v is string => typeof v === 'string' && [...CLOUD_VOICES, ...AZURE_VOICES].some((x) => x.id === v);
export const isTtsStyle = (v: unknown): v is string => typeof v === 'string' && TTS_STYLES.some((x) => x.id === v);

/** 把任意输入整理为有效的偏好（无效字段取缺省值） */
export function normalizeTts(v: unknown): TtsPrefs {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const rate = Number(o.rate);
  return {
    engine: typeof o.engine === 'string' && /^[a-z0-9_-]{1,40}$/i.test(o.engine) ? o.engine : TTS_LOCAL,
    voice: isCloudVoice(o.voice) ? o.voice : DEFAULT_TTS.voice,
    style: isTtsStyle(o.style) ? o.style : DEFAULT_TTS.style,
    rate: (TTS_RATES as readonly number[]).includes(rate) ? rate : DEFAULT_TTS.rate,
  };
}
