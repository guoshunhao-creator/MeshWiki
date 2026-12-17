import type { HighlighterCore, LanguageInput } from '@shikijs/core';

/**
 * 代码高亮（Shiki）。
 * - 使用 JavaScript 正则引擎：不需要 WebAssembly，扩展页面的默认内容安全策略下可用。
 * - 只打包 AI 回答中常见的语言，按需加载；其他语言按纯文本显示。
 */
const LANGS: Record<string, LanguageInput> = {
  shellscript: () => import('@shikijs/langs/shellscript'),
  powershell: () => import('@shikijs/langs/powershell'),
  javascript: () => import('@shikijs/langs/javascript'),
  typescript: () => import('@shikijs/langs/typescript'),
  jsx: () => import('@shikijs/langs/jsx'),
  tsx: () => import('@shikijs/langs/tsx'),
  json: () => import('@shikijs/langs/json'),
  jsonc: () => import('@shikijs/langs/jsonc'),
  python: () => import('@shikijs/langs/python'),
  java: () => import('@shikijs/langs/java'),
  kotlin: () => import('@shikijs/langs/kotlin'),
  go: () => import('@shikijs/langs/go'),
  rust: () => import('@shikijs/langs/rust'),
  c: () => import('@shikijs/langs/c'),
  cpp: () => import('@shikijs/langs/cpp'),
  csharp: () => import('@shikijs/langs/csharp'),
  php: () => import('@shikijs/langs/php'),
  ruby: () => import('@shikijs/langs/ruby'),
  swift: () => import('@shikijs/langs/swift'),
  lua: () => import('@shikijs/langs/lua'),
  r: () => import('@shikijs/langs/r'),
  sql: () => import('@shikijs/langs/sql'),
  html: () => import('@shikijs/langs/html'),
  css: () => import('@shikijs/langs/css'),
  scss: () => import('@shikijs/langs/scss'),
  vue: () => import('@shikijs/langs/vue'),
  xml: () => import('@shikijs/langs/xml'),
  yaml: () => import('@shikijs/langs/yaml'),
  toml: () => import('@shikijs/langs/toml'),
  ini: () => import('@shikijs/langs/ini'),
  markdown: () => import('@shikijs/langs/markdown'),
  latex: () => import('@shikijs/langs/latex'),
  diff: () => import('@shikijs/langs/diff'),
  dockerfile: () => import('@shikijs/langs/dockerfile'),
  make: () => import('@shikijs/langs/make'),
  nginx: () => import('@shikijs/langs/nginx'),
};

const ALIAS: Record<string, string> = {
  sh: 'shellscript', bash: 'shellscript', zsh: 'shellscript', shell: 'shellscript', console: 'shellscript', terminal: 'shellscript',
  ps1: 'powershell', pwsh: 'powershell',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', node: 'javascript',
  ts: 'typescript', mts: 'typescript',
  py: 'python', python3: 'python',
  kt: 'kotlin', golang: 'go', rs: 'rust',
  h: 'c', 'c++': 'cpp', hpp: 'cpp', cc: 'cpp', cs: 'csharp', 'c#': 'csharp',
  rb: 'ruby', htm: 'html', svg: 'xml',
  yml: 'yaml', conf: 'ini', cfg: 'ini', md: 'markdown', tex: 'latex',
  patch: 'diff', docker: 'dockerfile', makefile: 'make',
};

export function resolveLang(lang: string | undefined | null): string | null {
  if (!lang) return null;
  const k = lang.trim().toLowerCase();
  const id = ALIAS[k] ?? k;
  return id in LANGS ? id : null;
}

let highlighter: Promise<HighlighterCore> | null = null;

function getHighlighter(): Promise<HighlighterCore> {
  highlighter ??= Promise.all([import('@shikijs/core'), import('@shikijs/engine-javascript')]).then(([core, engine]) =>
    core.createHighlighterCore({
      themes: [import('@shikijs/themes/github-light'), import('@shikijs/themes/github-dark')],
      langs: [],
      engine: engine.createJavaScriptRegexEngine(),
    }),
  );
  return highlighter;
}

/** 返回高亮后的 HTML（同时带浅色、深色两套颜色变量）；不支持的语言返回 null，由调用方显示纯文本 */
export async function highlight(code: string, lang: string | undefined | null): Promise<string | null> {
  const id = resolveLang(lang);
  if (!id) return null;
  try {
    const h = await getHighlighter();
    if (!h.getLoadedLanguages().includes(id)) await h.loadLanguage(LANGS[id]!);
    return h.codeToHtml(code, { lang: id, themes: { light: 'github-light', dark: 'github-dark' }, defaultColor: false });
  } catch {
    return null;
  }
}
