type Page = '/knowledge.html' | '/share.html';

/** 打开扩展页面（已打开则切换过去），可直接定位到某个来源及其中某一问 */
async function openPage(page: Page, sourceId?: string, unitId?: string, search?: { q: string; kind: string }) {
  const base = browser.runtime.getURL(page);
  const qs = search?.q ? `?${new URLSearchParams({ q: search.q, k: search.kind })}` : '';
  const url = sourceId ? `${base}#/source/${encodeURIComponent(sourceId)}${unitId ? `/unit/${encodeURIComponent(unitId)}` : ''}${qs}` : base;
  const [existing] = await browser.tabs.query({ url: `${base}*` });
  if (existing?.id !== undefined) {
    await browser.tabs.update(existing.id, { active: true, ...(sourceId ? { url } : {}) });
    if (existing.windowId !== undefined) await browser.windows.update(existing.windowId, { focused: true });
  } else {
    await browser.tabs.create({ url });
  }
}

/** 打开知识库 */
/** 打开知识库；可定位到某一问，并带上搜索词（知识库中显示同样的搜索结果并高亮） */
export const openKnowledge = (sourceId?: string, unitId?: string, search?: { q: string; kind: string }) => openPage('/knowledge.html', sourceId, unitId, search);
/** 打开分享编辑器 */
export const openShare = (sourceId: string) => openPage('/share.html', sourceId);
/** 从主题分享：打开分享编辑器并载入主题下的全部会话 */
export async function openShareTopic(topicId: string) {
  await browser.tabs.create({ url: `${browser.runtime.getURL('/share.html')}#/topic/${encodeURIComponent(topicId)}` });
}
