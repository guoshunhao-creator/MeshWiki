/**
 * MeshChat 多模态：用户上传的图片、AI 生成的图片 / 视频 / 音乐 / PPT。设计见 docs/MeshChat-多模态功能实施方案.md。
 * - 文件统一存为“群文件”（chat_assets），消息里只放文件的 ID 与尺寸；
 * - AI 生成由“媒体任务”完成：@AI 时对话模型调用生成工具 → 报价 →（超过阈值先确认）→ 扣豆 → 依次尝试引擎 → 存文件 → 更新群里的任务卡片。
 */

/** 文件类型 */
export type ChatAssetKind = 'image' | 'video' | 'audio' | 'pptx';

/** 消息里引用的文件 */
export interface ChatAsset {
  id: string;
  kind: ChatAssetKind;
  mime: string;
  size: number;
  w?: number;
  h?: number;
  duration_ms?: number;
  /** 文件名（下载用，PPT 等） */
  name?: string;
  /** PPT 页数 */
  pages?: number;
  /** 超出群的存储容量后被清理 */
  expired?: boolean;
}

/** 生成工具 */
export type MediaTool = 'image' | 'video' | 'music' | 'ppt';
export const MEDIA_TOOLS: readonly MediaTool[] = ['image', 'video', 'music', 'ppt'];

/** 群里可以开关的多模态功能（群主设置；缺省全部开启） */
export interface ChatMediaSettings {
  image: boolean;
  video: boolean;
  music: boolean;
  ppt: boolean;
  /** 允许成员上传图片 */
  upload: boolean;
}
export const DEFAULT_MEDIA_SETTINGS: ChatMediaSettings = { image: true, video: true, music: true, ppt: true, upload: true };
export function mediaSettingsOf(v: unknown): ChatMediaSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const pick = (k: keyof ChatMediaSettings) => (typeof o[k] === 'boolean' ? (o[k] as boolean) : DEFAULT_MEDIA_SETTINGS[k]);
  return { image: pick('image'), video: pick('video'), music: pick('music'), ppt: pick('ppt'), upload: pick('upload') };
}

/** 群详情里的多模态信息：服务器提供哪些生成功能与价格（每单位的分），以及群主的开关 */
export interface ChatMediaInfo {
  /**
   * 服务器配置了引擎的工具 → 当前用户首选（或平台第一个）引擎的单价（分 / 单位）、单位与引擎名；
   * free_left：本月还剩几次免费体验；allowed：现在能不能用（套餐包含，或还有免费体验）；
   * PPT：cents 为每页的价格，unit 为 page，engine 为空；image_pages 为超过多少页才给封面和结尾页配图（配图按图片的单价另计）
   */
  tools: Partial<Record<MediaTool, { cents: number; unit: MediaUnit; engine: string; free_left: number; allowed: boolean; image_pages?: number }>>;
  settings: ChatMediaSettings;
  /** 能否上传图片（服务器开启了文件存储） */
  upload: boolean;
  /** 当前用户的套餐是否包含 AI 生成（个人套餐 PRO 及以上，或组织群的组织套餐 PRO 及以上；访客不能）；不含时只能用每月的免费体验 */
  allowed: boolean;
}

/** 计费单位：张、秒（视频）、首（完整歌曲）、段（30 秒片段）、页（PPT） */
export type MediaUnit = 'image' | 'second' | 'song' | 'clip' | 'page';

/**
 * PPT 计价：按页（缺省 0.1 豆 / 页，配置 ai.media.pptPrice，后台键 price:media:ppt），配图另按图片引擎按张计。
 * 配图：页数超过规则 pptImagePages（缺省 10）时只给封面和结尾页配图，否则不配图。
 */
export const PPT_PAGE_PRICE = { beans: 1, uses: 10 } as const;
/** PPT 用到的配图张数 */
export const pptImageCount = (pages: number, imagePages: number) => (pages > imagePages ? 2 : 0);

/** 任务状态：confirm 等发起人确认；queued 排队；running 生成中；done 完成；error 失败（已退豆）；canceled 取消或确认超时 */
export type MediaJobStatus = 'confirm' | 'queued' | 'running' | 'done' | 'error' | 'canceled';

