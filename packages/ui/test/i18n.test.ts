import { describe, expect, it } from 'vitest';
import { extractKeys, SERVER_EN } from '@meshwiki/schema';
import { UI_EN } from '../src/i18n.en';

declare global {
  interface ImportMeta {
    glob(pattern: string, opts: { query: '?raw'; import: 'default'; eager: true }): Record<string, string>;
  }
}
const SOURCES = import.meta.glob('../src/**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true });

describe('界面多语言', () => {
  it('共用界面的每条文字都有英文', () => {
    const missing: string[] = [];
    for (const [f, src] of Object.entries(SOURCES)) for (const k of extractKeys(src)) if (!(k in UI_EN) && !(k in SERVER_EN)) missing.push(`${f}: ${k}`);
    expect(Object.keys(SOURCES).length).toBeGreaterThan(10);
    expect(missing).toEqual([]);
  });
});
