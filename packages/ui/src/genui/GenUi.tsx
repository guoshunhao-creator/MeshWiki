import { Component, createElement, Fragment, useState, type CSSProperties, type ReactNode } from 'react';
import { t } from '../i18n';
import { MarkdownBody } from '../markdown/MarkdownBody';
import { allowCall, evaluate, toText, type Scope } from './expr';
import type { Attr, UiNode } from './parse';

/**
 * ChatGPT 生成式 UI 组件渲染。
 * 组件含义按 ChatGPT 的显示效果近似还原；无法还原的部分（动态图片、引用角标）给出占位或省略。
 * 任何异常都回退为折叠显示的原文，不影响整条回答。
 */
export function GenUiBlock({ node, raw }: { node: UiNode; raw: string }) {
  return (
    <ErrorBoundary raw={raw}>
      <Block node={node} />
    </ErrorBoundary>
  );
}

function Block({ node }: { node: UiNode }) {
  // 组件内的交互状态（DIL.useState），按变量名保存
  const [state, setState] = useState<Record<string, unknown>>({});
  const ctx: Ctx = { state, setState, inSvg: false };
  return <div className="mw-ui">{renderNodes([node], {}, ctx)}</div>;
}

interface Ctx {
  state: Record<string, unknown>;
  setState: (f: (s: Record<string, unknown>) => Record<string, unknown>) => void;
  inSvg: boolean;
}

class ErrorBoundary extends Component<{ raw: string; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return <RawFallback raw={this.props.raw} />;
  }
}

function RawFallback({ raw }: { raw: string }) {
  return (
    <details className="mw-ui-raw">
      <summary>{t('ChatGPT 界面组件（无法显示，点击查看原文）')}</summary>
      <pre>{raw}</pre>
    </details>
  );
}

// ---------- 节点渲染 ----------

function renderNodes(nodes: UiNode[], scope: Scope, ctx: Ctx): ReactNode[] {
  const out: ReactNode[] = [];
  let cur = scope;
  let run = '';
  const flush = () => {
    if (!run.trim()) {
      run = '';
      return;
    }
    if (ctx.inSvg) out.push(run);
    else {
      // 组件内文字带缩进，去掉每行行首空白，避免被当成 Markdown 代码块
      const text = run.replace(/^[ \t]+/gm, '').trim();
      const inline = !text.includes('\n\n') && !/^([-*+] |\d+\. |#|>|\|)/m.test(text);
      out.push(<MarkdownBody key={out.length} source={text} inline={inline} />);
    }
    run = '';
  };
  for (const n of nodes) {
    switch (n.t) {
      case 'text':
        run += n.v;
        break;
      case 'expr': {
        const v = evaluate(n.src, cur);
        run += toText(v);
        break;
      }
      case 'state': {
        const next: Scope = Object.create(cur);
        const has = Object.prototype.hasOwnProperty.call(ctx.state, n.name);
        next[n.name] = has ? ctx.state[n.name] : evaluate(n.init, cur);
        next[n.setter] = allowCall((v: unknown) =>
          ctx.setState((s) => {
            const prev = Object.prototype.hasOwnProperty.call(s, n.name) ? s[n.name] : evaluate(n.init, cur);
            return { ...s, [n.name]: typeof v === 'function' ? (v as (p: unknown) => unknown)(prev) : v };
          }),
        );
        cur = next;
        break;
      }
      case 'const': {
        const next: Scope = Object.create(cur);
        next[n.name] = evaluate(n.src, cur);
        cur = next;
        break;
      }
      case 'each': {
        flush();
        const list = evaluate(n.list, cur);
        if (Array.isArray(list)) {
          list.slice(0, 500).forEach((item, i) => {
            const inner: Scope = Object.create(cur);
            bindPattern(inner, n.item, item);
            if (n.index) inner[n.index] = i;
            out.push(<Fragment key={`${out.length}`}>{renderNodes(n.children, inner, ctx)}</Fragment>);
          });
        }
        break;
      }
      case 'if': {
        flush();
        const branch = n.branches.find((b) => b.cond === null || evaluate(b.cond, cur));
        if (branch) out.push(<Fragment key={out.length}>{renderNodes(branch.children, cur, ctx)}</Fragment>);
        break;
      }
      case 'el':
        flush();
        out.push(<Fragment key={out.length}>{renderElement(n, cur, ctx)}</Fragment>);
        break;
    }
  }
  flush();
  return out;
}

/** {#each list as item} 中的 item 可以是变量名，也可以是 {a, b} / [a, b] 解构 */
function bindPattern(scope: Scope, pattern: string, value: unknown) {
  const p = pattern.trim();
  if (p.startsWith('{') || p.startsWith('[')) {
    const names = p.slice(1, -1).split(',').map((x) => x.trim().split(':').pop()!.trim()).filter(Boolean);
    const keys = p.slice(1, -1).split(',').map((x) => x.trim().split(':')[0]!.trim());
    names.forEach((name, i) => {
      const v = value && typeof value === 'object' ? (p.startsWith('[') ? (value as unknown[])[i] : (value as Record<string, unknown>)[keys[i]!]) : undefined;
      scope[name] = v;
    });
  } else scope[p] = value;
}

function attrValues(attrs: Array<[string, Attr]>, scope: Scope): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const [k, a] of attrs) o[k] = a.kind === 'str' ? a.v : a.kind === 'bool' ? true : evaluate(a.src, scope);
  return o;
}

