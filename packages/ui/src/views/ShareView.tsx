import { Fragment, type ReactNode } from 'react';
import { t } from '../i18n';
import type { ShareItem, ShareSnapshot } from '@meshwiki/schema';
import { Markdown } from '../markdown/Markdown';
import { PLATFORM_LABEL } from '../labels';
import { PlatformBadge, QUESTION_GAP, QuestionBlock, RoleTag } from './common';
import { EditableTitle } from './EditableTitle';
import { StickyToolbar } from './Toolbar';

function hasGenUi(item: ShareItem, snap: ShareSnapshot) {
  return item.content_format !== 'markdown' || (item.role === 'assistant' && snap.sources[item.source_index]?.platform === 'chatgpt');
}

/** 编辑器预览专用：标识每条内容，显示未选中的内容并支持定位 */
export interface ShareViewEditing {
  /** 与 snapshot.items 一一对应的键（单元 ID） */
  keys: string[];
  /** 未选中的键：淡化折叠显示，不计入条数 */
  excluded: ReadonlySet<string>;
  /** 当前定位的键：高亮 */
  focused: string | null;
  onInclude: (key: string) => void;
  /** 在预览中直接修改分享标题 */
  onTitle?: (title: string) => void;
}

/** 预览中每条内容的元素 id，供编辑器滚动定位 */
export const shareItemDomId = (key: string) => `mw-share-item-${key}`;

/**
 * 分享页正文：分享编辑器的预览与服务器上的分享页共用同一个组件，所见即所得。
 * actions：固定在内容上方的工具栏（继续追问、保存、复制等）；actionsNote：工具栏下方的提示；footer：页脚（品牌标识、引导）。
 */
export function ShareView({
  snapshot: s,
  actions,
  actionsNote,
  footer,
  editing,
}: {
  snapshot: ShareSnapshot;
  actions?: ReactNode;
  actionsNote?: ReactNode;
  footer?: ReactNode;
  editing?: ShareViewEditing;
}) {
  const count = editing ? s.items.filter((_, i) => !editing.excluded.has(editing.keys[i] ?? '')).length : s.items.length;
  const src = s.sources[0];
  const multi = s.sources.length > 1;
  return (
    <article className="mx-auto max-w-3xl px-6 py-8">
      <header className="mb-6">
        {editing?.onTitle ? (
          <div className="flex items-start gap-1.5">
            <EditableTitle title={s.title} onSave={editing.onTitle} className="text-2xl font-semibold">
              <h1 className="min-w-0 text-2xl leading-snug font-semibold">{s.title}</h1>
            </EditableTitle>
          </div>
        ) : (
          <h1 className="text-2xl leading-snug font-semibold">{s.title}</h1>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500">
          {multi ? (
            <>
              {[...new Set(s.sources.map((x) => x.platform))].map((p) => (
                <PlatformBadge key={p} p={p} />
              ))}
              <span>{t`来自 ${s.sources.length} 段对话`}</span>
            </>
          ) : null}
          {src && !multi ? <PlatformBadge p={src.platform} /> : null}
          {src && !multi ? (
            src.url ? (
              <a href={src.url} target="_blank" rel="noreferrer noopener" className="underline hover:text-zinc-900 dark:hover:text-zinc-100">
                {src.source_type === 'web_clip' ? t('原网页') : t`原${PLATFORM_LABEL[src.platform]}对话`}
              </a>
            ) : (
              <span>{t('来自')} {PLATFORM_LABEL[src.platform]}</span>
            )
          ) : null}
          <span>{new Date(s.created_at).toLocaleDateString()}</span>
          <span>{count} {t('条内容')}</span>
        </div>
        {s.note_md ? (
          <div className="mt-4 rounded-lg border-l-4 border-sky-400 bg-sky-50 px-4 py-3 dark:border-sky-600 dark:bg-sky-950/30">
            <div className="mb-1 text-xs font-medium text-sky-800 dark:text-sky-300">{t('分享者说明')}</div>
            <Markdown source={s.note_md} />
          </div>
        ) : null}
      </header>
      {actions ? <StickyToolbar note={actionsNote}>{actions}</StickyToolbar> : null}

      <ol className="space-y-6">
        {s.items.map((item, i) => {
          const key = editing?.keys[i];
          // 多个来源：每段对话开始处显示小标题
          const srcHead = multi && (i === 0 || s.items[i - 1]?.source_index !== item.source_index) ? s.sources[item.source_index] : undefined;
          const off = !!key && !!editing?.excluded.has(key);
          const focused = !!key && editing?.focused === key;
          return (
          <Fragment key={key ?? i}>
          {srcHead ? (
            <li className="mt-10 border-b border-zinc-200 pb-2 first:mt-0 dark:border-zinc-800">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="text-xs text-zinc-500">{t('对话')} {item.source_index + 1}</span>
                <PlatformBadge p={srcHead.platform} />
                <span className="font-medium">{srcHead.title || t('未命名')}</span>
                {srcHead.url ? (
                  <a href={srcHead.url} target="_blank" rel="noreferrer noopener" className="text-xs text-zinc-500 underline">
                    {t('原文')}
                  </a>
                ) : null}
              </div>
            </li>
          ) : null}
          <li
            id={key ? shareItemDomId(key) : undefined}
            className={`scroll-mt-12 rounded-lg transition-shadow duration-300 ${item.role === 'user' && i > 0 && !off ? QUESTION_GAP : ''} ${focused ? 'ring-2 ring-sky-400 ring-offset-4 ring-offset-white dark:ring-offset-zinc-950' : ''} ${
              off ? 'relative max-h-40 overflow-hidden border border-dashed border-zinc-300 p-3 dark:border-zinc-700 [&>:not(.mw-keep)]:opacity-45' : ''
            }`}
          >
            {off ? (
              <div className="mw-keep absolute top-2 right-2 z-[1] flex items-center gap-2 rounded border border-zinc-200 bg-white px-2 py-0.5 text-xs shadow-sm dark:border-zinc-800 dark:bg-zinc-950">
                <span className="text-zinc-500">{t('未选中 · 不会分享')}</span>
                <button onClick={() => editing!.onInclude(key!)} className="text-sky-700 hover:underline dark:text-sky-400">
                  {t('选中')}
                </button>
              </div>
            ) : null}
            <div className="mb-2 text-xs">
              <RoleTag role={item.role} detail={item.role === 'web_excerpt' ? item.author : item.role === 'user' ? null : item.model_name} />
            </div>
            {item.role === 'user' ? (
              <QuestionBlock text={item.content_md} />
            ) : (
              <div className={item.role === 'web_excerpt' ? 'border-l-2 border-zinc-200 pl-4 dark:border-zinc-800' : 'px-1'}>
                <Markdown source={item.content_md} genui={hasGenUi(item, s)} />
              </div>
            )}
            {off ? <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-white dark:from-zinc-950" /> : null}
          </li>
          </Fragment>
          );
        })}
      </ol>

      {footer ? <footer className="mt-10 border-t border-zinc-200 pt-5 text-sm text-zinc-500 dark:border-zinc-800">{footer}</footer> : null}
    </article>
  );
}
