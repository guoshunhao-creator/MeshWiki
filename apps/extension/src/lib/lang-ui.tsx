import { Fragment, useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { langStore, type Lang } from '@meshwiki/schema';
import { getSession, saveUiLang } from './account';
import { initLang, setExtLang, t } from './i18n';
import { initExtTheme } from './theme';
import { initTheme } from '@meshwiki/ui';

export const useLang = () => useSyncExternalStore(langStore.subscribe, langStore.get);

/**
 * 页面根：读取扩展存储里的语言与页面风格并监听变化；切换语言时整页重新渲染。
 * keepState：只重新渲染、不重建页面（分享编辑器里正在编辑的内容不丢失）
 */
export function LangRoot({ children, keepState = false }: { children: ReactNode; keepState?: boolean }) {
  initTheme();
  const lang = useLang();
  useEffect(() => {
    void initLang();
    void initExtTheme();
  }, []);
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  return <Fragment key={keepState ? 'root' : lang}>{children}</Fragment>;
}

/** 语言切换按钮：中文 ⇄ English；已登录时同时保存到账号（云端网页与 MeshChat 也用这个选择） */
export function LangToggle({ className = '' }: { className?: string }) {
  const lang = useLang();
  const next: Lang = lang === 'zh' ? 'en' : 'zh';
  return (
    <button
      onClick={async () => {
        await setExtLang(next);
        if (await getSession()) void saveUiLang(next).catch(() => {});
      }}
      title={t('切换界面语言')}
      aria-label={t('切换界面语言')}
      className={`rounded px-1.5 py-0.5 text-xs text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800 ${className}`}
    >
      {lang === 'zh' ? 'EN' : '中文'}
    </button>
  );
}
