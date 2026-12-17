import { useEffect, type ReactNode } from 'react';
import { LANGS, THEME_IDS, THEME_MODES, themeStore, type Appearance, type Lang, type ThemeId, type ThemeMode } from '@meshwiki/schema';
import { t } from '../i18n';
import { resolvedDark, useAppearance } from '../theme';

/** 各风格的名称、说明与预览配色（预览用固定颜色，不随当前风格变化） */
interface Swatch {
  bg: string;
  canvas: string;
  line: string;
  text: string;
  accent: string;
}
const THEME_META: Record<ThemeId, { name: () => string; desc: () => string; light: Swatch; dark: Swatch; radius: number }> = {
  blue: {
    name: () => t('商务蓝'),
    desc: () => t('稳重清晰，适合工作场景'),
    light: { bg: '#ffffff', canvas: '#f8fafc', line: '#e2e8f0', text: '#475569', accent: '#2563eb' },
    dark: { bg: '#0f172a', canvas: '#020617', line: '#1e293b', text: '#94a3b8', accent: '#3b82f6' },
    radius: 6,
  },
  ink: {
    name: () => t('墨黑极简'),
    desc: () => t('黑白灰与细线，信息密度高'),
    light: { bg: '#ffffff', canvas: '#fafafa', line: '#e5e5e5', text: '#525252', accent: '#171717' },
    dark: { bg: '#171717', canvas: '#0a0a0a', line: '#262626', text: '#a3a3a3', accent: '#e5e5e5' },
    radius: 3,
  },
  paper: {
    name: () => t('暖纸'),
    desc: () => t('米色纸张与衬线标题，适合长时间阅读'),
    light: { bg: '#fffcf5', canvas: '#f6efe1', line: '#e6dcc8', text: '#57534e', accent: '#c2410c' },
    dark: { bg: '#1c1917', canvas: '#0f0d0b', line: '#292524', text: '#a8a29e', accent: '#fb923c' },
    radius: 6,
  },
  teal: {
    name: () => t('青绿清新'),
    desc: () => t('圆润明快，聊天气泡更像即时通讯'),
    light: { bg: '#ffffff', canvas: '#f9fafb', line: '#e5e7eb', text: '#4b5563', accent: '#0d9488' },
    dark: { bg: '#111827', canvas: '#030712', line: '#1f2937', text: '#9ca3af', accent: '#14b8a6' },
    radius: 10,
  },
};
export const themeName = (id: ThemeId) => THEME_META[id].name();

const MODE_LABEL: Record<ThemeMode, () => string> = {
  system: () => t('跟随系统'),
  light: () => t('浅色'),
  dark: () => t('深色'),
};

