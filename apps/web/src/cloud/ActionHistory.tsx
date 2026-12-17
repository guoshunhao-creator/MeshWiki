import { useEffect, useState } from 'react';
import type { ActionState, CalendarEventDraft, MailDraft, NotesWriteDraft } from '@meshwiki/schema';
import { useLang } from '@meshwiki/ui';
import { t, tx } from '../i18n';
import { api } from './api';

/**
 * 执行记录（MeshOperat）：本人最近在 MeshChat 里发起的日程、邮件、存纪要，状态与去向；能撤销的可以在这里撤销。
 * 只显示标题，不显示邮件正文。
 */
const KIND: Record<ActionState['kind'], () => string> = {
  'calendar.create_event': () => t('日程'),
  'mail.send': () => t('邮件'),
  'notes.write': () => t('存纪要'),
};
const STATUS: Record<ActionState['status'], () => string> = {
  draft: () => t('待确认'),
  queued: () => t('即将执行'),
  running: () => t('执行中'),
  done: () => t('已完成'),
  failed: () => t('失败'),
  cancelled: () => t('已取消'),
  undone: () => t('已撤销'),
};
const titleOf = (s: ActionState) => (s.kind === 'calendar.create_event' ? (s.params as CalendarEventDraft).title : s.kind === 'mail.send' ? (s.params as MailDraft).subject : (s.params as NotesWriteDraft).title);

/** 去向：用了哪种方式（名字简短） */
function whereOf(s: ActionState): string {
  const o = s.targets.find((x) => x.id === s.target);
  const label = s.result?.label ?? o?.label ?? '';
  switch (o?.provider) {
    case 'platform_mail':
      return t('平台代发');
    case 'smtp':
      return t`我的邮箱 ${label}`;
    case 'ics':
      return t('下载日程');
    case 'mailto':
      return t('自己的邮件应用');
    case 'markdown':
      return t('下载 Markdown');
    case 'meshwiki':
      return t('我的 MeshWiki');
    case 'meshwiki_ws':
      return t`团队工作区“${label}”`;
    case 'group':
      return t`本群的纪要位置“${label}”`;
    default:
      return label;
  }
}

export function ActionHistory({ defaultOpen = false }: { defaultOpen?: boolean }) {
  const lang = useLang();
  const [list, setList] = useState<ActionState[] | null>(null);
  const [open, setOpen] = useState(defaultOpen);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api<{ actions: ActionState[] }>('GET', '/v1/op/actions?limit=30').then((r) => setList(r.actions), () => setList([]));
  useEffect(() => {
    if (open && !list) void load();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const when = (ms: number) => new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms));

  return (
    <div className="mt-4">
      <button onClick={() => setOpen(!open)} className="text-sm text-sky-700 hover:underline dark:text-sky-400">
        {open ? t('收起执行记录') : t('执行记录')}
      </button>
      {open ? (
        !list ? (
          <p className="mt-2 text-xs text-zinc-500">{t('加载中…')}</p>
        ) : !list.length ? (
          <p className="mt-2 text-xs text-zinc-500">{t('还没有记录。在 MeshChat 群里 @AI 约日程、发邮件或保存纪要后会出现在这里。')}</p>
        ) : (
          <ul className="mt-2 divide-y divide-zinc-200 rounded-lg border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
            {list.map((s) => (
              <li key={s.id} className="flex items-center gap-2 px-3 py-2">
                <span className="shrink-0 text-xs text-zinc-500">{KIND[s.kind]()}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{titleOf(s) || t('（未命名）')}</span>
                  <span className="block truncate text-xs text-zinc-500">
                    {when(s.updated_at)} · {whereOf(s)}
                    {s.status === 'failed' && s.error ? ` · ${tx(s.error)}` : ''}
                  </span>
                </span>
                <span className={`shrink-0 text-xs ${s.status === 'done' ? 'text-emerald-700 dark:text-emerald-400' : s.status === 'failed' ? 'text-red-600' : 'text-zinc-500'}`}>{STATUS[s.status]()}</span>
                {s.undoable ? (
                  <button
                    disabled={busy === s.id}
                    onClick={async () => {
                      setBusy(s.id);
                      setErr(null);
                      try {
                        await api('POST', `/v1/op/actions/${s.id}/undo`);
                        await load();
                      } catch (e) {
                        setErr(e instanceof Error ? e.message : String(e));
                      } finally {
                        setBusy(null);
                      }
                    }}
                    className="shrink-0 text-xs text-zinc-500 underline disabled:opacity-40"
                  >
                    {t('撤销')}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )
      ) : null}
      {err ? <p className="mt-1 text-xs text-red-600">{err}</p> : null}
    </div>
  );
}
