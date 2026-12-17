/**
 * 页面风格与明暗（外观）。
 * - 风格（theme）决定主色、中性色的冷暖、圆角与标题字体；每套风格都有浅色、深色两版；
 * - 明暗（mode）：跟随系统 / 浅色 / 深色；
 * 当前外观是全局单例（同一页面里各包共用），保存在 localStorage 与 Cookie（服务器渲染的页面读 Cookie），
 * 登录后另存到账号（accounts.ui_theme / ui_mode），换设备、扩展与网页之间保持一致。
 * 只管状态；把外观应用到页面（<html data-theme class="dark">）在 @meshwiki/ui 的 initTheme。
 */

export type ThemeId = 'blue' | 'ink' | 'paper' | 'teal';
export type ThemeMode = 'system' | 'light' | 'dark';
export interface Appearance {
  theme: ThemeId;
  mode: ThemeMode;
}

export const THEME_IDS: readonly ThemeId[] = ['blue', 'ink', 'paper', 'teal'];
export const THEME_MODES: readonly ThemeMode[] = ['system', 'light', 'dark'];
export const DEFAULT_APPEARANCE: Appearance = { theme: 'blue', mode: 'system' };

export const isThemeId = (v: unknown): v is ThemeId => typeof v === 'string' && (THEME_IDS as readonly string[]).includes(v);
export const isThemeMode = (v: unknown): v is ThemeMode => typeof v === 'string' && (THEME_MODES as readonly string[]).includes(v);

/** 浏览器里保存外观的键（localStorage 与 Cookie 同名） */
export const THEME_KEY = 'mw_theme';
export const MODE_KEY = 'mw_mode';

interface MiniStorage {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}
const storage = (): MiniStorage | null => {
  try {
    return (globalThis as { localStorage?: MiniStorage }).localStorage ?? null;
  } catch {
    return null;
  }
};

function initial(): Appearance {
  const a = { ...DEFAULT_APPEARANCE };
  try {
    const s = storage();
    const th = s?.getItem(THEME_KEY);
    const md = s?.getItem(MODE_KEY);
    if (isThemeId(th)) a.theme = th;
    if (isThemeMode(md)) a.mode = md;
  } catch {
    /* 无法读取：用缺省 */
  }
  return a;
}

let current: Appearance = initial();
const listeners = new Set<() => void>();

function save(a: Appearance) {
  try {
    const s = storage();
    s?.setItem(THEME_KEY, a.theme);
    s?.setItem(MODE_KEY, a.mode);
    const doc = (globalThis as { document?: { cookie: string } }).document;
    if (doc && typeof location !== 'undefined' && location.protocol.startsWith('http')) {
      doc.cookie = `${THEME_KEY}=${a.theme}; path=/; max-age=31536000; samesite=lax`;
      doc.cookie = `${MODE_KEY}=${a.mode}; path=/; max-age=31536000; samesite=lax`;
    }
  } catch {
    /* 保存失败只影响下次打开 */
  }
}

/** 当前外观（全局） */
export const themeStore = {
  get: (): Appearance => current,
  /** 修改外观（只改传入的项）：保存到 localStorage 与 Cookie（persist=false 只改当前页面） */
  set(patch: Partial<Appearance>, persist = true) {
    const next: Appearance = {
      theme: isThemeId(patch.theme) ? patch.theme : current.theme,
      mode: isThemeMode(patch.mode) ? patch.mode : current.mode,
    };
    if (persist) save(next);
    if (next.theme === current.theme && next.mode === current.mode) return;
    current = next;
    for (const f of listeners) f();
  },
  subscribe(f: () => void) {
    listeners.add(f);
    return () => void listeners.delete(f);
  },
};

/** 从账号字段取外观（无效值忽略） */
export function appearanceFrom(a: { ui_theme?: unknown; ui_mode?: unknown } | null | undefined): Partial<Appearance> {
  const p: Partial<Appearance> = {};
  if (isThemeId(a?.ui_theme)) p.theme = a.ui_theme;
  if (isThemeMode(a?.ui_mode)) p.mode = a.ui_mode;
  return p;
}
