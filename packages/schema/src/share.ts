import type { ContentFormat, Platform, SourceType, UnitRole } from './entities';

/**
 * 分享快照（设计文档 §8）：分享时上传到服务器的完整内容。
 * - 自身完整，不引用本地数据：本地以后修改或删除原文，不影响已发出的链接；
 * - 内容已经过出站网关（勾选、打码），服务器只存这份副本；
 * - sources 为数组：一期从单个会话分享，以后可以从词条跨会话拼装。
 */
export const SHARE_SCHEMA = 'meshwiki.share/1';

export interface ShareSource {
  platform: Platform;
  source_type: SourceType;
  title: string;
  /** 原对话 / 原网页地址；分享者可选择不公开（null） */
  url: string | null;
  captured_at: number;
}

export interface ShareItem {
  role: UnitRole;
  content_md: string;
  content_format: ContentFormat;
  model_name: string | null;
  author: string | null;
  /** 对应 sources 的下标 */
  source_index: number;
}

export interface ShareSnapshot {
  schema: typeof SHARE_SCHEMA;
  title: string;
  /** 分享者说明（为什么值得看），Markdown，可为空 */
  note_md: string;
  sources: ShareSource[];
  items: ShareItem[];
  created_at: number;
}

/**
 * 分享页初始数据：服务器渲染分享页时以 JSON 注入（<script type="application/json" id="mw-data">），
 * 前端据此直接显示，不必再请求一次。带密码的分享不注入内容，由前端输入密码后再请求。
 */
export const SHARE_PAGE_DATA_ID = 'mw-data';

export type SharePageData =
  | { status: 'active'; id: string; url: string; snapshot: ShareSnapshot }
  | { status: 'locked'; id: string; url: string }
  | { status: 'revoked' | 'expired' | 'missing' }
  /** 云端网页（/app、/join/…）：内容由前端登录后加载 */
  | { status: 'app' };
