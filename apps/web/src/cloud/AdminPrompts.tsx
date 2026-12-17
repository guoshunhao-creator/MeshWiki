import { useEffect, useState } from 'react';
import { PROMPT_DEFS, type AdminPrompts } from '@meshwiki/schema';
import { t, tx } from '../i18n';
import { api } from './api';

/**
 * 管理后台“AI 提示词”（/admin#prompts）：PPT 两步（提纲、排版）、页数与配图规则、配图画面，以及各生成工具给对话模型的说明。
 * 整段改写，{变量} 运行时替换；必需变量不能删（服务器也会检查）。修改走 PUT /v1/admin/pricing（键 prompt:<key>），记录原因与操作人。
 */

type Item = AdminPrompts['prompts'][number];

export function PromptsAdmin() {
  const [v, setV] = useState<AdminPrompts | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api<AdminPrompts>('GET', '/v1/admin/prompts').then(setV, (e) => setErr(e instanceof Error ? e.message : String(e)));
  useEffect(() => void load(), []);
  if (err && !v) return <p className="text-sm text-red-600">{tx(err)}</p>;
  if (!v) return <p className="text-sm text-zinc-500">{t('加载中…')}</p>;
  const groups: [Item['group'], string][] = [
    ['ppt', t('PPT')],
    ['tool', t('生成工具说明（给对话模型）')],
  ];
  return (
    <div className="space-y-6">
      {groups.map(([g, title]) => (
        <section key={g} className="space-y-3">
          <h2 className="text-sm font-medium">{title}</h2>
          {v.prompts
            .filter((p) => p.group === g)
            .map((p) => (
              <PromptCard key={p.key} p={p} onSaved={load} />
            ))}
        </section>
      ))}
      {v.log.length ? (
        <section>
          <h2 className="text-sm font-medium">{t('修改记录')}</h2>
          <ul className="mt-2 max-h-72 divide-y divide-zinc-200 overflow-y-auto rounded-lg border border-zinc-200 text-xs dark:divide-zinc-800 dark:border-zinc-800">
            {v.log.map((l, i) => (
              <li key={i} className="flex flex-wrap gap-x-3 gap-y-0.5 px-3 py-2">
                <span className="text-zinc-500 tabular-nums">{new Date(l.changed_at).toLocaleString()}</span>
                <span className="font-medium">{tx(PROMPT_DEFS[l.key as keyof typeof PROMPT_DEFS]?.name ?? l.name)}</span>
                <span>{l.reset ? t('恢复缺省') : t('改写')}</span>
                <span className="text-zinc-600 dark:text-zinc-400">{l.reason}</span>
                <span className="text-zinc-400">{l.operator ?? ''}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function PromptCard({ p, onSaved }: { p: Item; onSaved: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(p.current);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  useEffect(() => setText(p.current), [p.current]);
  const required = PROMPT_DEFS[p.key].required;
  const missing = required.filter((x) => !text.includes(`{${x}}`));
  const changed = text !== p.current;
  const save = async (value: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await api('PUT', '/v1/admin/pricing', { changes: { [`prompt:${p.key}`]: value }, reason: reason.trim() });
      setReason('');
      await onSaved();
      setMsg({ text: t('已保存') });
    } catch (e) {
      setMsg({ text: tx(e instanceof Error ? e.message : String(e)), error: true });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`rounded-lg border ${changed ? 'border-amber-300 dark:border-amber-800' : 'border-zinc-200 dark:border-zinc-800'}`}>
      <button className="flex w-full flex-wrap items-center gap-2 px-4 py-3 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="text-zinc-400">{open ? '▾' : '▸'}</span>
        <span className="font-medium">{tx(p.name)}</span>
        {p.overridden ? <span className="rounded bg-sky-50 px-1.5 py-0.5 text-xs text-sky-700 dark:bg-sky-950 dark:text-sky-300">{t('后台已改写')}</span> : <span className="text-xs text-zinc-400">{t('缺省')}</span>}
        <span className="w-full pl-5 text-xs text-zinc-500">{tx(p.hint)}</span>
      </button>
      {open ? (
        <div className="space-y-2 border-t border-zinc-200 px-4 py-3 dark:border-zinc-800">
          {Object.keys(p.vars).length ? (
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
              {Object.entries(p.vars).map(([k, d]) => (
                <span key={k} className="text-zinc-500" title={tx(d)}>
                  <code className={`rounded px-1 ${required.includes(k) ? 'bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-300' : 'bg-zinc-100 dark:bg-zinc-800'}`}>{`{${k}}`}</code> {tx(d)}
                  {required.includes(k) ? t('（必需）') : ''}
                </span>
              ))}
            </div>
          ) : null}
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={Math.min(24, Math.max(4, text.split('\n').length + 1))}
            spellCheck={false}
            className="w-full rounded-md border border-zinc-300 bg-transparent px-3 py-2 font-mono text-xs leading-relaxed dark:border-zinc-700"
          />
          {missing.length ? <p className="text-xs text-red-600">{t`缺少必需的变量：${missing.map((x) => `{${x}}`).join('、')}`}</p> : null}
          <div className="flex flex-wrap items-center gap-2">
            <input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder={t('修改原因（必填）')} className="min-w-0 flex-1 rounded-md border border-zinc-300 bg-transparent px-3 py-1.5 text-sm dark:border-zinc-700" />
            <button className="rounded-md bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700 disabled:opacity-40" disabled={!changed || !reason.trim() || busy || missing.length > 0 || !text.trim()} onClick={() => void save(text)}>
              {t('保存')}
            </button>
            {changed ? (
              <button className="rounded-md px-3 py-1.5 text-sm text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => setText(p.current)}>
                {t('撤销')}
              </button>
            ) : null}
            {p.overridden ? (
              <button className="rounded-md px-3 py-1.5 text-sm text-zinc-500 hover:bg-zinc-100 disabled:opacity-40 dark:hover:bg-zinc-800" disabled={!reason.trim() || busy} onClick={() => void save('default')}>
                {t('恢复缺省')}
              </button>
            ) : null}
          </div>
          {msg ? <p className={`text-sm ${msg.error ? 'text-red-600' : 'text-emerald-600'}`}>{msg.text}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
