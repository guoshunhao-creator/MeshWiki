import { SERVER_VALUES } from './i18n-server';

/**
 * 界面多语言（中文 / 英文）。
 * - 源文字就是中文：代码里写 t('删除') 或 t`用于 ${n} 个群`，中文界面原样显示；
 * - 英文词典以中文为键：{ '删除': 'Delete', '用于 {0} 个群': 'Used by {0} groups' }，也可以写成函数处理单复数；
 * - 词典里没有的文字原样显示中文（各前端有测试检查遗漏）；
 * - tx() 翻译“整段已生成的文字”（服务器返回的错误、群里的系统消息）：先整句匹配，再按含 {n} 的模板匹配。
 * 当前语言是全局单例（同一页面里各包共用），切换时通知订阅者重新渲染。
 */

export type Lang = 'zh' | 'en';
export const LANGS: readonly { id: Lang; label: string }[] = [
  { id: 'zh', label: '中文' },
  { id: 'en', label: 'English' },
];
/** 缺省语言：中文（界面没有保存选择时按浏览器语言；AI 回复与纪要缺省中文） */
export const DEFAULT_LANG: Lang = 'zh';
export const isLang = (v: unknown): v is Lang => v === 'zh' || v === 'en';

export type DictValue = string | ((...v: never[]) => string);
export type Dict = Record<string, DictValue>;

/** 浏览器里保存语言选择的键（localStorage 与 Cookie 同名；服务器渲染的页面读 Cookie） */
export const LANG_KEY = 'mw_lang';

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

/** 浏览器 / 请求头的语言偏好 → 界面语言：中文环境（或无法判断）用中文，其他语言环境用英文 */
export function langFromPrefs(prefs: readonly string[] | string | null | undefined): Lang {
  const list = typeof prefs === 'string' ? prefs.split(',').map((x) => x.split(';')[0]!.trim()) : (prefs ?? []);
  const first = list.find(Boolean)?.toLowerCase();
  if (!first) return DEFAULT_LANG;
  return first.startsWith('zh') ? 'zh' : 'en';
}

function initialLang(): Lang {
  try {
    const v = storage()?.getItem(LANG_KEY);
    if (isLang(v)) return v;
  } catch {
    /* 无法读取：按浏览器语言 */
  }
  // 只在浏览器里按浏览器语言（Node 环境的 navigator 不代表用户偏好）
  if (!(globalThis as { document?: unknown }).document) return DEFAULT_LANG;
  const nav = (globalThis as { navigator?: { languages?: readonly string[]; language?: string } }).navigator;
  return langFromPrefs(nav?.languages?.length ? nav.languages : nav?.language ? [nav.language] : null);
}

let current: Lang = initialLang();
const listeners = new Set<() => void>();

/** 当前界面语言（全局） */
export const langStore = {
  get: (): Lang => current,
  /** 切换语言：保存到 localStorage 与 Cookie（persist=false 只改当前页面） */
  set(lang: Lang, persist = true) {
    if (!isLang(lang)) return;
    if (persist) {
      try {
        storage()?.setItem(LANG_KEY, lang);
        const doc = (globalThis as { document?: { cookie: string } }).document;
        if (doc && typeof location !== 'undefined' && location.protocol.startsWith('http')) doc.cookie = `${LANG_KEY}=${lang}; path=/; max-age=31536000; samesite=lax`;
      } catch {
        /* 保存失败只影响下次打开 */
      }
    }
    if (lang === current) return;
    current = lang;
    for (const f of listeners) f();
  },
  subscribe(f: () => void) {
    listeners.add(f);
    return () => void listeners.delete(f);
  },
};

/** 文字的键：模板的各段以 {0} {1} … 连接 */
export function keyOf(s: TemplateStringsArray | string): string {
  if (typeof s === 'string') return s;
  let k = s[0] ?? '';
  for (let i = 1; i < s.length; i++) k += `{${i - 1}}${s[i]}`;
  return k;
}

const fill = (tpl: string, vals: readonly unknown[]) => tpl.replace(/\{(\d+)\}/g, (m, i: string) => (Number(i) < vals.length ? String(vals[Number(i)]) : m));

export type T = (s: TemplateStringsArray | string, ...vals: unknown[]) => string;

/**
 * 生成翻译函数。dicts 为英文词典（按顺序查找，前面的优先）。
 * t：翻译源代码里的固定文字；tx：翻译整段生成的文字（找不到原样返回）。
 * values：模板里的占位值（如套餐名、“开启 / 关闭”、采集方式）可翻译的词；不在其中的值（人名、标题等）原样保留。
 */
