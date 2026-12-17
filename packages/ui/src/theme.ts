import { useSyncExternalStore } from 'react';
import { themeStore, type Appearance } from '@meshwiki/schema';

/**
 * 把外观应用到页面：<html data-theme="…">，深色时加 class="dark"（跟随系统时监听系统设置变化）。
 * 各前端入口在渲染前调用一次 initTheme()（重复调用无副作用）。样式见 ./theme.css。
 */
let started = false;
const darkQuery = () => (typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null);

export function resolvedDark(a: Appearance = themeStore.get()): boolean {
  return a.mode === 'dark' || (a.mode === 'system' && !!darkQuery()?.matches);
}

function apply() {
  if (typeof document === 'undefined') return;
  const a = themeStore.get();
  const el = document.documentElement;
  el.dataset.theme = a.theme;
  el.classList.toggle('dark', resolvedDark(a));
}

export function initTheme() {
  if (started || typeof document === 'undefined') return;
  started = true;
  apply();
  themeStore.subscribe(apply);
  darkQuery()?.addEventListener('change', apply);
}

/** 当前外观（修改时重新渲染） */
export const useAppearance = () => useSyncExternalStore(themeStore.subscribe, themeStore.get);
