import { useEffect, useState } from 'react';
import { chatgptAdapter, claudeAdapter, geminiAdapter, normalizeUrl, type SiteAdapter } from '@meshwiki/capture';
import type { Platform } from '@meshwiki/schema';

const ADAPTERS: SiteAdapter[] = [chatgptAdapter, geminiAdapter, claudeAdapter];

export interface ActiveTabInfo {
  tabId: number | null;
  url: string | null;
  /** ai：已支持的 AI 对话页；web：普通网页（可摘录）；null：其他（chrome:// 等） */
  kind: 'ai' | 'web' | null;
  /** 当前页属于已支持的平台 */
  platform: Platform | null;
  /** 当前页的平台会话 ID（新对话尚未生成时为 null） */
  externalId: string | null;
}

const EMPTY: ActiveTabInfo = { tabId: null, url: null, kind: null, platform: null, externalId: null };

export function describeUrl(url: string | undefined | null): Pick<ActiveTabInfo, 'kind' | 'platform' | 'externalId'> {
  const none = { kind: null, platform: null, externalId: null };
  if (!url) return none;
  try {
    const u = new URL(url);
    const ad = ADAPTERS.find((a) => a.match(u));
    if (ad) return { kind: 'ai', platform: ad.platform, externalId: ad.conversationId(u) };
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      // 普通网页：来源键与网页摘录一致（规范化网址），便于侧边栏跟随
      return { kind: 'web', platform: /(^|\.)github\.com$/.test(u.hostname) ? 'github' : 'web', externalId: normalizeUrl(url) };
    }
    return none;
  } catch {
    return none;
  }
}

/** 跟踪当前窗口的活动标签页：切换标签、页面内跳转（SPA 改 URL）、切换窗口时都会更新 */
export function useActiveTab(): ActiveTabInfo {
  const [info, setInfo] = useState<ActiveTabInfo>(EMPTY);

  useEffect(() => {
    let disposed = false;
    const refresh = async () => {
      const [tab] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
      if (disposed) return;
      const url = tab?.url ?? null;
      setInfo((prev) => {
        const next = { tabId: tab?.id ?? null, url, ...describeUrl(url) };
        return prev.tabId === next.tabId && prev.url === next.url ? prev : next;
      });
    };
    const onUpdated = (_id: number, change: { url?: string; status?: string }) => {
      if (change.url || change.status === 'complete') void refresh();
    };
    const onActivated = () => void refresh();
    const onFocus = () => void refresh();

    void refresh();
    browser.tabs.onActivated.addListener(onActivated);
    browser.tabs.onUpdated.addListener(onUpdated);
    browser.windows.onFocusChanged.addListener(onFocus);
    return () => {
      disposed = true;
      browser.tabs.onActivated.removeListener(onActivated);
      browser.tabs.onUpdated.removeListener(onUpdated);
      browser.windows.onFocusChanged.removeListener(onFocus);
    };
  }, []);

  return info;
}