// ---------- 样式映射 ----------

const SAFE_COLOR = /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla)\([\d\s.,%/]+\)|[a-z]{3,20})$/i;
const TOKEN_COLOR: Record<string, string> = {
  primary: 'var(--mw-fg)',
  secondary: 'var(--mw-muted)',
  tertiary: 'var(--mw-muted)',
  success: '#16a34a',
  info: '#0284c7',
  warning: '#d97706',
  danger: '#dc2626',
  error: '#dc2626',
};
const TOKEN_BG: Record<string, string> = {
  surface: 'var(--mw-surface)',
  'surface-secondary': 'var(--mw-soft)',
  'surface-tertiary': 'var(--mw-soft)',
  success: 'rgba(22,163,74,.1)',
  info: 'rgba(2,132,199,.1)',
  warning: 'rgba(217,119,6,.1)',
  danger: 'rgba(220,38,38,.1)',
};

function color(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  return TOKEN_COLOR[v] ?? (SAFE_COLOR.test(v) ? v : undefined);
}
function background(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  return TOKEN_BG[v] ?? (SAFE_COLOR.test(v) ? v : undefined);
}
function space(v: unknown): string | undefined {
  return typeof v === 'number' ? `${v * 4}px` : undefined;
}
const RADIUS: Record<string, string> = { none: '0', xs: '3px', sm: '4px', md: '6px', lg: '10px', xl: '14px', '2xl': '18px', full: '9999px' };
const ALIGN: Record<string, string> = { start: 'flex-start', center: 'center', end: 'flex-end', stretch: 'stretch', baseline: 'baseline' };
const JUSTIFY: Record<string, string> = { start: 'flex-start', center: 'center', end: 'flex-end', between: 'space-between', around: 'space-around', evenly: 'space-evenly' };
const TEXT_SIZE: Record<string, string> = { xs: '0.75em', sm: '0.875em', md: '1em', lg: '1.15em', xl: '1.35em', '2xl': '1.6em' };
const TITLE_SIZE: Record<string, string> = { sm: '0.95em', md: '1.05em', lg: '1.2em', xl: '1.4em', '2xl': '1.65em' };
const WEIGHT: Record<string, number> = { normal: 400, medium: 500, semibold: 600, bold: 700 };
const ICON: Record<string, string> = {
  'arrow-down': '↓', 'arrow-up': '↑', 'arrow-left': '←', 'arrow-right': '→', 'arrow-down-up': '⇅', 'arrow-left-right': '⇄',
  'chevron-left': '‹', 'chevron-right': '›', 'chevron-down': '⌄', 'chevron-up': '⌃',
  check: '✓', 'check-circle': '✓', x: '✕', close: '✕', 'x-circle': '✕', plus: '+', minus: '−',
  info: 'ⓘ', warning: '⚠', 'alert-triangle': '⚠', star: '★', heart: '♥', dot: '•',
  monitor: '🖥', server: '🗄', database: '🛢', globe: '🌐', cpu: '⚙', 'code-xml': '</>', code: '</>', file: '📄', folder: '📁',
  user: '👤', users: '👥', lock: '🔒', key: '🔑', cloud: '☁', search: '🔍', settings: '⚙', clock: '🕒', mail: '✉', phone: '📱', link: '🔗',
};

