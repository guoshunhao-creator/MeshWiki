import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import type { SearchKind, SearchResult } from '../store';
import { useStore } from '../store';
import { PlatformBadge } from './common';

/** 搜索（防抖）：返回 undefined 表示正在搜索 */
export function useSearch(query: string, enabled: boolean, kind: SearchKind = 'semantic', limit = 30): { results: SearchResult[] | undefined; error: string | null } {
  const store = useStore();
  const [results, setResults] = useState<SearchResult[] | undefined>([]);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    const q = query.trim();
    if (!enabled || !store.search || !q) {
      setResults([]);
      setError(null);
      return;
    }
    const n = ++seq.current;
    setResults(undefined);
    const t = setTimeout(() => {
      store.search!(q, limit, kind).then(
        (r) => n === seq.current && (setResults(r), setError(null)),
        (e: unknown) => n === seq.current && (setResults([]), setError(e instanceof Error ? e.message : String(e))),
      );
    }, kind === 'exact' ? 150 : 250);
    return () => clearTimeout(t);
  }, [query, enabled, store, limit, kind]);
  return { results, error };
}

/** 搜索结果列表：每条定位到具体某一问，摘要中高亮命中词 */
export function SearchResultList({
  results,
  activeDocId,
  onPick,
}: {
  results: SearchResult[];
  activeDocId?: string | null;
  onPick: (r: SearchResult) => void;
}) {
  return (
    <>
      {results.map((r) => (
        <li key={r.doc_id}>
          <button
            onClick={() => onPick(r)}
            className={`block w-full border-b border-zinc-100 px-4 py-2.5 text-left dark:border-zinc-900 ${
              r.doc_id === activeDocId ? 'bg-zinc-100 dark:bg-zinc-900' : 'hover:bg-zinc-50 dark:hover:bg-zinc-900/50'
            }`}
          >
            <span className="flex items-center gap-2 text-xs text-zinc-500">
              <PlatformBadge p={r.platform} />
              {r.received ? <span className="text-violet-700 dark:text-violet-300">{t('来自分享')}</span> : null}
              <span className="truncate">{r.source_title || t('未命名会话')}</span>
            </span>
            {r.question ? <span className="mt-1 line-clamp-2 block text-sm font-medium text-indigo-800 dark:text-indigo-300">{r.question}</span> : null}
            <span className="mt-0.5 line-clamp-3 block text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
              {r.snippet[0]}
              {r.snippet[1] ? <mark className="rounded-sm bg-amber-200 px-0.5 text-zinc-900 dark:bg-amber-700/60 dark:text-zinc-100">{r.snippet[1]}</mark> : null}
              {r.snippet[2]}
            </span>
          </button>
        </li>
      ))}
    </>
  );
}

/** 搜索方式切换：语义（理解意思）/ 精确（逐字包含） */
export function SearchKindToggle({ kind, onChange }: { kind: SearchKind; onChange: (k: SearchKind) => void }) {
  const item = (k: SearchKind, label: string, title: string) => (
    <button
      type="button"
      title={title}
      onClick={() => onChange(k)}
      className={`px-2 py-0.5 text-xs whitespace-nowrap ${kind === k ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900' : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-900'}`}
    >
      {label}
    </button>
  );
  return (
    <span className="inline-flex shrink-0 overflow-hidden rounded-md border border-zinc-300 dark:border-zinc-700">
      {item('semantic', t('语义'), t('理解意思：换种说法也能找到'))}
      {item('exact', t('精确'), t('原文逐字包含搜索词（不分大小写）；多个词用空格分开须同时出现，短语可加引号'))}
    </span>
  );
}
