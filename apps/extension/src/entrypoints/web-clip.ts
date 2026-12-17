import { clipToCaptured, extractWebClip, type ClipMode } from '@meshwiki/capture';
import { initLang, t, tx } from '../lib/i18n';
import { call } from '../lib/bus';

/**
 * 按需注入的网页摘录脚本（右键菜单 / 侧边栏按钮触发，借助 activeTab 或用户授予的站点权限）。
 * 注入前后台先把模式写入 window.__meshwikiClipMode。
 */
export default defineUnlistedScript(async () => {
  const mode: ClipMode = (window as unknown as { __meshwikiClipMode?: ClipMode }).__meshwikiClipMode ?? 'page';
  await initLang().catch(() => {});
  try {
    const clip = extractWebClip(document, mode);
    if (!clip.items.length) {
      toast(clip.warnings[0] ? tx(clip.warnings[0]) : t('没有可保存的内容'), true);
      return;
    }
    const r = await call('clip.submit', { conversation: clipToCaptured(clip) });
    toast(r.inserted ? (r.unchanged ? t`已保存到 MeshWiki：${r.inserted} 段（${r.unchanged} 段此前已保存）` : t`已保存到 MeshWiki：${r.inserted} 段`) : t('这些内容此前已保存过'));
  } catch (e) {
    toast(t`保存失败：${e instanceof Error ? e.message : String(e)}`, true);
  }
});

/** 页面右下角的轻量提示（右键保存时侧边栏可能没打开） */
function toast(text: string, warn = false) {
  const el = document.createElement('div');
  el.textContent = `MeshWiki · ${text}`;
  el.setAttribute('role', 'status');
  Object.assign(el.style, {
    position: 'fixed',
    right: '16px',
    bottom: '16px',
    zIndex: '2147483647',
    maxWidth: '360px',
    padding: '8px 12px',
    borderRadius: '8px',
    font: '13px/1.5 system-ui, -apple-system, "PingFang SC", sans-serif',
    color: '#fff',
    background: warn ? '#b45309' : '#18181b',
    boxShadow: '0 4px 16px rgba(0,0,0,.2)',
    transition: 'opacity .3s',
  } satisfies Partial<CSSStyleDeclaration>);
  document.documentElement.appendChild(el);
  setTimeout(() => (el.style.opacity = '0'), 2500);
  setTimeout(() => el.remove(), 2900);
}
