import { snapshotToCaptured, validateSnapshot } from '@meshwiki/share';
import { DexieRepository } from '@meshwiki/storage';
import { openKnowledge } from '../lib/open-knowledge';
import { listMyShares } from '../lib/share-client';
import { findShareRecord } from '../lib/share-history';
import { call, serve, type BusSpec } from '../lib/bus';
import { SEARCH_STATUS_KEY } from '../lib/search-status';
import { getHealth, isDegraded, onHealthChanged, recordApiResult, type HealthState } from '../lib/health';
import { injectIntoOpenTabs, injectIntoTab } from '../lib/inject';
import { syncInbox } from '../lib/wiki-inbox';
import { langStore } from '@meshwiki/schema';
import { initLang, t, tx } from '../lib/i18n';
import { BLOCKED_SITE_MESSAGE, blockedDomainOf, captureBlockedReason, getSettings, onSettingsChanged, setExcluded, type CaptureSettings } from '../lib/settings';

/** 右键菜单文字随界面语言更新（菜单在安装时创建，这里只改标题；菜单不存在时忽略） */
function updateMenus() {
  void browser.contextMenus.update(MENU_SELECTION, { title: t('MeshWiki：保存选中内容') }).catch(() => {});
  void browser.contextMenus.update(MENU_PAGE, { title: t('MeshWiki：保存本页正文') }).catch(() => {});
}

/** 检索隐藏页：运行向量模型、维护索引（Chrome 每个扩展只允许一个隐藏页） */
let creatingOffscreen: Promise<void> | null = null;
async function ensureOffscreen() {
  const url = browser.runtime.getURL('/offscreen.html');
  const contexts = await browser.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT' as never], documentUrls: [url] });
  if (contexts.length) return;
  creatingOffscreen ??= browser.offscreen
    .createDocument({ url, reasons: ['WORKERS' as never], justification: '在本地为知识库建立全文与语义检索索引' })
    .finally(() => (creatingOffscreen = null));
  await creatingOffscreen;
}