/** 风格预览：一个缩小的窗口（侧栏 + 顶栏 + 几行文字 + 主按钮） */
function Preview({ s, radius }: { s: Swatch; radius: number }) {
  return (
    <span aria-hidden="true" style={{ display: 'flex', height: 64, overflow: 'hidden', borderRadius: radius, border: `1px solid ${s.line}`, background: s.bg }}>
      <span style={{ width: '28%', background: s.canvas, borderRight: `1px solid ${s.line}`, padding: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span style={{ height: 4, width: '70%', borderRadius: 2, background: s.accent, opacity: 0.85 }} />
        <span style={{ height: 3, width: '85%', borderRadius: 2, background: s.line }} />
        <span style={{ height: 3, width: '60%', borderRadius: 2, background: s.line }} />
      </span>
      <span style={{ flex: 1, padding: 7, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span style={{ height: 4, width: '55%', borderRadius: 2, background: s.text, opacity: 0.8 }} />
        <span style={{ height: 3, width: '90%', borderRadius: 2, background: s.line }} />
        <span style={{ height: 3, width: '75%', borderRadius: 2, background: s.line }} />
        <span style={{ marginTop: 'auto', alignSelf: 'flex-end', height: 10, width: 30, borderRadius: Math.min(radius, 5), background: s.accent }} />
      </span>
    </span>
  );
}

/** 分段选择（几个互斥选项） */
function Seg<V extends string>({ value, options, onChange, disabled }: { value: V; options: readonly { id: V; label: string }[]; onChange: (v: V) => void; disabled?: boolean }) {
  return (
    <span role="radiogroup" className="inline-flex rounded-lg border border-zinc-200 bg-zinc-100 p-0.5 text-sm dark:border-zinc-700 dark:bg-zinc-800">
      {options.map((o) => (
        <button
          key={o.id}
          role="radio"
          aria-checked={value === o.id}
          disabled={disabled}
          onClick={() => onChange(o.id)}
          className={`rounded-md px-3 py-1 disabled:opacity-50 ${value === o.id ? 'bg-white font-medium text-zinc-900 shadow-sm dark:bg-zinc-950 dark:text-zinc-100' : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'}`}
        >
          {o.label}
        </button>
      ))}
    </span>
  );
}

function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <div className="mb-2 text-xs font-medium tracking-wide text-zinc-500 dark:text-zinc-400">{label}</div>
      {children}
      {hint ? <p className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">{hint}</p> : null}
    </div>
  );
}

let reopen = false;
/**
 * 在对话框里切换界面语言时，各前端会重建整页（以便所有文字换成新语言），对话框随之关闭。
 * 切换前记下“对话框是打开的”，重建后用 take() 作为打开状态的初始值，对话框保持打开。
 */
export const appearanceReopen = {
  mark: () => void (reopen = true),
  take: () => {
    const r = reopen;
    reopen = false;
    return r;
  },
};

export interface LangChoice {
  value: Lang;
  onChange: (l: Lang) => void;
  disabled?: boolean;
  hint?: ReactNode;
}

export interface AppearancePanelProps {
  /** 外观修改后（本页已生效）：已登录时保存到账号，扩展里另存到扩展存储 */
  onAppearance?: (patch: Partial<Appearance>) => void;
  /** 界面语言（不传则不显示） */
  lang?: LangChoice;
  /** AI 回复与纪要语言（只对已登录用户显示） */
  aiLang?: LangChoice;
}

/** “外观与语言”设置：页面风格、明暗、界面语言、AI 回复与纪要语言 */
export function AppearancePanel({ onAppearance, lang, aiLang, inDialog = false }: AppearancePanelProps & { inDialog?: boolean }) {
  const a = useAppearance();
  const dark = resolvedDark(a);
  const set = (patch: Partial<Appearance>) => {
    themeStore.set(patch);
    onAppearance?.(patch);
  };
  const langOptions = LANGS.map((l) => ({ id: l.id, label: l.label }));
  return (
    <div className="space-y-6">
      <Row label={t('页面风格')}>
        <div className="grid grid-cols-2 gap-3">
          {THEME_IDS.map((id) => {
            const m = THEME_META[id];
            const on = a.theme === id;
            return (
              <button
                key={id}
                role="radio"
                aria-checked={on}
                onClick={() => set({ theme: id })}
                className={`rounded-xl border p-2 text-left ${on ? 'border-sky-600 ring-2 ring-sky-600/20 dark:border-sky-400 dark:ring-sky-400/20' : 'border-zinc-200 hover:border-zinc-300 dark:border-zinc-700 dark:hover:border-zinc-600'}`}
              >
                <Preview s={dark ? m.dark : m.light} radius={m.radius} />
                <span className="mt-2 flex items-center gap-1.5 px-0.5 text-sm font-medium">
                  <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: (dark ? m.dark : m.light).accent }} />
                  {m.name()}
                  {on ? <span className="ml-auto text-xs text-sky-700 dark:text-sky-400">✓</span> : null}
                </span>
                <span className="mt-0.5 block px-0.5 text-xs leading-snug text-zinc-500 dark:text-zinc-400">{m.desc()}</span>
              </button>
            );
          })}
        </div>
      </Row>
      <Row label={t('明暗')}>
        <Seg value={a.mode} options={THEME_MODES.map((id) => ({ id, label: MODE_LABEL[id]() }))} onChange={(mode) => set({ mode })} />
      </Row>
      {lang ? (
        <Row label={t('界面语言')} hint={lang.hint}>
          <Seg
            value={lang.value}
            options={langOptions}
            onChange={(l) => {
              if (inDialog && l !== lang.value) appearanceReopen.mark();
              lang.onChange(l);
            }}
            disabled={lang.disabled}
          />
        </Row>
      ) : null}
      {aiLang ? (
        <Row label={t('AI 回复与纪要语言')} hint={aiLang.hint ?? t('你建的 MeshChat 群里，AI 的回复和生成的纪要使用这个语言，缺省为中文。')}>
          <Seg value={aiLang.value} options={langOptions} onChange={aiLang.onChange} disabled={aiLang.disabled} />
        </Row>
      ) : null}
    </div>
  );
}

/** “外观与语言”对话框：从头像菜单打开 */
export function AppearanceDialog({ open, onClose, footer, ...panel }: AppearancePanelProps & { open: boolean; onClose: () => void; footer?: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40 p-0 backdrop-blur-[2px] sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={t('外观与语言')} className="mw-pop max-h-[90vh] w-full overflow-y-auto p-5 text-zinc-900 sm:max-w-lg dark:text-zinc-100">
        <div className="mb-5 flex items-center">
          <h2 className="text-base font-semibold">{t('外观与语言')}</h2>
          <button onClick={onClose} aria-label={t('关闭')} title={t('关闭')} className="ml-auto flex h-8 w-8 items-center justify-center rounded-full text-lg text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100">
            ×
          </button>
        </div>
        <AppearancePanel {...panel} inDialog />
        {footer ? <div className="mt-5 border-t border-zinc-200 pt-3 text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">{footer}</div> : null}
      </div>
    </div>
  );
}
