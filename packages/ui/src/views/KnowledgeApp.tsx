import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { t } from '../i18n';
import { originOf, type Platform, type SourceRecord } from '@meshwiki/schema';
import { timeAgo } from '../labels';
import { useLive, useStore, type SearchKind } from '../store';
import { highlightTerms } from '../terms';
import { OriginBadge, PlatformBadge } from './common';
import { OrgNav, OrgPanel, useOrg, type OrgSelection } from './Org';
import { SearchKindToggle, SearchResultList, useSearch } from './SearchResults';
import { GroupView } from './TopicView';
import { GraphView } from './GraphView';
import { SourceView } from './SourceView';
import { ProductBrand, type ProductBrandProps } from './Brand';

/**
 * 地址栏 hash 路由：#/source/<id>[/unit/<unitId>][?q=<搜索词>&k=<semantic|exact>]。
 * 便于从侧边栏 / 搜索结果直接打开某个来源并定位到某一问（并带上搜索词以便高亮），也便于刷新后保持。
 */
interface Route {
  id: string | null;
  unit: string | null;
  q: string | null;
  k: SearchKind | null;
}
function readRoute(): Route {
  const m = /^#\/source\/([^/?#]+)(?:\/unit\/([^/?#]+))?(?:\?(.*))?/.exec(location.hash);
  const params = new URLSearchParams(m?.[3] ?? '');
  const k = params.get('k');
  return {
    id: m?.[1] ? decodeURIComponent(m[1]) : null,
    unit: m?.[2] ? decodeURIComponent(m[2]) : null,
    q: params.get('q'),
    k: k === 'exact' || k === 'semantic' ? k : null,
  };
}

function useRoute(): [Route, (id: string | null, unit?: string | null) => void] {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const on = () => setRoute(readRoute());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return [
    route,
    (id, unit) => (location.hash = id ? `#/source/${encodeURIComponent(id)}${unit ? `/unit/${encodeURIComponent(unit)}` : ''}` : ''),
  ];
}

type Filter = 'all' | 'ai' | 'web' | 'received' | Platform;

const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: 'all', label: t('全部') },
  { key: 'chatgpt', label: 'ChatGPT' },
  { key: 'gemini', label: 'Gemini' },
  { key: 'claude', label: 'Claude' },
  { key: 'web', label: t('网页') },
  { key: 'received', label: t('收到的分享') },
];

function matches(s: SourceRecord, f: Filter, q: string) {
  if (f === 'received') {
    if (originOf(s).kind !== 'share') return false;
  } else if (f === 'web') {
    if (s.source_type !== 'web_clip') return false;
  } else if (f === 'ai') {
    if (s.source_type !== 'ai_chat') return false;
  } else if (f !== 'all' && s.platform !== f) return false;
  return !q || (s.title || '').toLowerCase().includes(q) || s.source_url.toLowerCase().includes(q);
}

/**
 * 知识库主界面（v0）：左栏来源列表，右侧显示原文。
 * M5 起左栏增加“收件箱 / 领域 / 词条”导航，右侧增加词条页与领域图（见 docs/知识库界面与云端架构设计.md §2）。
 */
/**
 * searchHint：搜索时显示在结果上方的提示（如语义索引进度）。
 */
