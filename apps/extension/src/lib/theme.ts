import { isThemeId, isThemeMode, MODE_KEY, THEME_KEY, themeStore, type Appearance } from '@meshwiki/schema';
import { initTheme } from '@meshwiki/ui';

/**
 * 扩展里的页面风格：与语言一样保存在扩展存储（各扩展页面之间同步）；扩展页面另存一份在 localStorage，
 * 打开时由 /theme-boot.js 同步读取，不闪烁。
 */
let started = false;
export async function initExtTheme(): Promise<void> {
  initTheme();
  if (started) return;
  started = true;
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const th = changes[THEME_KEY]?.newValue;
    const md = changes[MODE_KEY]?.newValue;
    if (isThemeId(th) || isThemeMode(md)) themeStore.set({ ...(isThemeId(th) ? { theme: th } : {}), ...(isThemeMode(md) ? { mode: md } : {}) });
  });
  const v = await browser.storage.local.get([THEME_KEY, MODE_KEY]);
  const th = v[THEME_KEY];
  const md = v[MODE_KEY];
  themeStore.set({ ...(isThemeId(th) ? { theme: th } : {}), ...(isThemeMode(md) ? { mode: md } : {}) });
}

/** 修改外观（扩展内所有页面生效） */
export async function setExtAppearance(patch: Partial<Appearance>): Promise<void> {
  themeStore.set(patch);
  const a = themeStore.get();
  await browser.storage.local.set({ [THEME_KEY]: a.theme, [MODE_KEY]: a.mode });
}