function boxStyle(p: Record<string, unknown>, row: boolean): CSSProperties {
  const st: CSSProperties = { display: 'flex', flexDirection: row ? 'row' : 'column', gap: space(p.gap) ?? (row ? '8px' : undefined), minWidth: 0 };
  if (row) {
    st.flexWrap = 'wrap';
    st.alignItems = ALIGN[String(p.align)] ?? 'center';
  } else if (p.align) st.alignItems = ALIGN[String(p.align)];
  if (p.justify) st.justifyContent = JUSTIFY[String(p.justify)];
  if (p.padding !== undefined) st.padding = space(p.padding);
  if (p.radius) st.borderRadius = RADIUS[String(p.radius)] ?? (p.radius === true ? RADIUS.md : undefined);
  const bg = background(p.background);
  if (bg) st.background = bg;
  const b = p.border;
  if (b === true || b === 'true') st.border = '1px solid var(--mw-border)';
  else if (b && typeof b === 'object') {
    const o = b as { size?: unknown; color?: unknown };
    st.border = `${typeof o.size === 'number' ? o.size : 1}px solid ${color(o.color) ?? 'var(--mw-border)'}`;
  } else if (typeof b === 'string' && color(b)) st.border = `1px solid ${color(b)}`;
  if (typeof p.flex === 'number') st.flex = p.flex;
  if (p.align === 'center' && !row) st.textAlign = 'center';
  return st;
}

function textStyle(p: Record<string, unknown>, sizes = TEXT_SIZE): CSSProperties {
  const st: CSSProperties = {};
  const c = color(p.color);
  if (c) st.color = c;
  if (typeof p.size === 'string' && sizes[p.size]) st.fontSize = sizes[p.size];
  const w = p.weight ?? p.fontWeight;
  if (typeof w === 'string' && WEIGHT[w]) st.fontWeight = WEIGHT[w];
  if (typeof w === 'number') st.fontWeight = w;
  if (typeof p.textAlign === 'string' && ['left', 'center', 'right'].includes(p.textAlign)) st.textAlign = p.textAlign as CSSProperties['textAlign'];
  if (p.tabularNums) st.fontVariantNumeric = 'tabular-nums';
  if (typeof p.opacity === 'number') st.opacity = p.opacity;
  return st;
}

// ---------- SVG（白名单） ----------

