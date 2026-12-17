/**
 * ChatGPT 生成式 UI 模板中的表达式求值器（JavaScript 的安全子集）。
 *
 * 支持：字面量（数字、字符串、模板字符串、数组、对象）、变量、成员访问（. [] ?.）、
 * 函数调用、箭头函数、一元 / 二元 / 逻辑 / 三元运算。
 *
 * 安全：内容可能来自他人分享，求值器不使用 eval / new Function；
 * 只能访问模板作用域内的数据、白名单内的全局对象与方法；禁止访问 constructor、__proto__、prototype。
 */

export type Scope = Record<string, unknown>;
export type Compiled = (scope: Scope) => unknown;

type Tok =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'tpl'; parts: string[]; exprs: string[] }
  | { t: 'id'; v: string }
  | { t: 'p'; v: string }
  | { t: 'eof' };

const PUNCT = ['===', '!==', '...', '?.', '??', '=>', '==', '!=', '<=', '>=', '&&', '||', '(', ')', '[', ']', '{', '}', ',', '.', '?', ':', ';', '+', '-', '*', '/', '%', '!', '<', '>', '='];

function readString(src: string, i: number, quote: string): [string, number] {
  let out = '';
  for (i++; i < src.length; i++) {
    const c = src[i]!;
    if (c === quote) return [out, i + 1];
    if (c === '\\') {
      const n = src[++i] ?? '';
      out += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'u' ? String.fromCharCode(parseInt(src.slice(i + 1, (i += 4) + 1), 16)) : n;
    } else out += c;
  }
  throw new Error('字符串未结束');
}

/** 从 start（指向开括号之后）读到匹配的右括号，跳过字符串与模板字符串，返回右括号位置 */
export function matchBrace(src: string, start: number, open = '{', close = '}'): number {
  let depth = 1;
  for (let i = start; i < src.length; i++) {
    const c = src[i]!;
    if (c === '"' || c === "'") i = readString(src, i, c)[1] - 1;
    else if (c === '`') i = readTemplate(src, i).end - 1;
    else if (c === open) depth++;
    else if (c === close && --depth === 0) return i;
  }
  throw new Error('括号不匹配');
}

function readTemplate(src: string, i: number): { parts: string[]; exprs: string[]; end: number } {
  const parts: string[] = [];
  const exprs: string[] = [];
  let cur = '';
  for (i++; i < src.length; i++) {
    const c = src[i]!;
    if (c === '`') {
      parts.push(cur);
      return { parts, exprs, end: i + 1 };
    }
    if (c === '\\') cur += src[++i] ?? '';
    else if (c === '$' && src[i + 1] === '{') {
      const end = matchBrace(src, i + 2);
      parts.push(cur);
      cur = '';
      exprs.push(src.slice(i + 2, end));
      i = end;
    } else cur += c;
  }
  throw new Error('模板字符串未结束');
}

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^(?:0x[0-9a-f]+|\d*\.?\d+(?:e[+-]?\d+)?)/i.exec(src.slice(i))!;
      out.push({ t: 'num', v: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      const [v, end] = readString(src, i, c);
      out.push({ t: 'str', v });
      i = end;
      continue;
    }
    if (c === '`') {
      const r = readTemplate(src, i);
      out.push({ t: 'tpl', parts: r.parts, exprs: r.exprs });
      i = r.end;
      continue;
    }
    const id = /^[A-Za-z_$][\w$]*/.exec(src.slice(i));
    if (id) {
      out.push({ t: 'id', v: id[0] });
      i += id[0].length;
      continue;
    }
    const p = PUNCT.find((x) => src.startsWith(x, i));
    if (!p) throw new Error(`无法识别的字符：${c}`);
    out.push({ t: 'p', v: p });
    i += p.length;
  }
  out.push({ t: 'eof' });
  return out;
}

// ---------- 运行时安全 ----------