/** 转发搜索到隐藏页；隐藏页刚创建时脚本可能尚未就绪，稍等重试 */
async function forwardSearch(req: BusSpec['search.query']['req']) {
  await ensureOffscreen();
  for (let i = 0; ; i++) {
    try {
      return await call('offscreen.query', req);
    } catch (e) {
      if (i >= 15) throw e;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}

/** 分享是否为本人发布：先查本机记录；查不到（如记录功能上线前的分享）再问服务器 */
async function shareOwner(id: string): Promise<{ own: boolean; sourceId: string | null }> {
  const rec = await findShareRecord(id);
  if (rec) return { own: true, sourceId: rec.sourceId };
  try {
    const { shares } = await listMyShares();
    return { own: shares.some((s) => s.id === id), sourceId: null };
  } catch {
    return { own: false, sourceId: null };
  }
}

type ClipMode = 'selection' | 'page';

/** 在网页右下角显示一条提示（不读取页面内容） */
async function showToast(tabId: number, text: string) {
  await browser.scripting.executeScript({
    target: { tabId },
    func: (t: string) => {
      const el = document.createElement('div');
      el.textContent = `MeshWiki：${t}`;
      el.style.cssText =
        'position:fixed;right:16px;bottom:16px;z-index:2147483647;max-width:360px;padding:10px 14px;border-radius:8px;font:13px/1.5 system-ui,sans-serif;color:#fff;background:#b45309;box-shadow:0 4px 16px rgba(0,0,0,.2)';
      document.documentElement.appendChild(el);
      setTimeout(() => el.remove(), 3500);
    },
    args: [text],
  });
}

/**
 * 向标签页注入网页摘录脚本（先写入模式，再执行脚本）。
 * 黑名单网站在注入前拦截：扩展完全不读取该页面。
 */
async function runClip(tabId: number, mode: ClipMode) {
  const tab = await browser.tabs.get(tabId);
  if (blockedDomainOf(await getSettings(), tab.url)) {
    await showToast(tabId, t`${tx(BLOCKED_SITE_MESSAGE)}（可在侧边栏底部的黑名单中移除）`).catch(() => {});
    throw new Error(BLOCKED_SITE_MESSAGE);
  }
  await browser.scripting.executeScript({
    target: { tabId },
    func: (m: string) => {
      (window as unknown as { __meshwikiClipMode?: string }).__meshwikiClipMode = m;
    },
    args: [mode],
  });
  await browser.scripting.executeScript({ target: { tabId }, files: ['/web-clip.js'] });
}

const MENU_SELECTION = 'meshwiki-clip-selection';
const MENU_PAGE = 'meshwiki-clip-page';

/**
 * 工具栏图标标记：自动采集关闭显示灰色 OFF；有平台接口降级显示红色 !。
 * OFF 优先：用户主动关闭时不再提示降级。
 */
/** 工具栏图标角标：AUTO（绿，自动采集中）/ OFF（灰，已关闭）/ !（红，采集接口异常） */
async function updateBadge(s?: CaptureSettings, h?: HealthState) {
  const settings = s ?? (await getSettings());
  const health = h ?? (await getHealth());
  if (!settings.autoCapture) {
    await browser.action.setBadgeText({ text: 'OFF' });
    await browser.action.setBadgeBackgroundColor({ color: '#71717a' });
  } else if (Object.values(health).some(isDegraded)) {
    await browser.action.setBadgeText({ text: '!' });
    await browser.action.setBadgeBackgroundColor({ color: '#dc2626' });
  } else {
    // 自动采集开启且正常：绿色 AUTO
    await browser.action.setBadgeText({ text: 'AUTO' });
    await browser.action.setBadgeBackgroundColor({ color: '#16a34a' });
  }
  await browser.action.setBadgeTextColor?.({ color: '#ffffff' }).catch(() => {});
}

export default defineBackground(() => {
  // 后台是数据库的唯一写入方；隐私设置在这里做最终校验（内容脚本的检查只是为了少发请求）
  const repo = new DexieRepository();
  browser.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  void updateBadge();
  void ensureOffscreen().catch(() => {});
  onSettingsChanged((s) => void updateBadge(s));
  onHealthChanged((h) => void updateBadge(undefined, h));

  // 安装或更新后，把新脚本注入到已打开的 AI 对话页，用户无需刷新页面
  browser.runtime.onInstalled.addListener(() => {
    void injectIntoOpenTabs();
    // 右键菜单：有选区时“保存选中内容”，否则“保存本页正文”
    void browser.contextMenus.removeAll().then(() => {
      browser.contextMenus.create({ id: MENU_SELECTION, title: t('MeshWiki：保存选中内容'), contexts: ['selection'] });
      browser.contextMenus.create({ id: MENU_PAGE, title: t('MeshWiki：保存本页正文'), contexts: ['page'] });
    });
  });
  // MeshChat 存入“我的 MeshWiki”的纪要：启动、登录后、打开知识库 / 侧边栏时同步到本地
  const inbox = () => void syncInbox(repo).catch((e) => console.warn('[inbox]', e));
  inbox();
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes['account.session']?.newValue) inbox();
  });
  // 界面语言：读取用户的选择；切换后更新右键菜单文字
  void initLang().then(updateMenus);
  langStore.subscribe(updateMenus);
  // 点击右键菜单即授予该页 activeTab 临时权限，可直接注入
  browser.contextMenus.onClicked.addListener((info, tab) => {
    if (tab?.id == null) return;
    void runClip(tab.id, info.menuItemId === MENU_SELECTION ? 'selection' : 'page').catch((e) => {
      const message = e instanceof Error ? e.message : String(e);
      if (message === BLOCKED_SITE_MESSAGE) return; // 已在页面提示，不记为错误
      void repo.log({ at: Date.now(), platform: 'web', level: 'error', message: `网页摘录失败：${message}`, url: tab.url });
    });
  });

  serve<Omit<BusSpec, 'offscreen.query'>>({
    'capture.submit': async ({ conversation, raw, trigger }) => {
      const blocked = captureBlockedReason(await getSettings(), conversation.platform, conversation.external_id, trigger, conversation.source_url);
      if (blocked) throw new Error(blocked);
      return repo.upsertConversation(conversation, raw);
    },
    'capture.log': (entry) => repo.log(entry),
    'capture.health': async ({ platform, ok, error }) => {
      await recordApiResult(platform, ok, error);
    },
    'import.batch': async ({ conversations }) => {
      const settings = await getSettings();
      const total = { conversations: 0, excluded: 0, inserted: 0, updated: 0, unchanged: 0 };
      for (const c of conversations) {
        if (captureBlockedReason(settings, c.platform, c.external_id, 'manual', c.source_url)) {
          total.excluded++;
          continue;
        }
        const r = await repo.upsertConversation(c);
        total.conversations++;
        total.inserted += r.inserted;
        total.updated += r.updated;
        total.unchanged += r.unchanged;
      }
      return total;
    },
    'clip.submit': async ({ conversation }) => {
      if (blockedDomainOf(await getSettings(), conversation.source_url)) throw new Error(BLOCKED_SITE_MESSAGE);
      const r = await repo.upsertConversation(conversation);
      await repo.log({
        at: Date.now(),
        platform: conversation.platform,
        level: 'info',
        message: `保存网页摘录「${conversation.title}」：新增 ${r.inserted} 段${r.unchanged ? `，${r.unchanged} 段此前已保存` : ''}`,
        url: conversation.source_url,
      });
      return r;
    },
    'clip.run': ({ tabId, mode }) => runClip(tabId, mode),
    'share.import': async ({ id, password }, sender) => {
      const base = (await getSettings()).shareServer.replace(/\/+$/, '');
      const from = (sender as { url?: string }).url;
      if (!from || new URL(from).origin !== new URL(base).origin) throw new Error(t('只能在分享服务器的页面上保存'));
      if (!/^[0-9A-Za-z]{6,20}$/.test(id)) throw new Error(t('分享 ID 无效'));
      if ((await shareOwner(id)).own) throw new Error(t('这是你自己的分享，内容已在你的知识库中'));
      let r: Response;
      try {
        r = await fetch(`${base}/v1/shares/${id}`, { headers: password ? { 'x-mw-password': password } : {} });
      } catch {
        throw new Error(t('无法连接分享服务器'));
      }
      const body = (await r.json().catch(() => ({}))) as { snapshot?: unknown; url?: string; error?: string };
      if (!r.ok) throw new Error(body.error ? tx(body.error) : t`读取分享失败（${r.status}）`);
      const v = validateSnapshot(body.snapshot);
      if (!v.ok) throw new Error(t`分享内容无效：${tx(v.error)}`);
      const url = body.url ?? `${base}/s/${id}`;
      const res = await repo.upsertConversation(snapshotToCaptured(v.snapshot, { id, url }));
      await repo.log({
        at: Date.now(),
        platform: v.snapshot.sources[0]?.platform ?? 'web',
        level: 'info',
        message: `保存分享「${v.snapshot.title}」：新增 ${res.inserted} 段${res.updated ? `，更新 ${res.updated} 段` : ''}`,
        url,
      });
      return { source_id: res.source_id, created: res.created_source };
    },
    'share.owner': ({ id }) => shareOwner(id),
    'inbox.sync': () => syncInbox(repo),
    'knowledge.deleteSource': async ({ sourceId }) => {
      const info = await repo.deleteSource(sourceId);
      // 自己采集的 AI 会话：设为不采集，否则下次打开该对话会被自动采集回来（可在侧边栏重新允许）
      const stop = !!info && info.source_type === 'ai_chat' && info.origin?.kind !== 'share';
      if (stop) await setExcluded(info.platform, info.external_id, true);
      return { stoppedCapture: stop };
    },
    'knowledge.renameSource': ({ sourceId, title }) => repo.renameSource(sourceId, title),
    'knowledge.deleteUnits': ({ unitIds }) => repo.deleteUnits(unitIds),
    'knowledge.open': ({ sourceId }) => openKnowledge(sourceId),
    'search.query': (req) => forwardSearch(req),
    'units.setOutcome': ({ unitIds, outcome }) =>
      repo.setOutcomes(
        unitIds.map((unit_id) => ({ unit_id, outcome })),
        'user',
      ),
    'org.run': async (op) => {
      const level = op.level === 'topic' ? repo.org.topics : repo.org.domains;
      switch (op.op) {
        case 'create':
          return level.create(op.name);
        case 'rename':
          await level.rename(op.id, op.name);
          return null;
        case 'remove':
          await level.remove(op.id);
          return null;
        case 'add':
          await level.add(op.id, op.member);
          return null;
        case 'exclude':
          await level.exclude(op.id, op.member);
          return null;
      }
    },
    'search.progress': async (status) => {
      await browser.storage.local.set({ [SEARCH_STATUS_KEY]: status });
    },
    'tab.ensureScript': ({ tabId, url }) => injectIntoTab(tabId, url),
  });
});
