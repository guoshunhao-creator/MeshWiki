import { branchPoints, chatTimes } from '@meshwiki/ui/thread';
import { t, tx } from '../../lib/i18n';
import { LangToggle } from '../../lib/lang-ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { DexieRepository } from '@meshwiki/storage';
import { parseExportFile, siteDomain } from '@meshwiki/capture';
import type { Platform, QAUnit, SourceRecord } from '@meshwiki/schema';
import { call, callTab } from '../../lib/bus';
import { useActiveTab } from '../../lib/active-tab';
import { blockedDomainOf, convKey, setAutoCapture, setDomainBlocked, setExcluded, setShareServer, setSimulateApiFailure } from '../../lib/settings';
import { useCaptureSettings, useHealth } from '../../lib/use-settings';
import { DEGRADED_THRESHOLD, isDegraded } from '../../lib/health';
import { openKnowledge, openShare } from '../../lib/open-knowledge';
import { AccountAvatar } from '../../account/AccountUI';
import { openCloud } from '../../lib/account';
import { EditableTitle, ProductBrand } from '@meshwiki/ui';
import { describeSearchStatus } from '../../lib/search-status';
import { useSearchStatus } from '../../lib/use-search-status';
import type { SearchKind, SearchResult } from '@meshwiki/ui';

// 侧边栏只读访问同一个 IndexedDB；写入统一经后台
const repo = new DexieRepository();

const PLATFORM_LABEL: Record<Platform, string> = {
  chatgpt: 'ChatGPT',
  gemini: 'Gemini',
  claude: 'Claude',
  deepseek: 'DeepSeek',
  github: 'GitHub',
  get web() {
    return t('网页');
  },
  meshchat: 'MeshChat',
};
const PLATFORM_COLOR: Partial<Record<Platform, string>> = {
  chatgpt: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300',
  gemini: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300',
  claude: 'bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300',
};


function timeAgo(ts: number) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return t('刚刚');
  if (s < 3600) return t`${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return t`${Math.floor(s / 3600)} 小时前`;
  return new Date(ts).toLocaleDateString();
}

function PlatformBadge({ p }: { p: Platform }) {
  return <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${PLATFORM_COLOR[p] ?? 'bg-zinc-100 dark:bg-zinc-800'}`}>{PLATFORM_LABEL[p]}</span>;
}