const SVG_TAGS = new Set(['svg', 'g', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path', 'text', 'tspan', 'defs', 'marker', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'title', 'desc', 'pattern', 'mask', 'symbol', 'use']);

function svgProps(p: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k0, v] of Object.entries(p)) {
    if (/^on/i.test(k0) || k0 === 'style' || k0 === 'class' || k0 === 'className' || /^(data|aria)-/.test(k0)) continue;
    if (typeof v !== 'string' && typeof v !== 'number') continue;
    const k = k0 === 'xlink:href' ? 'href' : k0.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
    if ((k === 'href' || k === 'xlinkHref') && !String(v).startsWith('#')) continue;
    if (typeof v === 'string' && /url\(\s*['"]?(?!#)/i.test(v)) continue; // 只允许引用本图内的定义
    out[k] = v;
  }
  return out;
}

function renderElement(n: Extract<UiNode, { t: 'el' }>, scope: Scope, ctx: Ctx): ReactNode {
  const p = attrValues(n.attrs, scope);
  const kids = (c: Ctx = ctx) => renderNodes(n.children, scope, c);

  if (ctx.inSvg || n.tag === 'svg') {
    if (!SVG_TAGS.has(n.tag)) return kids();
    const props = svgProps(p);
    if (n.tag === 'svg') {
      props.style = { maxWidth: '100%', height: 'auto', display: 'block' };
      if (!props.width) props.width = '100%';
    }
    return createElement(n.tag, props, ...kids({ ...ctx, inSvg: true }));
  }

  switch (n.tag) {
    case 'box':
      return <div style={boxStyle(p, false)}>{kids()}</div>;
    case 'card':
      return <div style={{ ...boxStyle({ border: true, radius: 'lg', padding: 3, gap: 2, ...p }, false) }}>{kids()}</div>;
    case 'row':
      return <div style={boxStyle(p, true)}>{kids()}</div>;
    case 'grid': {
      const cols = typeof p.columns === 'number' ? Math.min(Math.max(p.columns, 1), 6) : 2;
      return <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap: space(p.gap) ?? '8px' }}>{kids()}</div>;
    }
    case 'grid-item':
      return <div style={{ minWidth: 0 }}>{kids()}</div>;
    case 'title':
      return <div style={{ fontWeight: 600, fontSize: TITLE_SIZE.md, lineHeight: 1.35, ...textStyle(p, TITLE_SIZE) }}>{kids()}</div>;
    case 'caption':
      return <div style={{ fontSize: '0.85em', color: 'var(--mw-muted)', ...textStyle(p) }}>{kids()}</div>;
    case 'text':
      return <div style={textStyle(p)}>{kids()}</div>;
    case 'divider':
      return <hr className="mw-ui-divider" />;
    case 'icon':
      return (
        <span aria-hidden="true" style={{ color: color(p.color), fontSize: p.size === 'lg' ? '1.25em' : p.size === 'sm' ? '0.85em' : undefined, lineHeight: 1 }}>
          {ICON[String(p.name)] ?? '•'}
        </span>
      );
    case 'button': {
      const onClick = p.onClick;
      return (
        <button
          type="button"
          className={`mw-ui-btn ${p.variant === 'ghost' ? 'ghost' : p.variant === 'outline' ? 'outline' : ''}`}
          disabled={!!p.disabled}
          onClick={() => {
            try {
              if (typeof onClick === 'function') (onClick as () => unknown)();
            } catch {
              /* 交互失败时忽略 */
            }
          }}
        >
          {kids()}
        </button>
      );
    }
    case 'sup':
    case 'sub':
    case 'strong':
    case 'em':
    case 'code':
      return createElement(n.tag, null, ...kids());
    case 'br':
      return <br />;
    case 'AsyncImage':
      return (
        <div className="mw-ui-img" style={{ aspectRatio: typeof p.aspectRatio === 'string' ? p.aspectRatio.replace(':', ' / ') : '16 / 9' }} title={String(p.query ?? '')}>
          <span>{t('🖼 图片（ChatGPT 动态生成，无法保存）')}</span>
          {p.query ? <span className="mw-ui-img-q">{String(p.query)}</span> : null}
        </div>
      );
    case 'FollowUp':
      return (
        <div className="mw-ui-followup" title={typeof p.query === 'string' ? p.query : undefined}>
          💬 {String(p.label ?? p.query ?? '')}
        </div>
      );
    case 'WritingBlock':
      return (
        <div className="mw-ui-doc">
          <MarkdownBody source={n.raw ?? ''} />
        </div>
      );
    case 'Cite':
    case 'script':
    case 'style':
    case 'template':
      return null;
    default:
      return kids();
  }
}
