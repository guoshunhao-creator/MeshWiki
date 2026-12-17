import { matchBrace } from './expr';

/**
 * ChatGPT 生成式 UI 模板解析（容错）。
 * 语法 = 类 HTML 标签 + JSX 风格属性（name={表达式}）+ Svelte 风格块（{#each} {#if} {:else} {@body}）。
 */

export type Attr = { kind: 'str'; v: string } | { kind: 'expr'; src: string } | { kind: 'bool' };

export type UiNode =
  | { t: 'el'; tag: string; attrs: Array<[string, Attr]>; children: UiNode[]; raw?: string }
  | { t: 'text'; v: string }
  | { t: 'expr'; src: string }
  | { t: 'each'; list: string; item: string; index: string | null; children: UiNode[] }
  | { t: 'if'; branches: Array<{ cond: string | null; children: UiNode[] }> }
  | { t: 'state'; name: string; setter: string; init: string }
  | { t: 'const'; name: string; src: string };

type Stop = { kind: 'close'; name: string } | { kind: 'block'; v: string } | { kind: 'eof' };

/** 内容按原文读取、不再解析的标签 */
const RAW_TAGS = new Set(['script', 'style', 'WritingBlock']);
const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'wbr']);

export class TemplateParser {
  pos: number;
  private stack: string[] = [];
  private pending: Stop | null = null;

  constructor(private src: string, start = 0) {
    this.pos = start;
  }

  /** 解析 pos 处的一个元素；返回元素与是否正常闭合 */
  element(): { node: UiNode; closed: boolean } {
    const s = this.src;
    const m = /^<([A-Za-z][\w.:-]*)/.exec(s.slice(this.pos, this.pos + 100));
    if (!m) throw new Error('不是元素');
    const tag = m[1]!;
    this.pos += m[0].length;
    const attrs: Array<[string, Attr]> = [];
    let selfClose = false;
    for (;;) {
      while (/\s/.test(s[this.pos] ?? '')) this.pos++;
      if (this.pos >= s.length) throw new Error('标签未结束');
      if (s.startsWith('/>', this.pos)) {
        this.pos += 2;
        selfClose = true;
        break;
      }
      if (s[this.pos] === '>') {
        this.pos++;
        break;
      }
      if (s[this.pos] === '{') {
        // {...spread}：忽略
        this.pos = matchBrace(s, this.pos + 1) + 1;
        continue;
      }
      const nm = /^[^\s=/>{}"']+/.exec(s.slice(this.pos, this.pos + 200));
      if (!nm) throw new Error('属性名无效');
      this.pos += nm[0].length;
      while (/[ \t]/.test(s[this.pos] ?? '')) this.pos++;
      if (s[this.pos] !== '=') {
        attrs.push([nm[0], { kind: 'bool' }]);
        continue;
      }
      this.pos++;
      while (/[ \t]/.test(s[this.pos] ?? '')) this.pos++;
      const q = s[this.pos];
      if (q === '"' || q === "'") {
        const end = s.indexOf(q, this.pos + 1);
        if (end < 0) throw new Error('属性值未结束');
        attrs.push([nm[0], { kind: 'str', v: s.slice(this.pos + 1, end) }]);
        this.pos = end + 1;
      } else if (q === '{') {
        const end = matchBrace(s, this.pos + 1);
        attrs.push([nm[0], { kind: 'expr', src: s.slice(this.pos + 1, end) }]);
        this.pos = end + 1;
      } else {
        const v = /^[^\s>]+/.exec(s.slice(this.pos))?.[0] ?? '';
        attrs.push([nm[0], { kind: 'str', v }]);
        this.pos += v.length;
      }
    }
    if (selfClose || VOID_TAGS.has(tag)) return { node: { t: 'el', tag, attrs, children: [] }, closed: true };

    if (RAW_TAGS.has(tag)) {
      const end = s.indexOf(`</${tag}>`, this.pos);
      if (end < 0) return { node: { t: 'el', tag, attrs, children: [], raw: s.slice(this.pos) }, closed: false };
      const raw = s.slice(this.pos, end);
      this.pos = end + tag.length + 3;
      return { node: { t: 'el', tag, attrs, children: [], raw }, closed: true };
    }

    this.stack.push(tag);
    const { nodes, stop } = this.children();
    this.stack.pop();
    let closed = false;
    if (stop.kind === 'close' && stop.name === tag) closed = true;
    else if (stop.kind !== 'eof') this.pending = stop; // 祖先的闭合标签或块结束：本元素隐式闭合，交给上层处理
    return { node: { t: 'el', tag, attrs, children: nodes }, closed };
  }

  private children(): { nodes: UiNode[]; stop: Stop } {
    const s = this.src;
    const nodes: UiNode[] = [];
    let text = '';
    const flush = () => {
      if (text) nodes.push({ t: 'text', v: text });
      text = '';
    };
    for (;;) {
      if (this.pending) {
        const stop = this.pending;
        this.pending = null;
        flush();
        return { nodes, stop };
      }
      if (this.pos >= s.length) {
        flush();
        return { nodes, stop: { kind: 'eof' } };
      }
      const c = s[this.pos]!;
      if (c === '<') {
        if (s.startsWith('</', this.pos)) {
          const end = s.indexOf('>', this.pos);
          const name = s.slice(this.pos + 2, end < 0 ? s.length : end).trim();
          this.pos = end < 0 ? s.length : end + 1;
          if (this.stack.includes(name)) {
            flush();
            return { nodes, stop: { kind: 'close', name } };
          }
          continue; // 多余的闭合标签：忽略
        }
        if (s.startsWith('<!--', this.pos)) {
          const end = s.indexOf('-->', this.pos);
          this.pos = end < 0 ? s.length : end + 3;
          continue;
        }
        if (/[A-Za-z]/.test(s[this.pos + 1] ?? '')) {
          flush();
          nodes.push(this.element().node);
          continue;
        }
      } else if (c === '{') {
        const end = matchBrace(s, this.pos + 1);
        const body = s.slice(this.pos + 1, end).trim();
        this.pos = end + 1;
        if (body.startsWith(':') || body.startsWith('/')) {
          flush();
          return { nodes, stop: { kind: 'block', v: body } };
        }
        flush();
        if (body.startsWith('#each')) nodes.push(this.each(body));
        else if (body.startsWith('#if')) nodes.push(this.ifBlock(body.slice(3).trim()));
        else if (body.startsWith('@')) {
          const decl = parseDecl(body);
          if (decl) nodes.push(decl);
        } else if (body) nodes.push({ t: 'expr', src: body });
        continue;
      }
      text += c;
      this.pos++;
    }
  }

  private each(body: string): UiNode {
    const m = /^#each\s+([\s\S]+?)\s+as\s+([\w$]+|\{[^}]*\}|\[[^\]]*\])\s*(?:,\s*([\w$]+))?\s*(?:\([\s\S]*\))?$/.exec(body);
    if (!m) throw new Error('#each 语法无法识别');
    const { nodes, stop } = this.children();
    this.expectBlock(stop, '/each');
    return { t: 'each', list: m[1]!, item: m[2]!, index: m[3] ?? null, children: nodes };
  }

  private ifBlock(cond: string): UiNode {
    const branches: Array<{ cond: string | null; children: UiNode[] }> = [];
    let cur: string | null = cond;
    for (;;) {
      const { nodes, stop } = this.children();
      branches.push({ cond: cur, children: nodes });
      if (stop.kind === 'block' && stop.v.startsWith(':else')) {
        const rest = stop.v.slice(5).trim();
        cur = rest.startsWith('if') ? rest.slice(2).trim() : null;
        continue;
      }
      this.expectBlock(stop, '/if');
      return { t: 'if', branches };
    }
  }

  private expectBlock(stop: Stop, v: string) {
    if (stop.kind === 'block' && stop.v === v) return;
    if (stop.kind !== 'eof') this.pending = stop;
  }
}

/** {@body const [a, setA] = DIL.useState(初值)} 或 {@const x = 表达式} */
function parseDecl(body: string): UiNode | null {
  const m = /^@(?:body|const)\s+(?:(?:const|let|var)\s+)?(\[\s*([\w$]+)\s*,\s*([\w$]+)\s*\]|[\w$]+)\s*=\s*([\s\S]+?);?$/.exec(body);
  if (!m) return null;
  const rhs = m[4]!.trim();
  if (m[2] && m[3]) {
    const st = /^DIL\.useState\(([\s\S]*)\)$/.exec(rhs);
    if (!st) return null;
    // 去掉第二个参数（如 {key:"version"}）
    const args = st[1]!;
    let depth = 0;
    let cut = args.length;
    for (let i = 0; i < args.length; i++) {
      const c = args[i]!;
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) depth--;
      else if (c === ',' && depth === 0) {
        cut = i;
        break;
      }
    }
    return { t: 'state', name: m[2], setter: m[3], init: args.slice(0, cut).trim() || 'undefined' };
  }
  return { t: 'const', name: m[1]!, src: rhs };
}

