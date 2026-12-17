import { useRef, useState, type ReactNode } from 'react';
import { t } from '../i18n';

/** 标题最长字数（与分享快照的限制一致） */
const MAX = 200;

/**
 * 可修改的标题：平时显示 children（标题本身）和一个修改按钮，点击后变成输入框。
 * 回车或点到别处保存，Esc 取消；内容为空或没有变化时不保存。
 * onSave 抛出错误时保留输入框并显示原因，不丢失已输入的文字。
 */
export function EditableTitle({
  title,
  onSave,
  children,
  label,
  className = '',
}: {
  title: string;
  onSave: (title: string) => Promise<unknown> | void;
  children?: ReactNode;
  /** 修改按钮的文字；不填为铅笔图标 */
  label?: string;
  /** 输入框的附加样式（字号等） */
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // 回车保存后输入框失去焦点会再触发一次，避免重复保存；Esc 取消时也不保存
  const done = useRef(false);

  const start = () => {
    done.current = false;
    setV(title);
    setError('');
    setEditing(true);
  };
  const close = () => {
    done.current = true;
    setEditing(false);
  };
  const save = async () => {
    if (done.current) return;
    const next = v.trim();
    if (!next || next === title) return close();
    done.current = true;
    setBusy(true);
    setError('');
    try {
      await onSave(next);
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      done.current = false;
    } finally {
      setBusy(false);
    }
  };

  if (!editing)
    return (
      <>
        {children}
        <button
          type="button"
          onClick={start}
          title={t('修改标题')}
          aria-label={t('修改标题')}
          className={label ? 'text-sky-700 hover:underline dark:text-sky-400' : 'shrink-0 rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200'}
        >
          {label ?? (
            <svg viewBox="0 0 16 16" aria-hidden="true" className="h-3.5 w-3.5">
              <path d="M10.8 2.7 13.3 5.2 5.5 13 2.5 13.5 3 10.5z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
            </svg>
          )}
        </button>
      </>
    );
  return (
    <span className="block w-full min-w-0 flex-1">
      <input
        autoFocus
        value={v}
        maxLength={MAX}
        readOnly={busy}
        aria-label={t('修改标题')}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          // 中文输入法选词时的回车 / Esc 不算
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') void save();
          if (e.key === 'Escape') close();
        }}
        className={`w-full rounded-md border border-sky-400 bg-white px-2 py-1 outline-none dark:border-sky-700 dark:bg-zinc-900 ${className}`}
      />
      <span className={`mt-0.5 block text-xs font-normal ${error ? 'text-red-600 dark:text-red-400' : 'text-zinc-400'}`}>{error || (busy ? t('正在保存…') : t('回车保存，Esc 取消'))}</span>
    </span>
  );
}