export function App() {
  const tab = useActiveTab();
  /**
   * 显示哪个会话：
   * - undefined：跟随当前标签页（默认）；当前页已采集则显示它，否则显示列表
   * - null / 会话 ID：用户手动返回列表或打开了别的会话；切换标签页或页面跳转后恢复跟随
   */
  const [override, setOverride] = useState<string | null | undefined>(undefined);
  const [status, setStatus] = useState('');
  const settings = useCaptureSettings();
  const health = useHealth();
  const isAi = tab.kind === 'ai';
  const excluded = !!(isAi && tab.platform && tab.externalId && settings.excluded.includes(convKey(tab.platform, tab.externalId)));
  const site = siteDomain(tab.url);
  /** 当前网站命中的黑名单项（可能是上级域名） */
  const siteBlocked = blockedDomainOf(settings, tab.url);
  useEffect(() => {
    setOverride(undefined);
    setStatus('');
  }, [tab.tabId, tab.url]);

  const tabSource = useLiveQuery(
    () => (tab.platform && tab.externalId ? repo.db.sources.where('[platform+external_id]').equals([tab.platform, tab.externalId]).first() : undefined),
    [tab.platform, tab.externalId],
  );
  const shownId = override === undefined ? (tabSource?.id ?? null) : override;
  const sources = useLiveQuery(() => repo.listSources(), []);
  const [query, setQuery] = useState('');
  // 会话列表区域（含搜索）可整体收起，记住上次状态
  const [listOpen, setListOpen] = useState(() => {
    try {
      return localStorage.getItem('mw.sidepanel.listOpen') !== '0';
    } catch {
      return true;
    }
  });
  const toggleList = () =>
    setListOpen((v) => {
      try {
        localStorage.setItem('mw.sidepanel.listOpen', v ? '0' : '1');
      } catch {
        /* 忽略 */
      }
      return !v;
    });
  const [kind, setKind] = useState<SearchKind>('semantic');
  const counts = useLiveQuery(async () => {
    const m = new Map<string, number>();
    await repo.db.units.each((u) => {
      if (u.deleted_at === null && u.role !== 'assistant') m.set(u.source_id, (m.get(u.source_id) ?? 0) + 1);
    });
    return m;
  }, []);

  async function captureNow() {
    if (!tab.tabId) return;
    setStatus(t('采集中…'));
    try {
      let r;
      try {
        r = await callTab(tab.tabId, 'capture.now');
      } catch {
        // 页面里没有内容脚本（如扩展更新后未刷新页面）：补注入后重试一次
        if (!(await call('tab.ensureScript', { tabId: tab.tabId, url: tab.url ?? undefined }))) throw new Error('unsupported');
        await new Promise((res) => setTimeout(res, 500));
        r = await callTab(tab.tabId, 'capture.now');
      }
      setStatus(tx(r.message));
      if (r.ok) setOverride(undefined); // 采集完成后回到“跟随当前页”，自动显示刚采集的会话
    } catch {
      setStatus(t('当前页面不是已支持的 AI 对话页（ChatGPT / Gemini / Claude），或页面需要刷新'));
    }
  }

  /** 普通网页：保存本页正文。首次在某站点使用时向用户申请该站点的访问权限 */
  async function clipPage() {
    if (!tab.tabId || !tab.url) return;
    const origin = `${new URL(tab.url).origin}/*`;
    // permissions.request 必须在用户点击的同步调用链中发起
    const granted = await browser.permissions.request({ origins: [origin] });
    if (!granted) {
      setStatus(t('未授予该网站的访问权限，无法保存。也可以在网页上右键选择“MeshWiki：保存本页正文”。'));
      return;
    }
    setStatus(t('正在保存本页正文…'));
    try {
      await call('clip.run', { tabId: tab.tabId, mode: 'page' });
      setStatus(t('已保存（结果见网页右下角提示）。保存部分内容：选中后右键“MeshWiki：保存选中内容”。'));
      setOverride(undefined);
    } catch (e) {
      setStatus(t`保存失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // 当前页提示：已支持的平台但尚未采集，或者正在看的不是当前页的会话
  let hint = '';
  if (siteBlocked) hint = t`此网站在黑名单中（${siteBlocked}）：不采集、不保存，已保存的内容保留`;
  else if (isAi && tab.platform && !tab.externalId)
    hint = settings.autoCapture ? t`当前是 ${PLATFORM_LABEL[tab.platform]} 新对话，发出第一个问题后会自动采集` : t`当前是 ${PLATFORM_LABEL[tab.platform]} 新对话（自动采集已关闭）`;
  else if (isAi && tab.platform && !excluded && tabSource === undefined) hint = t`当前 ${PLATFORM_LABEL[tab.platform]} 对话尚未采集，可点“采集当前页”`;

  return (
    <div className="flex h-screen flex-col">
      <header className="mw-topbar shrink-0 px-3 pt-2 pb-1.5">
        <div className="flex items-center gap-2">
          <h1 className="sr-only">MeshWiki</h1>
          <ProductBrand current="wiki" compact other={{ onClick: (e) => (e.preventDefault(), void openCloud('/chat')) }} />
          <span className="flex-1" />
          <LangToggle />
          <AccountAvatar size={24} />
        </div>
        <div className="mt-1.5 flex items-center gap-2">
          <button
            onClick={() => void openKnowledge(shownId ?? undefined)}
            title={t('在新标签页打开知识库，阅读排版后的完整内容')}
            className="shrink-0 rounded-md border border-zinc-200 px-2 py-0.5 text-xs whitespace-nowrap text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900"
          >
            {t('知识库 ↗')}
          </button>
          <span className="flex-1" />
          <Switch
            label={t('自动采集')}
            checked={settings.autoCapture}
            disabled={!settings.loaded}
            onChange={(on) => void setAutoCapture(on)}
            title={settings.autoCapture ? t('自动采集已开启：回复完成后自动保存对话') : t('自动采集已关闭：只在点击“采集当前页”时保存')}
          />
          {tab.kind === 'web' ? (
            <button
              onClick={() => void clipPage()}
              disabled={!!siteBlocked}
              title={siteBlocked ? t('此网站在黑名单中') : t('保存本页正文；只保存一部分时，选中内容后右键“MeshWiki：保存选中内容”')}
              className="shrink-0 rounded-md bg-sky-600 px-2.5 py-1 text-xs font-medium whitespace-nowrap text-white shadow-sm hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {t('保存本页')}
            </button>
          ) : (
            <button
              onClick={captureNow}
              disabled={!isAi || !tab.externalId || excluded || !!siteBlocked}
              title={siteBlocked ? t('此网站在黑名单中') : excluded ? t('此对话已设为不采集') : undefined}
              className="shrink-0 rounded-md bg-sky-600 px-2.5 py-1 text-xs font-medium whitespace-nowrap text-white shadow-sm hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {t('采集当前页')}
            </button>
          )}
        </div>
      </header>
      {settings.simulateApiFailure ? (
        <p className="shrink-0 border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
          {t('开发者选项“模拟接口故障”已开启：所有采集都会走页面兜底。测试完请在底部关闭。')}
        </p>
      ) : null}
      {settings.autoCapture
        ? (Object.entries(health) as Array<[Platform, NonNullable<(typeof health)[Platform]>]>)
            .filter(([, h]) => isDegraded(h))
            .map(([p, h]) => (
              <div key={p} className="shrink-0 border-b border-red-200 bg-red-50 px-3 py-1.5 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
                <p className="font-medium">
                  {t`⚠ ${PLATFORM_LABEL[p]} 接口采集连续失败 ${h.consecutiveFailures} 次（≥${DEGRADED_THRESHOLD}），正在用页面内容兜底，可能不完整`}
                </p>
                {h.lastError ? <p className="mt-0.5 truncate opacity-80" title={h.lastError}>{t('最近错误：')}{tx(h.lastError)}</p> : null}
              </div>
            ))
        : null}
      {status || hint ? (
        <p className="shrink-0 border-b border-zinc-200 px-3 py-1.5 text-xs text-zinc-600 dark:border-zinc-800 dark:text-zinc-400">{status || hint}</p>
      ) : null}
      {site && (tab.kind === 'web' || siteBlocked) ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-zinc-200 px-3 py-1.5 text-xs dark:border-zinc-800">
          <span className="text-zinc-500">{t('当前网站')}</span>
          <span className={`min-w-0 flex-1 truncate ${siteBlocked ? 'text-amber-700 dark:text-amber-400' : 'text-zinc-700 dark:text-zinc-300'}`} title={site}>
            {site}
            {siteBlocked ? t(' · 黑名单') : ''}
          </span>
          <Switch
            label={t('允许保存')}
            checked={!siteBlocked}
            disabled={!settings.loaded}
            onChange={(on) => void setDomainBlocked(on ? siteBlocked! : site, !on)}
            title={siteBlocked ? t`从黑名单移除 ${siteBlocked}` : t`把 ${site}（含子域名）加入黑名单：不采集、不保存`}
          />
        </div>
      ) : null}
      {isAi && tab.platform && tab.externalId && !siteBlocked ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-zinc-200 px-3 py-1.5 text-xs dark:border-zinc-800">
          <span className="text-zinc-500">{t('当前对话')}</span>
          <span className={`flex-1 ${excluded ? 'text-amber-700 dark:text-amber-400' : 'text-zinc-700 dark:text-zinc-300'}`}>
            {excluded ? t('不采集（已有数据保留）') : settings.autoCapture ? t('自动采集中') : t('仅手动采集')}
          </span>
          <Switch
            label={t('采集此对话')}
            checked={!excluded}
            disabled={!settings.loaded}
            onChange={(on) => void setExcluded(tab.platform!, tab.externalId!, !on)}
            title={t('关闭后，此对话的自动与手动采集都停止')}
          />
        </div>
      ) : null}
      {tabSource && shownId !== tabSource.id ? (
        <button
          className="shrink-0 border-b border-zinc-200 px-3 py-1.5 text-left text-xs text-sky-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-sky-400 dark:hover:bg-zinc-900"
          onClick={() => setOverride(undefined)}
        >
          {t('↩ 展开当前页的对话：')}{tabSource.title || t('未命名会话')}
        </button>
      ) : null}

      {/* 与“网站黑名单”同样的折叠菜单样式（原生 details 三角标记），内容（搜索 + 列表）在下方按状态显示 */}
      <details
        open={listOpen}
        onToggle={(e) => {
          if (e.currentTarget.open !== listOpen) toggleList();
        }}
        className="shrink-0 border-b border-zinc-200 px-3 py-2 text-xs dark:border-zinc-800"
      >
        <summary className="cursor-pointer text-zinc-600 dark:text-zinc-400">{t('已采集的会话')}{sources ? t`（${sources.length}）` : ''}</summary>
      </details>
      {listOpen ? <SidebarSearch query={query} onQuery={setQuery} kind={kind} onKind={setKind} /> : null}
      {/* 只有这里滚动：展开会话的标题栏可以吸顶，长对话中随时可收起 */}
      <main className="flex-1 overflow-y-auto">
        {listOpen ? (
          <>
            {query.trim() ? <SidebarResults query={query} kind={kind} /> : null}
            <div hidden={!!query.trim()}>
              <SourceList
                sources={sources}
                counts={counts}
                expandedId={shownId}
                tabSourceId={tabSource?.id ?? null}
                onToggle={(id) => setOverride(id === shownId ? null : id)}
              />
            </div>
          </>
        ) : null}
        <BlocklistPanel domains={settings.blockedDomains} currentSite={siteBlocked ? null : site} />
        <LogPanel />
        <ImportBar />
      </main>
    </div>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={`h-4 w-4 shrink-0 text-zinc-400 transition-transform duration-150 ${open ? 'rotate-90' : ''}`}>
      <path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 搜索框：全文 + 语义搜索已采集的问答 */
function SidebarSearch({ query, onQuery, kind, onKind }: { query: string; onQuery: (q: string) => void; kind: SearchKind; onKind: (k: SearchKind) => void }) {
  const opt = (k: SearchKind, label: string, title: string) => (
    <button
      type="button"
      title={title}
      onClick={() => onKind(k)}
      className={`px-1.5 py-0.5 text-xs ${kind === k ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900' : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-900'}`}
    >
      {label}
    </button>
  );
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-zinc-200 px-3 py-2 dark:border-zinc-800">
      <span className="inline-flex shrink-0 overflow-hidden rounded border border-zinc-300 dark:border-zinc-700">
        {opt('semantic', t('语义'), t('理解意思：换种说法也能找到'))}
        {opt('exact', t('精确'), t('原文逐字包含搜索词'))}
      </span>
      <input
        type="search"
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        placeholder={kind === 'exact' ? t('原文逐字包含…') : t('搜索已保存的问答…')}
        className="min-w-0 flex-1 rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-sm outline-none focus:border-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 dark:focus:border-zinc-600"
      />
    </div>
  );
}

/** 搜索结果：点击在知识库中打开并定位到该问 */
function SidebarResults({ query, kind }: { query: string; kind: SearchKind }) {
  const status = useSearchStatus();
  const [results, setResults] = useState<SearchResult[] | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setResults(undefined);
    const t = setTimeout(() => {
      call('search.query', { q: query.trim(), limit: 20, kind }).then(
        (r) => live && (setResults(r), setError(null)),
        (e: unknown) => live && (setResults([]), setError(e instanceof Error ? e.message : String(e))),
      );
    }, kind === 'exact' ? 150 : 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, kind]);
  const hint = kind === 'semantic' ? describeSearchStatus(status) : null;
  return (
    <div>
      <div className="px-3 py-1.5 text-xs text-zinc-500">
        {error ? <span className="text-red-600">{t('搜索失败：')}{error}</span> : results === undefined ? t('搜索中…') : t`${results.length} 条结果`}
        {hint ? <div className="text-amber-700 dark:text-amber-400">{hint}</div> : null}
      </div>
      <ul className="divide-y divide-zinc-100 dark:divide-zinc-900">
        {(results ?? []).map((r) => (
          <li key={r.doc_id}>
            <button onClick={() => void openKnowledge(r.source_id, r.doc_id, { q: query.trim(), kind })} className="block w-full px-3 py-2 text-left hover:bg-zinc-50 dark:hover:bg-zinc-900" title={t('在知识库中打开')}>
              <span className="flex items-center gap-2 text-xs text-zinc-500">
                <PlatformBadge p={r.platform} />
                <span className="truncate">{r.source_title || t('未命名会话')}</span>
              </span>
              {r.question ? <span className="mt-0.5 line-clamp-2 block font-medium text-indigo-800 dark:text-indigo-300">{r.question}</span> : null}
              <span className="mt-0.5 line-clamp-2 block text-xs text-zinc-600 dark:text-zinc-400">
                {r.snippet[0]}
                {r.snippet[1] ? <mark className="rounded-sm bg-amber-200 px-0.5 text-zinc-900 dark:bg-amber-700/60 dark:text-zinc-100">{r.snippet[1]}</mark> : null}
                {r.snippet[2]}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SourceList({
  sources,
  counts,
  expandedId,
  tabSourceId,
  onToggle,
}: {
  sources?: SourceRecord[];
  counts?: Map<string, number>;
  expandedId: string | null;
  tabSourceId: string | null;
  onToggle: (id: string) => void;
}) {
  if (!sources) return null;
  if (!sources.length)
    return (
      <div className="px-3 py-10 text-center text-zinc-500">
        <p>{t('还没有采集到对话。')}</p>
        <p className="mt-1 text-xs">{t('在 ChatGPT 或 Gemini 中提问，回复完成后会自动出现在这里；普通网页可右键“MeshWiki：保存选中内容”。')}</p>
      </div>
    );
  return (
    <ul className="divide-y divide-zinc-100 dark:divide-zinc-900">
      {sources.map((s) => (
        <SourceItem key={s.id} source={s} count={counts?.get(s.id) ?? 0} expanded={s.id === expandedId} isTabPage={s.id === tabSourceId} onToggle={() => onToggle(s.id)} />
      ))}
    </ul>
  );
}

function SourceItem({ source: s, count, expanded, isTabPage, onToggle }: { source: SourceRecord; count: number; expanded: boolean; isTabPage: boolean; onToggle: () => void }) {
  const ref = useRef<HTMLLIElement>(null);
  // 展开时（包括切换标签页自动展开）滚动到该项
  useEffect(() => {
    if (expanded) ref.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [expanded]);
  return (
    <li ref={ref}>
      <button
        onClick={onToggle}
        aria-expanded={expanded}
        title={expanded ? t('收起') : t('展开')}
        className={`flex w-full items-start gap-1.5 px-3 py-2 text-left hover:bg-zinc-50 dark:hover:bg-zinc-900 ${
          expanded ? 'sticky top-0 z-[5] border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950' : ''
        }`}
      >
        <span className="pt-0.5">
          <Chevron open={expanded} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <PlatformBadge p={s.platform} />
            <span className="flex-1 truncate font-medium">{s.title || t('未命名会话')}</span>
            {isTabPage ? <span className="shrink-0 rounded bg-sky-100 px-1 text-[11px] text-sky-800 dark:bg-sky-900/40 dark:text-sky-300">{t('当前页')}</span> : null}
          </span>
          <span className="mt-0.5 block text-xs text-zinc-500">
            {s.source_type === 'web_clip' ? t`${count} 段摘录` : t`${count} 问`} · {timeAgo(s.last_captured_at)}{s.source_type === 'web_clip' ? t('保存') : t('采集')}
          </span>
        </span>
      </button>
      {expanded ? (
        <div className="border-l-2 border-zinc-200 py-2 pr-3 pl-3 ml-3 dark:border-zinc-800">
          <div className="mb-2 flex gap-3 text-xs">
            <button onClick={() => void openKnowledge(s.id)} className="text-sky-700 hover:underline dark:text-sky-400">
              {t('在知识库中打开 ↗')}
            </button>
            <button onClick={() => void openShare(s.id)} className="text-sky-700 hover:underline dark:text-sky-400">
              {t('分享… ↗')}
            </button>
            <EditableTitle title={s.title} label={t('修改标题')} onSave={(title) => call('knowledge.renameSource', { sourceId: s.id, title })} />
          </div>
          <Conversation source={s} />
          <button onClick={onToggle} className="mt-2 flex w-full items-center justify-center gap-1 rounded-md py-1 text-xs text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-900">
            <svg viewBox="0 0 16 16" aria-hidden="true" className="h-3.5 w-3.5">
              <path d="M3.5 10 8 5.5 12.5 10" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            {t('收起')}
          </button>
        </div>
      ) : null}
    </li>
  );
}

function Conversation({ source }: { source: SourceRecord }) {
  const units = useLiveQuery(() => repo.getUnits(source.id), [source.id, source.version]);
  const path = useLiveQuery(() => repo.getCurrentPath(source.id), [source.id, source.version]);
  const siblings = useMemo(() => {
    const m = new Map<string | null, QAUnit[]>();
    for (const u of units ?? []) m.set(u.parent_unit_id, [...(m.get(u.parent_unit_id) ?? []), u]);
    return m;
  }, [units]);
  if (source.source_type === 'web_clip') return <WebClips source={source} units={units} />;
  if (!path) return null;
  const times = chatTimes(path.filter((u) => u.deleted_at === null));
  const replaced = units?.filter((u) => u.platform_status === 'replaced').length ?? 0;
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-zinc-500">
        <span>
          {t`${path.filter((u) => u.deleted_at === null && u.role === 'user').length} 问`}
          {units && branchPoints(units) ? t` · 有 ${branchPoints(units)} 处分支` : ''}
        </span>
        {replaced ? <span>{t`· 本地留存 ${replaced} 条平台已替换的旧版本`}</span> : null}
        <a className="ml-auto underline hover:text-zinc-900 dark:hover:text-zinc-100" href={source.source_url} target="_blank" rel="noreferrer">
          {t('打开原对话')}
        </a>
      </div>
      <ol className="space-y-2">
        {path.filter((u) => u.deleted_at === null).map((u) => {
          const sib = (siblings.get(u.parent_unit_id) ?? []).filter((x) => x.role === u.role && x.deleted_at === null);
          return (
            <li
              key={u.id}
              className={`rounded-lg border px-3 py-2 ${u.role === 'user' ? 'border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900' : 'border-zinc-200 dark:border-zinc-800'}`}
            >
              <div className="mb-1 flex items-center gap-2 text-[11px] text-zinc-500">
                <span className="font-medium">{u.role === 'user' ? t('提问') : t('回答') + (u.model_name ? ` · ${u.model_name}` : '')}</span>
                {times.has(u.id) ? <span className="text-zinc-400">{times.get(u.id)}</span> : null}
                {sib.length > 1 ? <span className="rounded bg-zinc-200 px-1 dark:bg-zinc-800">{t`分支 ${sib.indexOf(u) + 1}/${sib.length}`}</span> : null}
                {u.content_format !== 'markdown' ? <span className="rounded bg-amber-100 px-1 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">{t('含 ChatGPT 组件')}</span> : null}
              </div>
              <div className="whitespace-pre-wrap break-words">{u.content_md}</div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** 网页摘录：没有问答树，按保存时间列出全部摘录 */
function WebClips({ source, units }: { source: SourceRecord; units?: QAUnit[] }) {
  if (!units) return null;
  const clips = units.filter((u) => u.deleted_at === null).sort((a, b) => a.created_at - b.created_at);
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-zinc-500">
        <span>{t`共 ${clips.length} 段摘录`}</span>
        <a className="ml-auto underline hover:text-zinc-900 dark:hover:text-zinc-100" href={source.source_url} target="_blank" rel="noreferrer">
          {t('打开原网页')}
        </a>
      </div>
      <ol className="space-y-2">
        {clips.map((u) => (
          <li key={u.id} className="rounded-lg border border-zinc-200 px-3 py-2 dark:border-zinc-800">
            <div className="mb-1 flex items-center gap-2 text-[11px] text-zinc-500">
              <span className="font-medium">{t('摘录')}{u.author ? ` · ${u.author}` : ''}</span>
              <span className="ml-auto">{new Date(u.created_at).toLocaleString()}</span>
            </div>
            <div className="whitespace-pre-wrap break-words">{u.content_md}</div>
          </li>
        ))}
      </ol>
    </div>
  );
}

function LogPanel() {
  const logs = useLiveQuery(() => repo.recentLogs(20), []);
  const settings = useCaptureSettings();
  return (
    <div className="border-t border-zinc-200 px-3 py-2 text-xs dark:border-zinc-800">
      {logs?.length ? (
        <details>
          <summary className="cursor-pointer text-zinc-500">{t('采集日志（')}{logs.filter((l) => l.level === 'error').length} {t('条错误）')}</summary>
          <ul className="mt-1 space-y-1">
            {logs.map((l) => (
              <li key={l.id} className={l.level === 'error' ? 'text-red-600 dark:text-red-400' : l.level === 'warn' ? 'text-amber-600 dark:text-amber-400' : 'text-zinc-600 dark:text-zinc-400'}>
                <span className="text-zinc-400">{new Date(l.at).toLocaleTimeString()} </span>
                {PLATFORM_LABEL[l.platform]}：{tx(l.message)}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <details className="mt-1" open={settings.simulateApiFailure}>
        <summary className="cursor-pointer text-zinc-500">{t('开发者选项')}</summary>
        <div className="mt-1 flex items-center justify-between gap-2">
          <span className="text-zinc-600 dark:text-zinc-400">{t('模拟接口故障（测试页面兜底与健康告警）')}</span>
          <Switch label="" checked={settings.simulateApiFailure} disabled={!settings.loaded} onChange={(on) => void setSimulateApiFailure(on)} />
        </div>
        <label className="mt-1.5 block">
          <span className="text-zinc-600 dark:text-zinc-400">{t('分享服务器地址')}</span>
          <input
            key={settings.shareServer}
            defaultValue={settings.shareServer}
            onBlur={(e) => void setShareServer(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            className="mt-0.5 w-full rounded border border-zinc-200 bg-white px-2 py-0.5 font-mono dark:border-zinc-800 dark:bg-zinc-900"
          />
        </label>
      </details>
    </div>
  );
}

function Switch({ label, checked, disabled, onChange, title }: { label: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void; title?: string }) {
  return (
    <label className={`flex shrink-0 items-center gap-1.5 text-xs ${disabled ? 'opacity-50' : 'cursor-pointer'}`} title={title}>
      <span className="text-zinc-600 dark:text-zinc-400">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative h-4 w-7 rounded-full transition-colors ${checked ? 'bg-emerald-600 dark:bg-emerald-500' : 'bg-zinc-300 dark:bg-zinc-700'}`}
      >
        <span className={`absolute top-0.5 left-0.5 h-3 w-3 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-3' : ''}`} />
      </button>
    </label>
  );
}

const IMPORT_BATCH = 50;

/** 导入平台官方导出包（ChatGPT / Claude 的 ZIP 或 conversations.json），补全安装插件之前的历史 */
function ImportBar() {
  const input = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<{ busy: boolean; text: string; error?: boolean }>({ busy: false, text: '' });

  async function onFile(file: File) {
    setState({ busy: true, text: t`正在解析 ${file.name}…` });
    try {
      // 让“正在解析”先渲染出来，再执行同步解析
      await new Promise((r) => setTimeout(r, 50));
      const { platform, conversations, warnings } = parseExportFile(new Uint8Array(await file.arrayBuffer()));
      const total = { conversations: 0, excluded: 0, inserted: 0, updated: 0, unchanged: 0 };
      for (let i = 0; i < conversations.length; i += IMPORT_BATCH) {
        setState({ busy: true, text: t`正在导入 ${PLATFORM_LABEL[platform]} 对话 ${Math.min(i + IMPORT_BATCH, conversations.length)} / ${conversations.length}…` });
        const r = await call('import.batch', { conversations: conversations.slice(i, i + IMPORT_BATCH) });
        for (const k of Object.keys(total) as Array<keyof typeof total>) total[k] += r[k];
      }
      const warnCount = Object.values(warnings).reduce((a, b) => a + b, 0);
      const text =
        t`导入完成：${total.conversations} 个对话，新增 ${total.inserted} 条、更新 ${total.updated} 条、已存在 ${total.unchanged} 条` +
        (total.excluded ? t`；跳过 ${total.excluded} 个设为不采集或网站在黑名单中的对话` : '') +
        (warnCount ? t`；解析告警 ${warnCount} 条` : '');
      setState({ busy: false, text });
      void call('capture.log', { at: Date.now(), platform, level: 'info', message: t`导入 ${file.name}：${text}` });
    } catch (e) {
      setState({ busy: false, text: t`导入失败：${e instanceof Error ? e.message : String(e)}`, error: true });
    }
  }

  return (
    <div className="border-t border-zinc-200 px-3 py-2 text-xs dark:border-zinc-800">
      <input
        ref={input}
        type="file"
        accept=".zip,.json,application/zip,application/json"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void onFile(f);
        }}
      />
      <button
        disabled={state.busy}
        onClick={() => input.current?.click()}
        className="flex items-center gap-1.5 text-zinc-600 hover:text-zinc-900 disabled:opacity-50 dark:text-zinc-400 dark:hover:text-zinc-100"
        title={t('ChatGPT：设置 → 数据管理 → 导出数据；收到邮件后下载 ZIP')}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true" className="h-3.5 w-3.5">
          <path d="M8 2.5v7.5M4.75 6.75 8 10l3.25-3.25M3 12.5h10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        {t('导入官方导出包（ChatGPT / Claude）')}
      </button>
      {state.text ? <p className={`mt-1 ${state.error ? 'text-red-600 dark:text-red-400' : 'text-zinc-500'}`}>{state.text}</p> : null}
    </div>
  );
}