// ---------- 切分：普通 Markdown 与组件块 ----------

export type Segment = { kind: 'md'; text: string } | { kind: 'ui'; node: UiNode; raw: string };

/** 行首出现这些标签时，视为组件块 */
const BLOCK_START = /^[ \t]{0,3}<(box|card|row|grid|svg|caption|title|text|divider|icon|button|AsyncImage|WritingBlock|FollowUp|Cite)\b/;
/** 行内出现时直接去掉的组件（引用角标指向 ChatGPT 内部搜索记录，无法还原） */
const INLINE_STRIP = /<Cite\b/g;

export function splitGenUi(md: string): Segment[] {
  const out: Segment[] = [];
  let mdStart = 0;
  let i = 0;
  let fence: string | null = null;
  const pushMd = (end: number) => {
    const text = stripInline(md.slice(mdStart, end));
    if (text.trim()) out.push({ kind: 'md', text });
  };
  while (i < md.length) {
    const nl = md.indexOf('\n', i);
    const le = nl < 0 ? md.length : nl;
    const line = md.slice(i, le);
    if (fence) {
      const f = /^[ \t]{0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (f && f[1]![0] === fence[0] && f[1]!.length >= fence.length) fence = null;
      i = le + 1;
      continue;
    }
    const open = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line);
    if (open) {
      fence = open[1]!;
      i = le + 1;
      continue;
    }
    const m = BLOCK_START.exec(line);
    if (m) {
      const start = i + line.indexOf('<');
      try {
        const p = new TemplateParser(md, start);
        const { node, closed } = p.element();
        if (closed) {
          pushMd(start);
          out.push({ kind: 'ui', node, raw: md.slice(start, p.pos) });
          mdStart = i = p.pos;
          continue;
        }
      } catch {
        /* 解析失败：按普通文字处理 */
      }
    }
    i = le + 1;
  }
  pushMd(md.length);
  return out;
}

/** 去掉行内的引用角标等无法还原的组件 */
export function stripInline(md: string): string {
  if (!md.includes('<Cite')) return md;
  let out = '';
  let last = 0;
  for (const m of md.matchAll(INLINE_STRIP)) {
    const at = m.index;
    if (at < last) continue;
    try {
      const p = new TemplateParser(md, at);
      p.element();
      out += md.slice(last, at).replace(/[ \t]+$/, '');
      last = p.pos;
    } catch {
      /* 保留原文 */
    }
  }
  return out + md.slice(last);
}
