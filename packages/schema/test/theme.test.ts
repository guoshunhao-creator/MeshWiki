import { describe, expect, it } from 'vitest';
import { appearanceFrom, DEFAULT_APPEARANCE, isThemeId, isThemeMode, themeStore } from '../src/theme';

describe('页面风格', () => {
  it('缺省为商务蓝、跟随系统；只接受有效的风格与明暗', () => {
    expect(themeStore.get()).toEqual(DEFAULT_APPEARANCE);
    expect(isThemeId('paper')).toBe(true);
    expect(isThemeId('neon')).toBe(false);
    expect(isThemeMode('dark')).toBe(true);
    expect(isThemeMode(null)).toBe(false);
  });
  it('修改只改传入的项，并通知订阅者；账号字段里的无效值被忽略', () => {
    let n = 0;
    const off = themeStore.subscribe(() => n++);
    themeStore.set({ theme: 'ink' }, false);
    expect(themeStore.get()).toEqual({ theme: 'ink', mode: 'system' });
    themeStore.set({ theme: 'ink' }, false); // 没有变化不通知
    themeStore.set(appearanceFrom({ ui_theme: 'neon', ui_mode: 'dark' }), false);
    expect(themeStore.get()).toEqual({ theme: 'ink', mode: 'dark' });
    expect(n).toBe(2);
    off();
  });
});
