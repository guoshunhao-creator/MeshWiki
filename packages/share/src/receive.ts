import type { CapturedConversation, CapturedUnit, ShareSnapshot } from '@meshwiki/schema';
import { composeFollowUpPrompt } from '@meshwiki/ui/text';
import { itemHasGenUi, PLATFORM_NAME } from './snapshot';

/**
 * 接收者钩子（设计文档 §8.3）：继续追问、保存到我的知识库。
 * 分享页与扩展共用，保证两边行为一致。
 */

/** 把分享内容整理成可直接粘贴给 AI 的上下文（ChatGPT 组件转为可读 Markdown，与“复制为 Markdown”一致） */
export function followUpPrompt(snap: ShareSnapshot): string {
  const names = [...new Set(snap.sources.map((s) => PLATFORM_NAME[s.platform] ?? s.platform))];
  return composeFollowUpPrompt({
    title: snap.title,
    from: names.length ? (snap.sources.length > 1 ? `${snap.sources.length} 段对话：${names.join('、')}` : names[0]) : null,
    note: snap.note_md,
    items: snap.items.map((it) => ({ role: it.role, content_md: it.content_md, genui: itemHasGenUi(it, snap) })),
  });
}

/**
 * 分享快照 → 采集数据，供扩展“保存到我的知识库”入库。
 * - 同一分享重复保存只更新不重复（external_id 固定为分享 ID）；分享者更新后再保存，按完整会话处理。
 * - AI 对话按顺序串成一条分支；网页摘录各段独立。
 * - 来源地址记为分享链接；出处（origin）记录分享 ID、链接、分享时间与原始来源。
 */
export function snapshotToCaptured(snap: ShareSnapshot, share: { id: string; url: string }, now = Date.now()): CapturedConversation {
  const src = snap.sources[0];
  const chain = src?.source_type !== 'web_clip';
  const units: CapturedUnit[] = snap.items.map((it, i) => ({
    external_key: `share:${share.id}:${i}`,
    external_ids: [],
    parent_external_key: chain && i > 0 ? `share:${share.id}:${i - 1}` : null,
    role: it.role,
    content_md: it.content_md,
    content_format: it.content_format,
    model_name: it.model_name,
    author: it.author,
    platform_created_at: null,
  }));
  return {
    platform: src?.platform ?? 'web',
    source_type: src?.source_type ?? 'ai_chat',
    external_id: `share:${share.id}`,
    title: snap.title,
    source_url: share.url,
    method: 'import',
    complete: true,
    current_leaf_key: units.at(-1)?.external_key ?? null,
    units,
    normalizer_version: 'share@1',
    origin: {
      kind: 'share',
      share_id: share.id,
      share_url: share.url,
      shared_at: snap.created_at,
      received_at: now,
      original_title: src?.title ?? '',
      original_url: src?.url ?? null,
    },
  };
}

/** 分享页 ↔ 扩展桥接脚本之间的 window.postMessage 协议 */
export const BRIDGE_PAGE = 'meshwiki-page';
export const BRIDGE_EXT = 'meshwiki-ext';
export type BridgeRequest =
  | { source: typeof BRIDGE_PAGE; type: 'ping' }
  | { source: typeof BRIDGE_PAGE; type: 'save'; id: string; password?: string }
  | { source: typeof BRIDGE_PAGE; type: 'open'; sourceId: string };
export type BridgeReply =
  /** own：当前分享页是本人发布的（内容已在本人知识库中，不需要再保存） */
  | { source: typeof BRIDGE_EXT; type: 'ready'; version: string; own: boolean }
  | { source: typeof BRIDGE_EXT; type: 'saved'; id: string; sourceId: string; created: boolean }
  | { source: typeof BRIDGE_EXT; type: 'error'; id: string; error: string };