/** 群里任务卡片（kind = 'media' 的消息）的 meta.job */
export interface ChatMediaJob {
  id: string;
  tool: MediaTool;
  status: MediaJobStatus;
  /** 发起人（成员 ID，只有他能确认 / 取消；匿名发起时为 null，改用 anon 认出自己） */
  member_id: string | null;
  /** 匿名发起：发起人在本群的匿名编号 */
  anon?: number;
  /** 预计费用（分）与实际扣费（分） */
  est_cents: number;
  cost_cents?: number;
  /** 简短描述（提示词摘要、时长、页数等） */
  summary: string;
  /** 使用的引擎名 */
  engine?: string;
  /** 预计耗时（秒） */
  eta?: number;
  started_at?: number;
  error?: string;
  /** PPT：可编辑（精美版已取消，旧卡片可能还是 visual） */
  style?: 'visual' | 'editable';
  /** 本月免费体验（不扣豆，按体验规格生成） */
  trial?: boolean;
  /** PPT 生成中的阶段：outline 理解需求、生成提纲；build 制作幻灯片 */
  stage?: 'outline' | 'build';
  /** 确认的截止时间 */
  confirm_until?: number;
}

/** 上传图片：单张上限、一条消息最多几张、前端压缩后的长边 */
export const MEDIA_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
export const MEDIA_PER_MESSAGE = 4;
export const MEDIA_UPLOAD_EDGE = 2048;
/**
 * 收藏的表情（仿微信“添加到表情”）：按账号保存、各设备同步；发送时复制成群文件，作为图片消息发出（meta.sticker = true，显示为不带气泡的小图）。
 * 每个账号最多 STICKER_MAX 个；保存时缩到长边 STICKER_EDGE（动图 GIF 原样，不超过 STICKER_MAX_BYTES）。
 */
export interface ChatSticker {
  id: string;
  mime: string;
  size: number;
  w?: number;
  h?: number;
  created_at: number;
}
export const STICKER_MAX = 300;
export const STICKER_EDGE = 512;
export const STICKER_MAX_BYTES = 2 * 1024 * 1024;
/** 收藏表情的图片地址（同源 Cookie 鉴权，只有本人能取） */
export const stickerUrl = (id: string) => `/v1/chat/stickers/${id}/file`;

/**
 * 个人头像：在“我的账号”上传，MeshChat 聊天（消息、成员列表、用户信息卡）和各端头像都用它。
 * 保存时居中裁成正方形、缩到 AVATAR_EDGE（WebP，动图取第一帧）；每次更换生成新的随机编号，地址不含账号 ID、可长期缓存。
 */
export const AVATAR_EDGE = 256;
export * from './avatars';

/** 视频秒数范围与缺省；PPT 页数范围 */
export const VIDEO_SECONDS = { min: 3, max: 15, def: 8 } as const;
export const PPT_PAGES = { min: 1, max: 20, def: 8 } as const;
/** 确认卡片的有效期 */
export const MEDIA_CONFIRM_MS = 10 * 60_000;

/** 生成前确认的阈值（豆）：缺省 1 豆；0 为不提醒 */
export const DEFAULT_CONFIRM_BEANS = 1;
export const CONFIRM_BEANS_CHOICES = [0, 0.5, 1, 2, 5, 10] as const;

/** 用户的 AI 创作偏好：每类功能的首选引擎 ID（不填为平台推荐顺序） */
export type MediaPrefs = Partial<Record<'image' | 'video' | 'music', string>>;
export function mediaPrefsOf(v: unknown): MediaPrefs {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const out: MediaPrefs = {};
  for (const k of ['image', 'video', 'music'] as const) if (typeof o[k] === 'string' && /^[a-z0-9_-]{1,40}$/i.test(o[k] as string)) out[k] = o[k] as string;
  return out;
}

/** 文件地址（群成员凭登录或访客 Cookie 访问）；thumb 为缩略图，download 为下载 */
export const assetUrl = (id: string, o: { thumb?: boolean; download?: boolean } = {}) =>
  `/v1/chat/assets/${id}${o.thumb ? '?thumb=1' : o.download ? '?dl=1' : ''}`;
