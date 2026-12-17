import type { CapturedConversation, CapturedUnit, Platform } from '@meshwiki/schema';
import { findTurns, type SiteAdapter } from './adapters/types';
import { domToMarkdown } from './dom-to-md';
import { NORMALIZER_VERSION, detectContentFormat } from './units';

export interface VisibleTurn {
  /** 页面元素上携带的平台消息 ID（与接口一致，M0 已验证 ChatGPT / Gemini） */
  id: string | null;
  role: string;
  contentMd: string;
}

/** 层 C：读取页面上当前可见的对话轮次（ChatGPT 有虚拟滚动，可能只是一部分） */
export function extractVisibleTurns(ad: SiteAdapter, doc: Document): VisibleTurn[] {
  return findTurns(doc, ad.dom.turnSelectors).els.map((el) => ({
    id: ad.dom.id(el),
    role: ad.dom.role(el),
    contentMd: domToMarkdown(ad.dom.content(el)).md,
  }));
}

/**
 * 把可见轮次转为采集数据（接口失败时的兜底）。
 * - 以平台消息 ID 作为 external_key，日后接口采集可无缝合并、不重复；没有 ID 的轮次无法去重，跳过。
 * - 首个可见轮次的父节点未知（之前的轮次可能未渲染），置为 null；存储层对 DOM 采集只补缺不覆盖。
 * - complete=false：不据此判断平台是否删除了单元。
 */
export function visibleTurnsToCaptured(
  turns: VisibleTurn[],
  meta: { platform: Platform; externalId: string; title: string; url: string },
): { conversation: CapturedConversation; skipped: number } {
  const units: CapturedUnit[] = [];
  let skipped = 0;
  let prevKey: string | null = null;
  for (const t of turns) {
    const role = t.role === 'user' || t.role === 'assistant' ? t.role : null;
    if (!t.id || !role || !t.contentMd.trim()) {
      skipped++;
      continue;
    }
    units.push({
      external_key: t.id,
      external_ids: [t.id],
      parent_external_key: prevKey,
      role,
      content_md: t.contentMd,
      content_format: role === 'assistant' ? detectContentFormat(t.contentMd) : 'markdown',
      model_name: null,
      platform_created_at: null,
    });
    prevKey = t.id;
  }
  return {
    conversation: {
      platform: meta.platform,
      source_type: 'ai_chat',
      external_id: meta.externalId,
      title: meta.title,
      source_url: meta.url,
      method: 'dom',
      complete: false,
      current_leaf_key: prevKey,
      units,
      normalizer_version: NORMALIZER_VERSION,
    },
    skipped,
  };
}
