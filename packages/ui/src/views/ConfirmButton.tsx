import { useState, type ReactNode } from 'react';
import { t } from '../i18n';

/**
 * 需要二次确认的操作按钮（删除等）：点一次显示说明与“确认 / 取消”，避免误删。
 */
export function ConfirmButton({
  label,
  confirmLabel = t('确认删除'),
  message,
  onConfirm,
  className,
}: {
  label: ReactNode;
  confirmLabel?: string;
  message: ReactNode;
  onConfirm: () => Promise<unknown> | void;
  className?: string;
}) {
  const [state, setState] = useState<'idle' | 'confirm' | 'busy'>('idle');
  const [error, setError] = useState('');
  if (state === 'idle') {
    return (
      <button className={className} onClick={() => (setError(''), setState('confirm'))}>
        {label}
      </button>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-2 rounded-md border border-red-200 bg-red-50 px-2 py-1 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
      <span>{error || message}</span>
      <button
        disabled={state === 'busy'}
        className="rounded bg-red-600 px-2 py-0.5 font-medium text-white hover:bg-red-700 disabled:opacity-50"
        onClick={async () => {
          setState('busy');
          try {
            await onConfirm();
            setState('idle');
          } catch (e) {
            setError(t`删除失败：${e instanceof Error ? e.message : String(e)}`);
            setState('confirm');
          }
        }}
      >
        {state === 'busy' ? t('删除中…') : confirmLabel}
      </button>
      <button disabled={state === 'busy'} className="underline" onClick={() => setState('idle')}>
        {t('取消')}
      </button>
    </span>
  );
}
