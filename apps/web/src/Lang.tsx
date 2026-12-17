import { langStore, type Appearance, type Lang } from '@meshwiki/schema';
import { useLang } from '@meshwiki/ui';
import { t } from './i18n';

const saveMe = (body: object) =>
  void fetch('/v1/me', { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-mw-csrf': '1' }, body: JSON.stringify(body) }).catch(() => {});

/** 切换界面语言：保存在本浏览器；已登录时同时保存到账号（扩展、MeshChat 也会用这个选择） */
export function setUiLang(lang: Lang, signedIn: boolean) {
  langStore.set(lang);
  if (signedIn) saveMe({ ui_lang: lang });
}

/** 外观（页面风格、明暗）已在本页生效后：保存到账号（扩展、MeshChat 也会用这个选择） */
export function saveAppearance(patch: Partial<Appearance>) {
  saveMe({ ...(patch.theme ? { ui_theme: patch.theme } : {}), ...(patch.mode ? { ui_mode: patch.mode } : {}) });
}

/** 顶栏上的语言切换按钮：中文 ⇄ English */
export function LangToggle({ signedIn }: { signedIn: boolean }) {
  const lang = useLang();
  const next: Lang = lang === 'zh' ? 'en' : 'zh';
  return (
    <button onClick={() => setUiLang(next, signedIn)} title={t('切换界面语言')} aria-label={t('切换界面语言')} className="rounded px-1.5 py-0.5 text-xs text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-900">
      {lang === 'zh' ? 'EN' : '中文'}
    </button>
  );
}
