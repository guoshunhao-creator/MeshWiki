import { originOf, type Platform, type SourceRecord, type UnitRole } from '@meshwiki/schema';
import { t } from '../i18n';
import { PLATFORM_COLOR, PLATFORM_LABEL } from '../labels';

export function PlatformBadge({ p }: { p: Platform }) {
  return (
    <span className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${PLATFORM_COLOR[p] ?? 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'}`}>
      {PLATFORM_LABEL[p]}
    </span>
  );
}

/** 角色标签：问 / 答 / 摘，用颜色区分（知识库、分享编辑器预览、分享页共用） */
const ROLE_STYLE: Record<string, () => { mark: string; label: string; cls: string }> = {
  user: () => ({ mark: t('问'), label: t('提问'), cls: 'bg-indigo-600 text-white dark:bg-indigo-500' }),
  assistant: () => ({ mark: t('答'), label: t('回答'), cls: 'bg-emerald-600 text-white dark:bg-emerald-500' }),
  web_excerpt: () => ({ mark: t('摘'), label: t('摘录'), cls: 'bg-amber-500 text-white dark:bg-amber-500' }),
  system: () => ({ mark: t('系'), label: t('系统'), cls: 'bg-zinc-500 text-white' }),
};

export function RoleTag({ role, detail }: { role: UnitRole; detail?: string | null }) {
  const r = (ROLE_STYLE[role] ?? ROLE_STYLE.system!)();
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={`inline-flex h-5 w-5 items-center justify-center rounded text-[11px] font-bold ${r.cls}`}>{r.mark}</span>
      <span className={role === 'user' ? 'font-medium text-indigo-700 dark:text-indigo-300' : 'font-medium text-zinc-600 dark:text-zinc-400'}>
        {r.label}
        {detail ? <span className="font-normal text-zinc-500"> · {detail}</span> : null}
      </span>
    </span>
  );
}

/** 提问正文：按原样显示（平台也不把提问当 Markdown 渲染），左侧色条 + 浅底 + 加粗，与回答明显区分 */
export function QuestionBlock({ text }: { text: string }) {
  return (
    <div className="rounded-r-xl border-l-4 border-indigo-500 bg-indigo-50 px-4 py-3 text-[15px] leading-relaxed font-semibold break-words whitespace-pre-wrap text-zinc-900 dark:border-indigo-400 dark:bg-indigo-950/40 dark:text-zinc-50">
      {text}
    </div>
  );
}

/** 每组问答之间的分隔：第一条之后的提问上方加分隔线 */
export const QUESTION_GAP = 'mt-4 border-t border-zinc-200 pt-7 dark:border-zinc-800';

/** 出处标记：收到的分享显示“来自分享”，自己采集的不显示 */
export function OriginBadge({ source }: { source: Pick<SourceRecord, 'origin'> }) {
  if (originOf(source).kind !== 'share') return null;
  return <span className="shrink-0 rounded bg-violet-100 px-1.5 py-0.5 text-[11px] font-medium text-violet-800 dark:bg-violet-950 dark:text-violet-300">{t('来自分享')}</span>;
}
