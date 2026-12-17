import { describe, expect, it } from 'vitest';

declare global {
  interface ImportMeta {
    glob(pattern: string, opts: { query: '?raw'; import: 'default'; eager: true }): Record<string, string>;
  }
}
const SOURCES = import.meta.glob('../src/**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true });

/** 从入口出发，沿相对路径的 import 找出所有用到的文件；返回其中引用了 react 的文件 */
function reactImporters(entry: string): string[] {
  const seen = new Set<string>();
  const bad: string[] = [];
  const resolve = (from: string, spec: string) => {
    const base = from.replace(/[^/]+$/, '') + spec;
    const parts: string[] = [];
    for (const p of base.split('/')) {
      if (p === '..') parts.pop();
      else if (p !== '.') parts.push(p);
    }
    const path = parts.join('/').replace(/^src/, '../src');
    return [path, `${path}.ts`, `${path}.tsx`, `${path}/index.ts`].find((c) => c in SOURCES);
  };
  const walk = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = SOURCES[file]!;
    if (/from ['"]react(-dom)?(\/[^'"]*)?['"]/.test(src)) bad.push(file);
    for (const m of src.matchAll(/(?:import|export)[^'"]*?from ['"](\.[^'"]+)['"]/g)) {
      const next = resolve(file.replace(/^\.\.\//, ''), m[1]!);
      if (next) walk(next);
    }
  };
  walk(entry);
  return bad;
}

describe('服务器可用的纯逻辑入口', () => {
  // 服务器经 @meshwiki/share 使用这些入口；生产环境只安装服务器依赖，没有 React
  it.each(['../src/genui/index.ts', '../src/followup.ts', '../src/export-doc.ts', '../src/thread.ts', '../src/terms.ts', '../src/genui/to-text.ts'])('%s 不依赖 React', (entry) => {
    expect(entry in SOURCES).toBe(true);
    expect(reactImporters(entry)).toEqual([]);
  });
});