/** 网站黑名单：查看、添加、移除 */
function BlocklistPanel({ domains, currentSite }: { domains: string[]; currentSite: string | null }) {
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  async function add() {
    const d = await setDomainBlocked(input, true);
    if (!d) return setError(t('请输入有效的域名或网址，例如 bank.com'));
    setInput('');
    setError('');
  }
  return (
    <details className="border-t border-zinc-200 px-3 py-2 text-xs dark:border-zinc-800">
      <summary className="cursor-pointer text-zinc-600 dark:text-zinc-400">{t`网站黑名单（${domains.length}）`}</summary>
      <p className="mt-1 text-zinc-500">{t('黑名单中的网站（含子域名）不采集、不保存，扩展也不会读取其页面；已保存的内容保留。')}</p>
      {currentSite ? (
        <button
          onClick={() => void setDomainBlocked(currentSite, true)}
          className="mt-1.5 w-full rounded border border-dashed border-zinc-300 px-2 py-1 text-left text-zinc-700 hover:border-zinc-400 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
          title={t`把 ${currentSite} 及其子域名加入黑名单`}
        >
          {t('＋ 加入当前网站：')}<span className="font-medium">{currentSite}</span>
        </button>
      ) : null}
      <form
        className="mt-1.5 flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={t('或手动输入域名 / 网址，如 bank.com')}
          className="min-w-0 flex-1 rounded border border-zinc-200 bg-white px-2 py-0.5 outline-none focus:border-zinc-400 dark:border-zinc-800 dark:bg-zinc-900"
        />
        <button type="submit" className="rounded bg-zinc-900 px-2 py-0.5 text-white dark:bg-zinc-100 dark:text-zinc-900">
          {t('添加')}
        </button>
      </form>
      {error ? <p className="mt-1 text-red-600 dark:text-red-400">{error}</p> : null}
      {domains.length ? (
        <ul className="mt-1.5 space-y-0.5">
          {domains.map((d) => (
            <li key={d} className="flex items-center gap-2">
              <span className="flex-1 truncate text-zinc-700 dark:text-zinc-300">{d}</span>
              <button onClick={() => void setDomainBlocked(d, false)} className="text-zinc-500 hover:text-red-600 dark:hover:text-red-400">
                {t('移除')}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </details>
  );
}