export function KnowledgeApp({
  onShare,
  onShareTopic,
  headerActions,
  brandOther,
  searchHint,
}: { onShare?: (sourceId: string) => void; onShareTopic?: (topicId: string) => void; headerActions?: ReactNode; searchHint?: ReactNode; /** 左上角另一个产品（MeshChat）的入口 */ brandOther?: ProductBrandProps['other'] } = {}) {
  const store = useStore();
  const [route, select] = useRoute();
  const selectedId = route.id;
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState(() => route.q ?? '');
  const [kind, setKind] = useState<SearchKind>(() => route.k ?? 'semantic');
  // 从侧边栏带着搜索词打开时，同步到搜索框
  useEffect(() => {
    if (route.q !== null) setQuery(route.q);
    if (route.k) setKind(route.k);
  }, [route.q, route.k]);
  const sources = useLive((s) => s.listSources(), []);
  const counts = useLive((s) => s.unitCounts(), []);
  const q = query.trim().toLowerCase();
  // 支持全文 + 语义搜索时，输入内容即搜索问答正文；否则按标题筛选
  const searching = !!store.search && !!q;
  const { results, error: searchError } = useSearch(query, !!store.search, kind);
  const terms = useMemo(() => (searching ? highlightTerms(query, kind) : undefined), [searching, query, kind]);
  const sourceById = useMemo(() => new Map((sources ?? []).map((s) => [s.id, s])), [sources]);
  // 按领域 / 主题筛选
  const [orgSel, setOrgSel] = useState<OrgSelection>({ kind: 'all' });
  /** 右侧显示方式：列表（内容页）或领域图 */
  const [graphMode, setGraphMode] = useState(false);
  const org = useOrg();
  const orgFilter = useMemo(() => (org ? org.sourceFilter(orgSel) : null), [org, orgSel]);
  /** 选中主题 / 领域：右侧显示主题页 / 领域页 */
  const pickOrg = (s: OrgSelection) => {
    setOrgSel(s);
    if (s.kind === 'topic' || s.kind === 'domain') select(null);
  };
  const shownResults = useMemo(
    () => (results ?? []).filter((r) => {
      const s = sourceById.get(r.source_id);
      return !!s && matches(s, filter, '') && (!orgFilter || orgFilter(s.id));
    }),
    [results, sourceById, filter, orgFilter],
  );
  const shown = useMemo(
    () => (sources ?? []).filter((s) => matches(s, filter, searching ? '' : q) && (!orgFilter || orgFilter(s.id))),
    [sources, filter, q, searching, orgFilter],
  );
  const selected = sources?.find((s) => s.id === selectedId);
  /** 删除后的提示 */
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (selectedId) setNotice(null);
  }, [selectedId]);

  useEffect(() => {
    document.title = selected ? `${selected.title || t('未命名会话')} · MeshWiki` : t('MeshWiki 知识库');
  }, [selected]);

  return (
    <div className="flex h-screen flex-col">
      <header className="mw-topbar relative z-20 flex shrink-0 items-center gap-4 px-4 py-2.5">
        <h1 className="sr-only">{t('MeshWiki 知识库')}</h1>
        <ProductBrand current="wiki" suffix={t('知识库')} other={brandOther} />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={!store.search ? t('按标题或网址筛选…') : kind === 'exact' ? t('精确搜索：原文逐字包含（短语可加引号）…') : t('搜索问答内容（支持换种说法）…')}
          className="w-full max-w-md rounded-md border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-sm outline-none focus:border-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 dark:focus:border-zinc-600"
        />
        {store.search ? <SearchKindToggle kind={kind} onChange={setKind} /> : null}
        {store.orgSnapshot ? (
          <span className="inline-flex shrink-0 overflow-hidden rounded-md border border-zinc-300 text-xs dark:border-zinc-700">
            {([t('列表'), t('图谱')] as const).map((label, i) => (
              <button
                key={label}
                onClick={() => setGraphMode(i === 1)}
                className={`px-2 py-0.5 ${graphMode === (i === 1) ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900' : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-900'}`}
              >
                {label}
              </button>
            ))}
          </span>
        ) : null}
        <span className="ml-auto text-xs whitespace-nowrap text-zinc-500">{sources ? t`共 ${sources.length} 个来源` : ''}</span>
        {headerActions}
      </header>

      <div className="flex min-h-0 flex-1">
        {/* 左栏：窄屏时选中内容后隐藏 */}
        <nav className={`w-full shrink-0 flex-col border-r border-zinc-200 md:flex md:w-80 dark:border-zinc-800 ${selected ? 'hidden' : 'flex'}`}>
          <div className="flex shrink-0 flex-wrap gap-1 border-b border-zinc-200 px-3 py-2 dark:border-zinc-800">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                onClick={() => setFilter(f.key)}
                className={`rounded-full px-2.5 py-0.5 text-xs ${
                  filter === f.key ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900' : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-900'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
          <OrgNav sel={orgSel} onSelect={pickOrg} sourceIds={(sources ?? []).map((s) => s.id)} />
          <OrgPanel sel={orgSel} onSelect={pickOrg} />
          {searching ? (
            <div className="shrink-0 border-b border-zinc-200 px-4 py-1.5 text-xs text-zinc-500 dark:border-zinc-800">
              {searchError ? <span className="text-red-600">{t('搜索失败：')}{searchError}</span> : results === undefined ? t('搜索中…') : t`${shownResults.length} 条结果`}
              {searchHint && kind === 'semantic' ? <div className="mt-0.5 text-amber-700 dark:text-amber-400">{searchHint}</div> : null}
            </div>
          ) : null}
          <ul className="min-h-0 flex-1 overflow-y-auto">
            {searching ? (
              results !== undefined && !shownResults.length ? (
                <li className="px-4 py-10 text-center text-sm text-zinc-500">{t('没有找到相关内容')}</li>
              ) : (
                <SearchResultList results={shownResults} activeDocId={route.unit} onPick={(r) => select(r.source_id, r.doc_id)} />
              )
            ) : !sources ? null : !shown.length ? (
              <li className="px-4 py-10 text-center text-sm text-zinc-500">{sources.length ? t('没有符合条件的内容') : t('还没有采集到内容。在 ChatGPT 或 Gemini 中提问，回复完成后会自动出现在这里。')}</li>
            ) : (
              shown.map((s) => (
                <li key={s.id}>
                  <button
                    onClick={() => select(s.id)}
                    className={`block w-full border-b border-zinc-100 px-4 py-2.5 text-left dark:border-zinc-900 ${
                      s.id === selectedId ? 'bg-zinc-100 dark:bg-zinc-900' : 'hover:bg-zinc-50 dark:hover:bg-zinc-900/50'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <PlatformBadge p={s.platform} />
                      <OriginBadge source={s} />
                      <span className="truncate text-sm font-medium">{s.title || t('未命名会话')}</span>
                    </span>
                    <span className="mt-0.5 block text-xs text-zinc-500">
                      {s.source_type === 'web_clip' ? t`${counts?.get(s.id) ?? 0} 段摘录` : t`${counts?.get(s.id) ?? 0} 问`} · {timeAgo(s.last_captured_at)}
                    </span>
                  </button>
                </li>
              ))
            )}
          </ul>
        </nav>

        <main className={`min-w-0 flex-1 overflow-y-auto ${selected || graphMode ? 'block' : 'hidden md:block'}`}>
          {graphMode && sources ? (
            <GraphView
              sources={sources}
              onOpen={(id) => {
                setGraphMode(false);
                select(id);
              }}
              onSelect={(s) => {
                setGraphMode(false);
                pickOrg(s);
              }}
            />
          ) : selected ? (
            <>
              <button onClick={() => select(null)} className="px-4 pt-3 text-xs text-sky-700 md:hidden dark:text-sky-400">
                {t('← 返回列表')}
              </button>
              <SourceView
                key={selected.id}
                source={selected}
                focusUnitId={route.unit}
                onOrgSelect={pickOrg}
                highlight={terms}
                onShare={onShare}
                onDeleted={({ stoppedCapture }) => {
                  select(null);
                  setNotice(stoppedCapture ? t('已删除。这个对话已设为不再采集；如需重新采集，可在该对话页面打开侧边栏，重新允许采集。') : t('已删除。'));
                }}
              />
            </>
          ) : (orgSel.kind === 'topic' || orgSel.kind === 'domain') && !selectedId && sources ? (
            <GroupView sel={orgSel} sources={sources} onOpen={(id) => select(id)} onSelect={setOrgSel} onShareTopic={onShareTopic} />
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-zinc-500">
              {notice ?? (selectedId && sources ? t('这个来源不存在或已被删除') : t('从左侧选择一个会话或网页摘录'))}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