const BLOCKED = new Set(['constructor', '__proto__', 'prototype', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__']);
const ARRAY_METHODS = new Set(['map', 'filter', 'join', 'slice', 'includes', 'indexOf', 'concat', 'some', 'every', 'find', 'findIndex', 'at', 'reduce', 'flat', 'toReversed', 'toSorted']);
const STRING_METHODS = new Set(['toUpperCase', 'toLowerCase', 'trim', 'split', 'slice', 'includes', 'indexOf', 'startsWith', 'endsWith', 'repeat', 'padStart', 'padEnd', 'replace', 'replaceAll', 'at', 'concat', 'charAt']);
const NUMBER_METHODS = new Set(['toFixed', 'toString', 'toPrecision', 'toLocaleString']);

/** 用户箭头函数与白名单函数的标记，只有带标记的函数才能被调用 */
const CALLABLE = new WeakSet<object>();
function callable<F extends (...a: never[]) => unknown>(f: F): F {
  CALLABLE.add(f);
  return f;
}

const GLOBALS: Scope = {
  Math: Object.fromEntries(['abs', 'round', 'floor', 'ceil', 'min', 'max', 'sqrt', 'pow', 'sin', 'cos', 'tan', 'atan2', 'PI', 'E'].map((k) => {
    const v = (Math as unknown as Record<string, unknown>)[k];
    return [k, typeof v === 'function' ? callable(v.bind(Math) as (...a: never[]) => unknown) : v];
  })),
  String: callable((v: unknown) => String(v)),
  Number: callable((v: unknown) => Number(v)),
  Boolean: callable((v: unknown) => Boolean(v)),
  Array: {
    isArray: callable((v: unknown) => Array.isArray(v)),
    from: callable((src: unknown, fn?: (v: unknown, i: number) => unknown) => {
      const arr = src && typeof src === 'object' && 'length' in src ? Array.from({ length: Math.min(Number((src as { length: unknown }).length) || 0, 1000) }, (_, i) => (src as Record<number, unknown>)[i]) : [];
      return fn ? arr.map((v, i) => fn(v, i)) : arr;
    }),
  },
  Object: {
    keys: callable((o: unknown) => (o && typeof o === 'object' ? Object.keys(o) : [])),
    values: callable((o: unknown) => (o && typeof o === 'object' ? Object.values(o) : [])),
    entries: callable((o: unknown) => (o && typeof o === 'object' ? Object.entries(o) : [])),
  },
  JSON: { stringify: callable((v: unknown) => JSON.stringify(v)) },
};

function lookup(scope: Scope, name: string): unknown {
  if (name === 'undefined') return undefined;
  if (name in scope) return scope[name];
  return Object.prototype.hasOwnProperty.call(GLOBALS, name) ? GLOBALS[name] : undefined;
}

function getMember(obj: unknown, key: unknown): unknown {
  if (obj === null || obj === undefined) return undefined;
  const k = typeof key === 'number' ? key : String(key);
  if (typeof k === 'string' && BLOCKED.has(k)) throw new Error(`禁止访问 ${k}`);
  if (Array.isArray(obj)) {
    if (k === 'length') return obj.length;
    if (typeof k === 'number' || /^\d+$/.test(k)) return obj[Number(k)];
    if (ARRAY_METHODS.has(k)) return callable((...a: unknown[]) => (Array.prototype as unknown as Record<string, (...x: unknown[]) => unknown>)[k]!.apply(obj, a));
    return undefined;
  }
  if (typeof obj === 'string') {
    if (k === 'length') return obj.length;
    if (typeof k === 'number' || /^\d+$/.test(k)) return obj[Number(k)];
    if (STRING_METHODS.has(k)) return callable((...a: unknown[]) => (String.prototype as unknown as Record<string, (...x: unknown[]) => unknown>)[k]!.apply(obj, a));
    return undefined;
  }
  if (typeof obj === 'number') {
    return NUMBER_METHODS.has(String(k)) ? callable((...a: unknown[]) => (Number.prototype as unknown as Record<string, (...x: unknown[]) => unknown>)[String(k)]!.apply(obj, a)) : undefined;
  }
  if (typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, k)) return (obj as Record<string, unknown>)[k];
  return undefined;
}

function call(fn: unknown, args: unknown[]): unknown {
  if (typeof fn !== 'function' || !CALLABLE.has(fn)) throw new Error('不允许调用的函数');
  return (fn as (...a: unknown[]) => unknown)(...args);
}

/** 宿主提供的函数（如状态设置函数）需经此标记后才能在模板中调用 */
export function allowCall<F extends (...a: never[]) => unknown>(f: F): F {
  return callable(f);
}

// ---------- 解析（直接生成闭包） ----------

class Parser {
  private i = 0;
  constructor(private toks: Tok[]) {}

  private peek(o = 0): Tok {
    return this.toks[this.i + o] ?? { t: 'eof' };
  }
  private next(): Tok {
    return this.toks[this.i++] ?? { t: 'eof' };
  }
  private isP(v: string, o = 0) {
    const t = this.peek(o);
    return t.t === 'p' && t.v === v;
  }
  private eat(v: string) {
    if (!this.isP(v)) throw new Error(`缺少 ${v}`);
    this.i++;
  }

  parseAll(): Compiled {
    const e = this.expr();
    if (this.peek().t !== 'eof') throw new Error('表达式有多余内容');
    return e;
  }

  expr(): Compiled {
    return this.arrowOrTernary();
  }

  /** 尝试解析箭头函数：x => …、(a, b) => …、() => … */
  private arrowOrTernary(): Compiled {
    const t = this.peek();
    if (t.t === 'id' && this.isP('=>', 1)) {
      this.i += 2;
      return this.arrowBody([t.v]);
    }
    if (this.isP('(')) {
      let j = 1;
      const params: string[] = [];
      let ok = true;
      while (!this.isP(')', j)) {
        const p = this.peek(j);
        if (p.t === 'id') params.push(p.v);
        else if (!(p.t === 'p' && p.v === ',')) {
          ok = false;
          break;
        }
        j++;
      }
      if (ok && this.isP('=>', j + 1)) {
        this.i += j + 2;
        return this.arrowBody(params);
      }
    }
    return this.ternary();
  }

  private arrowBody(params: string[]): Compiled {
    let body: Compiled;
    if (this.isP('{')) {
      // 块体：只支持以分号分隔的表达式语句
      this.i++;
      const stmts: Compiled[] = [];
      while (!this.isP('}')) {
        if (this.isP(';')) {
          this.i++;
          continue;
        }
        if (this.peek().t === 'id' && (this.peek() as { v: string }).v === 'return') this.i++;
        stmts.push(this.expr());
      }
      this.eat('}');
      body = (s) => {
        let r: unknown;
        for (const st of stmts) r = st(s);
        return r;
      };
    } else body = this.expr();
    return (scope) =>
      callable((...args: unknown[]) => {
        const inner: Scope = Object.create(scope);
        params.forEach((p, k) => (inner[p] = args[k]));
        return body(inner);
      });
  }

  private ternary(): Compiled {
    const cond = this.binary(0);
    if (!this.isP('?')) return cond;
    this.i++;
    const a = this.expr();
    this.eat(':');
    const b = this.expr();
    return (s) => (cond(s) ? a(s) : b(s));
  }

  private static PREC: Record<string, number> = {
    '??': 1, '||': 1, '&&': 2, '==': 3, '!=': 3, '===': 3, '!==': 3, '<': 4, '>': 4, '<=': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6,
  };

  private binary(minPrec: number): Compiled {
    let left = this.unary();
    for (;;) {
      const t = this.peek();
      const prec = t.t === 'p' ? Parser.PREC[t.v] : undefined;
      if (prec === undefined || prec < minPrec) break;
      this.i++;
      const op = (t as { v: string }).v;
      const right = this.binary(prec + 1);
      const l = left;
      left = (s) => {
        if (op === '&&') return l(s) && right(s);
        if (op === '||') return l(s) || right(s);
        if (op === '??') return l(s) ?? right(s);
        const a = l(s) as never;
        const b = right(s) as never;
        switch (op) {
          case '==': return a == b;
          case '!=': return a != b;
          case '===': return a === b;
          case '!==': return a !== b;
          case '<': return a < b;
          case '>': return a > b;
          case '<=': return a <= b;
          case '>=': return a >= b;
          case '+': return (a as number) + (b as number);
          case '-': return (a as number) - (b as number);
          case '*': return (a as number) * (b as number);
          case '/': return (a as number) / (b as number);
          default: return (a as number) % (b as number);
        }
      };
    }
    return left;
  }

  private unary(): Compiled {
    const t = this.peek();
    if (t.t === 'p' && (t.v === '!' || t.v === '-' || t.v === '+')) {
      this.i++;
      const e = this.unary();
      return t.v === '!' ? (s) => !e(s) : t.v === '-' ? (s) => -(e(s) as number) : (s) => +(e(s) as number);
    }
    if (t.t === 'id' && t.v === 'typeof') {
      this.i++;
      const e = this.unary();
      return (s) => typeof e(s);
    }
    return this.postfix(this.primary());
  }

  private postfix(base: Compiled): Compiled {
    let cur = base;
    for (;;) {
      if (this.isP('.') || this.isP('?.')) {
        const optional = this.isP('?.');
        this.i++;
        if (optional && this.isP('(')) {
          cur = this.callOn(cur, true);
          continue;
        }
        if (optional && this.isP('[')) {
          this.i++;
          const k = this.expr();
          this.eat(']');
          const o = cur;
          cur = (s) => getMember(o(s), k(s));
          continue;
        }
        const name = this.next();
        if (name.t !== 'id') throw new Error('属性名无效');
        const o = cur;
        cur = (s) => getMember(o(s), name.v);
      } else if (this.isP('[')) {
        this.i++;
        const k = this.expr();
        this.eat(']');
        const o = cur;
        cur = (s) => getMember(o(s), k(s));
      } else if (this.isP('(')) {
        cur = this.callOn(cur, false);
      } else return cur;
    }
  }

  private callOn(fn: Compiled, optional: boolean): Compiled {
    this.eat('(');
    const args: Compiled[] = [];
    while (!this.isP(')')) {
      args.push(this.expr());
      if (!this.isP(')')) this.eat(',');
    }
    this.eat(')');
    return (s) => {
      const f = fn(s);
      if (optional && (f === null || f === undefined)) return undefined;
      return call(f, args.map((a) => a(s)));
    };
  }

  private primary(): Compiled {
    const t = this.next();
    switch (t.t) {
      case 'num':
      case 'str': {
        const v = t.v;
        return () => v;
      }
      case 'tpl': {
        const exprs = t.exprs.map(compile);
        const parts = t.parts;
        return (s) => parts.reduce((acc, p, k) => acc + p + (k < exprs.length ? toText(exprs[k]!(s)) : ''), '');
      }
      case 'id': {
        if (t.v === 'true') return () => true;
        if (t.v === 'false') return () => false;
        if (t.v === 'null') return () => null;
        const name = t.v;
        return (s) => lookup(s, name);
      }
      case 'p':
        if (t.v === '(') {
          const e = this.expr();
          this.eat(')');
          return e;
        }
        if (t.v === '[') {
          const items: Compiled[] = [];
          while (!this.isP(']')) {
            items.push(this.expr());
            if (!this.isP(']')) this.eat(',');
          }
          this.eat(']');
          return (s) => items.map((e) => e(s));
        }
        if (t.v === '{') return this.object();
        break;
    }
    throw new Error('表达式语法错误');
  }

  private object(): Compiled {
    const entries: Array<[string, Compiled]> = [];
    while (!this.isP('}')) {
      const k = this.next();
      let key: string;
      if (k.t === 'id' || k.t === 'str') key = k.v;
      else if (k.t === 'num') key = String(k.v);
      else throw new Error('对象键无效');
      if (BLOCKED.has(key)) throw new Error(`禁止使用键 ${key}`);
      if (this.isP(':')) {
        this.i++;
        entries.push([key, this.expr()]);
      } else {
        const name = key;
        entries.push([key, (s) => lookup(s, name)]);
      }
      if (!this.isP('}')) this.eat(',');
    }
    this.eat('}');
    return (s) => {
      const o: Record<string, unknown> = {};
      for (const [k, e] of entries) o[k] = e(s);
      return o;
    };
  }
}

const cache = new Map<string, Compiled>();

/** 编译表达式；语法错误时抛出异常 */
export function compile(src: string): Compiled {
  let c = cache.get(src);
  if (!c) {
    c = new Parser(tokenize(src)).parseAll();
    if (cache.size > 2000) cache.clear();
    cache.set(src, c);
  }
  return c;
}

/** 求值；出错返回 undefined（模板中一个表达式出错不影响其余部分） */
export function evaluate(src: string, scope: Scope): unknown {
  try {
    return compile(src)(scope);
  } catch {
    return undefined;
  }
}

export function toText(v: unknown): string {
  if (v === null || v === undefined || typeof v === 'boolean') return '';
  if (Array.isArray(v)) return v.map(toText).join('');
  if (typeof v === 'object' || typeof v === 'function') return '';
  return String(v);
}
