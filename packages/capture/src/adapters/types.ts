import type { Platform } from '@meshwiki/schema';
import type { NConversation } from '../types';

/**
 * 站点适配器（对应设计文档 BaseCaptureAdapter）。
 * 层 A：fetchConversation（主数据源）；层 B：completion（完成信号）；层 C：dom（兜底与页面交互）。
 */
export interface SiteAdapter {
  platform: Platform;
  match(url: URL): boolean;
  conversationId(url: URL): string | null;
  isTemporary(url: URL): boolean;
  /** 以当前登录态同源拉取完整会话树；complete = false 表示只取到一部分（不填视为完整） */
  fetchConversation(id: string): Promise<{ conversation: NConversation; raw: unknown; complete?: boolean }>;
  dom: {
    /** 候选选择器，按顺序尝试，取第一个有命中的 */
    turnSelectors: string[];
    role(turn: Element): string;
    id(turn: Element): string | null;
    content(turn: Element): Element;
  };
  completion: {
    /** 出现即表示“正在生成” */
    streamingSelectors: string[];
    /** 回复底部操作栏（复制等），仅记录不作为判定门槛 */
    actionBarSelectors: string[];
  };
}

/** 依次尝试候选选择器，返回命中的轮次元素与所用选择器 */
export function findTurns(doc: ParentNode, selectors: string[]): { els: Element[]; selector: string | null } {
  for (const s of selectors) {
    const els = outermost(Array.from(doc.querySelectorAll(s)));
    if (els.length) return { els, selector: s };
  }
  return { els: [], selector: null };
}

/** 去掉被其他命中元素包含的元素，避免嵌套重复 */
export function outermost(list: Element[]): Element[] {
  return list.filter((el) => !list.some((o) => o !== el && o.contains(el)));
}
