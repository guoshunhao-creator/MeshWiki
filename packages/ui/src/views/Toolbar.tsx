import { useEffect, useRef, useState, type ReactNode } from 'react';
import { t } from '../i18n';
import { copyText, copyTextSync, FOLLOW_UP_TARGETS, type FollowUpTarget } from '../followup';

/** 工具栏按钮样式（知识库、分享页共用） */
export const TOOL_BTN = 'rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs font-medium whitespace-nowrap hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-950 dark:hover:bg-zinc-900';
export const TOOL_BTN_PRIMARY = 'rounded-md bg-sky-600 px-2.5 py-1 text-xs font-medium whitespace-nowrap text-white hover:bg-sky-700 disabled:opacity-50';

/** 固定在内容上方的工具栏（随内容滚动时保持可见） */
export function StickyToolbar({ children, note }: { children: ReactNode; note?: ReactNode }) {
  return (
    <div className="sticky top-0 z-10 -mx-6 mb-5 border-b border-zinc-200 bg-white/90 px-6 py-2 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/90">
      <div className="flex flex-wrap items-center gap-2">{children}</div>
      {note}
    </div>
  );
}

/** 用于工具栏下方的短暂提示 */
export function useToast() {
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const say = useRef((text: string, error = false, ms = 2500) => {
    clearTimeout(timer.current);
    setToast({ text, error });
    timer.current = setTimeout(() => setToast(null), ms);
  }).current;
  const node = toast ? (
    <p role="status" className={`mt-1.5 text-xs ${toast.error ? 'text-red-600' : 'text-emerald-700 dark:text-emerald-400'}`}>
      {toast.text}
    </p>
  ) : null;
  return { say, node };
}

/** 继续追问：复制整理好的上下文，并打开所选 AI 的新对话 */
export function FollowUpMenu({ getPrompt, say, onDone }: { getPrompt: () => string; say: (text: string, error?: boolean, ms?: number) => void; onDone?: (t: FollowUpTarget) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  function go(target: FollowUpTarget) {
    setOpen(false);
    // 先同步复制，再打开新标签页（打开后本页失去焦点，异步剪贴板接口会失败）
    const ok = copyTextSync(getPrompt());
    window.open(target.url, '_blank', 'noopener');
    say(
      ok ? t`已复制对话内容。在打开的 ${target.name} 页面粘贴（⌘V / Ctrl+V），接着写下你的问题。` : t`未能自动复制，请先点“复制为 Markdown”，再到 ${target.name} 粘贴。`,
      !ok,
      8000,
    );
    onDone?.(target);
  }

  return (
    <div ref={ref} className="relative">
      <button className={TOOL_BTN_PRIMARY} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {t('继续追问 ▾')}
      </button>
      {open ? (
        <div className="absolute left-0 z-20 mt-1 w-56 rounded-md border border-zinc-200 bg-white py-1 text-sm shadow-lg dark:border-zinc-800 dark:bg-zinc-900">
          <div className="px-3 py-1.5 text-xs text-zinc-500">{t('复制这段对话，到以下 AI 中接着问：')}</div>
          {FOLLOW_UP_TARGETS.map((ft) => (
            <button key={ft.key} onClick={() => go(ft)} className="block w-full px-3 py-1.5 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800">
              {ft.name}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** 复制按钮：复制后短暂显示“已复制” */
export function CopyButton({ label, getText, say, okText }: { label: string; getText: () => string; say: (t: string, e?: boolean) => void; okText: string }) {
  return (
    <button
      className={TOOL_BTN}
      onClick={() => void copyText(getText()).then((ok) => say(ok ? okText : t('复制失败，请手动选择文字复制'), !ok))}
    >
      {label}
    </button>
  );
}