export function makeT(dicts: readonly Dict[], values: readonly Dict[] = [SERVER_VALUES]): { t: T; tx: (text: string) => string; lookup: (key: string) => DictValue | undefined } {
  const lookup = (key: string): DictValue | undefined => {
    for (const d of dicts) {
      const v = d[key];
      if (v !== undefined) return v;
    }
    return undefined;
  };
  const t: T = (s, ...vals) => {
    const key = keyOf(s);
    if (current !== 'zh') {
      const v = lookup(key);
      if (typeof v === 'function') return (v as (...a: unknown[]) => string)(...vals);
      if (typeof v === 'string') return fill(v, vals);
    }
    return fill(key, vals);
  };

  // 模板匹配：含 {n} 的键编成正则（懒加载，结果缓存）
  let patterns: { re: RegExp; v: DictValue; order: number[] }[] | null = null;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const buildPatterns = () => {
    const list: { re: RegExp; v: DictValue; order: number[] }[] = [];
    const seen = new Set<string>();
    for (const d of dicts)
      for (const [k, v] of Object.entries(d)) {
        if (seen.has(k) || !/\{\d+\}/.test(k)) continue;
        seen.add(k);
        const order: number[] = [];
        const src = k
          .split(/(\{\d+\})/)
          .map((p) => {
            const m = /^\{(\d+)\}$/.exec(p);
            if (!m) return esc(p);
            order.push(Number(m[1]));
            return '([\\s\\S]*?)';
          })
          .join('');
        list.push({ re: new RegExp(`^${src}$`), v, order });
      }
    // 固定文字多的模板优先（更具体）
    return list.sort((a, b) => b.re.source.length - a.re.source.length);
  };
  const value = (v: string): string => {
    for (const d of values) {
      const x = d[v];
      if (typeof x === 'string') return x;
    }
    // 值本身也可能是一句模板生成的文字（如“，2 段此前已保存”）
    return /[\u3400-\u9fff]/.test(v) && v.length > 1 && /^[，；、（ ·]/.test(v) ? tx(v) : v;
  };
  const tx = (text: string): string => {
    if (current === 'zh' || !text) return text;
    const v = lookup(text);
    if (typeof v === 'string') return v;
    if (typeof v === 'function') return (v as () => string)();
    patterns ??= buildPatterns();
    for (const p of patterns) {
      const m = p.re.exec(text);
      if (!m) continue;
      const vals: string[] = [];
      p.order.forEach((idx, gi) => (vals[idx] = value(m[gi + 1] ?? '')));
      return typeof p.v === 'function' ? (p.v as (...a: unknown[]) => string)(...vals) : fill(p.v, vals);
    }
    return text;
  };
  return { t, tx, lookup };
}

/** 源文件里 t('…') / t`…` 的键（给各包的“词典是否齐全”测试用；只识别字面量） */
export function extractKeys(source: string): string[] {
  const keys: string[] = [];
  const unq = (s: string) => s.replace(/\\(['"`\\])/g, '$1').replace(/\\n/g, '\n');
  for (const m of source.matchAll(/\bt\('((?:[^'\\\n]|\\.)*)'\)/g)) keys.push(unq(m[1]!));
  for (const m of source.matchAll(/\btx?\("((?:[^"\\\n]|\\.)*)"\)/g)) keys.push(unq(m[1]!));
  for (const m of source.matchAll(/\bt`((?:[^`\\]|\\.)*)`/g)) {
    // 模板里 ${…} 换成 {n}（表达式里不再嵌套反引号）
    let i = 0;
    let out = '';
    const s = m[1]!;
    for (let p = 0; p < s.length; ) {
      if (s[p] === '$' && s[p + 1] === '{') {
        let d = 1;
        let q = p + 2;
        while (q < s.length && d) {
          if (s[q] === '{') d++;
          else if (s[q] === '}') d--;
          q++;
        }
        out += `{${i++}}`;
        p = q;
      } else if (s[p] === '\\') {
        const c = s[p + 1] ?? '';
        out += c === 'n' ? '\n' : c === 't' ? '\t' : c;
        p += 2;
      } else out += s[p++];
    }
    keys.push(out);
  }
  return keys;
}


/** 当前语言下 AI 回复 / 纪要语言的说明 */
export const AI_LANG_LABEL: Record<Lang, string> = { zh: '中文', en: 'English' };
