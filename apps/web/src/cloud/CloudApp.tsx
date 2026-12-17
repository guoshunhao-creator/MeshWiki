import { useCallback, useEffect, useRef, useState } from 'react';
import { t, tx } from '../i18n';
import type { ShareSnapshot } from '@meshwiki/schema';
import { followUpPrompt, snapshotToMarkdown } from '@meshwiki/share';
import { CopyButton, EditableTitle, FollowUpMenu, PdfButton, PlatformBadge, ProductBrand, ProductMark, ShareView, snapshotDoc, useToast } from '@meshwiki/ui';
import { api, ApiError, ROLE_NAME, type Me, type Role } from './api';
import { Login } from './Login';
import { PlanBadge } from './Plans';
import { AvatarMenu } from './Account';
import { AccountModal, type AccountTab } from './AccountCenter';
import { LangToggle } from '../Lang';
import { appearanceFrom, isLang, langStore, themeStore } from '@meshwiki/schema';
import type { PlanInfo } from '@meshwiki/schema';

/**
 * 云端网页（M6）：登录后查看自己所在的团队工作区、共享到其中的内容、成员与邀请，以及“我的分享”。
 * 路由（hash）：#/w/<工作区>、#/w/<工作区>/c/<内容>、#/w/<工作区>/members、#/shares
 */
type Route = { page: 'home' } | { page: 'ws'; ws: string } | { page: 'members'; ws: string } | { page: 'item'; ws: string; id: string } | { page: 'shares' };

function readRoute(): Route {
  const h = location.hash;
  let m = /^#\/w\/([^/]+)\/c\/([^/]+)/.exec(h);
  if (m) return { page: 'item', ws: m[1]!, id: m[2]! };
  m = /^#\/w\/([^/]+)\/members/.exec(h);
  if (m) return { page: 'members', ws: m[1]! };
  m = /^#\/w\/([^/]+)/.exec(h);
  if (m) return { page: 'ws', ws: m[1]! };
  if (h.startsWith('#/shares')) return { page: 'shares' };
  return { page: 'home' };
}

/** 账号相关的地址（#/account、#/operat、#/models、#/plan、#/beans）以弹窗显示，背后保留原来的页面 */
function accountTabOf(h: string): AccountTab | null {
  const m = /^#\/(account|operat|models|plan|beans)/.exec(h);
  return m ? (m[1] as AccountTab) : null;
}

export function useMe() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const reload = useCallback(async () => {
    try {
      const m = await api<Me>('GET', '/v1/me');
      // 账号里保存了界面语言：采用（换设备登录后保持一致）
      if (isLang(m.account.ui_lang)) langStore.set(m.account.ui_lang);
      // 页面风格与明暗同理
      themeStore.set(appearanceFrom(m.account));
      setMe(m);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setMe(null);
      else throw e;
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { me, reload };
}

export function CloudApp() {
  const { me, reload } = useMe();
  const [route, setRoute] = useState<Route>(() => (accountTabOf(location.hash) ? { page: 'home' } : readRoute()));
  const [tab, setTab] = useState<AccountTab | null>(() => accountTabOf(location.hash));
  // 打开账号弹窗前所在的页面：关闭弹窗时回到这里
  const mainHash = useRef(accountTabOf(location.hash) ? '#/' : location.hash || '#/');
  useEffect(() => {
    const on = () => {
      // 管理后台是独立页面
      if (location.hash.startsWith('#/admin')) return location.replace('/admin');
      const k = accountTabOf(location.hash);
      setTab(k);
      if (!k) {
        mainHash.current = location.hash || '#/';
        setRoute(readRoute());
      }
    };
    on();
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  useEffect(() => {
    document.title = 'MeshWiki';
  }, []);
  // 管理员在这里登录后直接进入管理后台（仅限刚登录、且打开的是首页；已登录时打开 MeshWiki 不跳转，管理后台能切回来）
  const justLoggedIn = useRef(false);
  const isAdmin = !!me?.account.is_admin;
  useEffect(() => {
    if (!isAdmin || !justLoggedIn.current) return;
    justLoggedIn.current = false;
    if (location.hash === '' || location.hash === '#/' || location.hash === '#') location.href = '/admin';
  }, [isAdmin]);
  if (me === undefined) return <p className="p-8 text-sm text-zinc-500">{t('加载中…')}</p>;
  if (me === null)
    return (
      <Login
        onDone={() => {
          justLoggedIn.current = true;
          void reload();
        }}
      />
    );
  const go = (hash: string) => (location.hash = hash);
  const logout = async () => {
    await api('POST', '/v1/auth/logout').catch(() => {});
    location.hash = '#/';
    await reload();
  };
  const nav = (active: boolean) =>
    `flex w-full items-center gap-2 truncate rounded-lg px-2.5 py-1.5 text-left text-sm ${active ? 'bg-white font-medium text-sky-700 shadow-sm ring-1 ring-zinc-200 dark:bg-zinc-900 dark:text-sky-300 dark:ring-zinc-800' : 'text-zinc-700 hover:bg-zinc-200/60 dark:text-zinc-300 dark:hover:bg-zinc-900'}`;
  const section = 'px-2.5 pt-4 pb-1 text-[11px] font-medium tracking-wider text-zinc-400 uppercase dark:text-zinc-500';
  const wsId = 'ws' in route ? route.ws : null;
  return (
    <div className="flex min-h-screen flex-col">
      <header className="mw-topbar sticky top-0 z-30 flex h-14 items-center gap-3 px-4">
        <ProductBrand current="wiki" homeHref="#/" other={{ href: '/chat' }} />
        <span className="ml-auto" />
        <LangToggle signedIn />
        <AvatarMenu me={me} onLogout={logout} onChanged={() => void reload()} />
      </header>
      <div className="flex flex-1 flex-col md:flex-row">
        <nav className="mw-canvas shrink-0 border-b border-zinc-200 px-3 pb-4 md:w-64 md:border-r md:border-b-0 dark:border-zinc-800">
          {me.account.is_admin ? (
            <>
              <div className={section}>{t('管理')}</div>
              <a className={nav(false)} href="/admin">
                {t('管理后台 ↗')}
              </a>
            </>
          ) : null}
          <div className={section}>{t('团队工作区')}</div>
          <div className="space-y-0.5">
            {me.workspaces.map((w) => (
              <button key={w.id} className={nav(wsId === w.id)} onClick={() => go(`#/w/${w.id}`)} title={w.org_name ? t`组织：${w.org_name}` : t('个人工作区')}>
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-sky-100 text-xs font-semibold text-sky-700 dark:bg-sky-950 dark:text-sky-300">{Array.from(w.name)[0]?.toUpperCase()}</span>
                <span className="min-w-0 flex-1 truncate">
                  {w.name}
                  <span className="ml-1 text-xs font-normal text-zinc-400">
                    {ROLE_NAME[w.role]}
                    {w.org_name ? ` · ${w.org_name}` : ''}
                  </span>
                </span>
              </button>
            ))}
          </div>
          {!me.workspaces.length ? <p className="px-2.5 text-xs text-zinc-400">{t('还没有加入工作区')}</p> : null}
          <div className="mt-1 px-1">
            <NewWorkspace me={me} onCreated={(id) => void reload().then(() => go(`#/w/${id}`))} />
          </div>
          <div className={section}>{t('分享')}</div>
          <button className={nav(route.page === 'shares')} onClick={() => go('#/shares')}>
            {t('我的分享')}
          </button>
          <div className={section}>{t('账号')}</div>
          <div className="space-y-0.5">
            <button className={nav(tab === 'account')} onClick={() => go('#/account')}>
              {t('账号管理')}
            </button>
            <button className={nav(tab === 'plan')} onClick={() => go('#/plan')}>
              {t('套餐与用量')} <PlanBadge plan={me.plan} className="ml-1" />
            </button>
            <button className={nav(tab === 'beans')} onClick={() => go('#/beans')}>
              {t('MESH豆与邀请')}
            </button>
          </div>
          <a href="/chat" className="mw-card mt-5 flex items-center gap-2.5 px-3 py-2.5 hover:border-sky-300 dark:hover:border-sky-800">
            <ProductMark product="chat" size={28} />
            <span className="min-w-0">
              <span className="block text-sm font-medium">MeshChat ↗</span>
              <span className="block truncate text-xs text-zinc-500">{t('多人群聊，@AI 参与讨论')}</span>
            </span>
          </a>
          <a href="/install" className="mw-card mt-2 flex items-center gap-2.5 px-3 py-2.5 hover:border-sky-300 dark:hover:border-sky-800">
            <ProductMark product="wiki" size={28} />
            <span className="min-w-0">
              <span className="block text-sm font-medium">{t('安装浏览器扩展')}</span>
              <span className="block truncate text-xs text-zinc-500">{t('自动保存 AI 对话到知识库')}</span>
            </span>
          </a>
        </nav>
        <main className="min-w-0 flex-1">
          {route.page === 'home' ? (
            <Home me={me} />
          ) : route.page === 'ws' ? (
            <WorkspaceItems key={route.ws} ws={route.ws} me={me} />
          ) : route.page === 'members' ? (
            <Members key={route.ws} ws={route.ws} me={me} onChanged={() => void reload()} />
          ) : route.page === 'item' ? (
            <Contribution key={route.id} ws={route.ws} id={route.id} />
          ) : (
            <MyShares />
          )}
        </main>
      </div>
      {tab ? (
        <AccountModal
          me={me}
          tab={tab}
          onTab={(k) => location.replace(`#/${k}`)}
          onClose={() => (location.hash = mainHash.current)}
          onChanged={() => void reload()}
          onLogout={() => void logout()}
        />
      ) : null}
    </div>
  );
}

/** 首页：问候 + 常用入口 */
function Home({ me }: { me: Me }) {
  const card = 'mw-card block p-4 hover:border-sky-300 dark:hover:border-sky-800';
  return (
    <div className="mx-auto max-w-3xl px-6 py-10">
      <h1 className="text-2xl font-semibold tracking-tight">
        {t('你好，')}
        {me.account.display_name}
      </h1>
      <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">{t('在浏览器扩展中把主题或会话“共享到工作区”，团队成员就能在这里看到。左侧选择一个工作区开始浏览。')}</p>
      <div className="mt-8 grid gap-3 sm:grid-cols-2">
        {me.workspaces.slice(0, 4).map((w) => (
          <a key={w.id} href={`#/w/${w.id}`} className={card}>
            <div className="text-sm font-medium">{w.name}</div>
            <div className="mt-1 text-xs text-zinc-500">
              {ROLE_NAME[w.role]} {t`· ${w.member_count} 人 · ${w.contribution_count} 条`}
            </div>
          </a>
        ))}
        <a href="/chat" className={card}>
          <div className="flex items-center gap-2 text-sm font-medium">
            <ProductMark product="chat" size={20} /> MeshChat ↗
          </div>
          <div className="mt-1 text-xs text-zinc-500">{t('多人群聊，@AI 参与讨论')}</div>
        </a>
        <a href="#/shares" className={card}>
          <div className="text-sm font-medium">{t('我的分享')}</div>
          <div className="mt-1 text-xs text-zinc-500">{t('公开链接与浏览次数')}</div>
        </a>
        <a href="/install" className={card}>
          <div className="flex items-center gap-2 text-sm font-medium">
            <ProductMark product="wiki" size={20} /> {t('安装浏览器扩展')}
          </div>
          <div className="mt-1 text-xs text-zinc-500">{t('自动保存 ChatGPT、Gemini、Claude 中的问答，整理成个人知识库')}</div>
        </a>
      </div>
    </div>
  );
}

function NewWorkspace({ me, onCreated }: { me: Me; onCreated: (id: string) => void }) {
  const [name, setName] = useState('');
  const [org, setOrg] = useState('');
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!open)
    return (
      <button className="px-2 text-xs text-sky-700 hover:underline dark:text-sky-400" onClick={() => setOpen(true)}>
        {t('＋ 新建工作区')}
      </button>
    );
  return (
    <form
      className="space-y-1 px-1"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!name.trim()) return;
        setError(null);
        try {
          const r = await api<{ id: string }>('POST', '/v1/workspaces', { name: name.trim(), ...(org ? { org_id: org } : {}) });
          setName('');
          setOpen(false);
          onCreated(r.id);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }}
    >
      <div className="flex gap-1">
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={t('名称')} className="min-w-0 flex-1 rounded border border-zinc-300 bg-transparent px-2 py-0.5 text-xs dark:border-zinc-700" />
        <button className="rounded border border-zinc-300 px-2 text-xs dark:border-zinc-700">{t('建')}</button>
      </div>
      {me.orgs.length ? (
        <select value={org} onChange={(e) => setOrg(e.target.value)} className="w-full rounded border border-zinc-300 bg-transparent px-1 py-0.5 text-xs dark:border-zinc-700">
          <option value="">{t`个人工作区（${tx(me.plan.label)}）`}</option>
          {me.orgs.map((o) => (
            <option key={o.id} value={o.id}>
              {t`组织：${o.name}（${tx(o.plan.label)}）`}
            </option>
          ))}
        </select>
      ) : null}
      {error ? (
        <p className="text-xs text-red-600">
          {error}{' '}
          <a href="#/plan" className="underline">
            {t('查看套餐')}
          </a>
        </p>
      ) : null}
    </form>
  );
}

interface Item {
  id: string;
  title: string;
  author: string;
  mine: boolean;
  item_count: number;
  source_count: number;
  updated_at: number;
  version: number;
}

function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(() => {
    load().then(setData, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(run, [run]);
  return { data, error, reload: run };
}

function WorkspaceItems({ ws, me }: { ws: string; me: Me }) {
  const w = me.workspaces.find((x) => x.id === ws);
  const { data, error } = useLoad(() => api<{ contributions: Item[] }>('GET', `/v1/w/${ws}/contributions`), [ws]);
  if (!w) return <p className="p-8 text-sm text-zinc-500">{t('工作区不存在或你不是成员。')}</p>;
  return (
    <div className="mx-auto max-w-3xl px-6 py-6">
      <div className="flex items-center gap-3">
        <h1 className="text-xl font-semibold">{w.name}</h1>
        <a href={`#/w/${ws}/members`} className="text-sm text-sky-700 hover:underline dark:text-sky-400">
          {t`成员（${w.member_count}）`}
        </a>
      </div>
      {error ? <p className="mt-4 text-sm text-red-600">{error}</p> : !data ? <p className="mt-4 text-sm text-zinc-500">{t('加载中…')}</p> : null}
      {data && !data.contributions.length ? <p className="mt-6 text-sm text-zinc-500">{t('还没有共享内容。在浏览器扩展的分享编辑器中选择“共享到工作区”。')}</p> : null}
      <ul className="mt-4 space-y-2">
        {data?.contributions.map((c) => (
          <li key={c.id}>
            <a href={`#/w/${ws}/c/${c.id}`} className="mw-card block px-4 py-3 hover:border-sky-300 dark:hover:border-sky-800">
              <div className="font-medium">{c.title}</div>
              <div className="mt-0.5 text-xs text-zinc-500">
                {c.mine ? t('我') : c.author} · {new Date(c.updated_at).toLocaleString()} · {c.source_count > 1 ? t`${c.source_count} 段对话 · ` : ''}
                {t`${c.item_count} 条内容`}
                {c.version > 1 ? t` · 第 ${c.version} 版` : ''}
              </div>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Contribution({ ws, id }: { ws: string; id: string }) {
  const { data, error, reload } = useLoad(() => api<{ title: string; snapshot: ShareSnapshot; author: string; mine: boolean; updated_at: number }>('GET', `/v1/w/${ws}/contributions/${id}`), [ws, id]);
  const { say, node } = useToast();
  if (error) return <p className="p-8 text-sm text-red-600">{error}</p>;
  if (!data) return <p className="p-8 text-sm text-zinc-500">{t('加载中…')}</p>;
  return (
    <div>
      <div className="px-6 pt-4 text-xs text-zinc-500">
        <a href={`#/w/${ws}`} className="text-sky-700 hover:underline dark:text-sky-400">
          {t('← 返回工作区')}
        </a>
        <span className="ml-3">
          {data.mine ? t('我') : data.author} {t('共享于')} {new Date(data.updated_at).toLocaleString()}
        </span>
        {data.mine ? (
          <span className="ml-3">
            <EditableTitle title={data.title} label={t('修改标题')} onSave={(title) => api('PUT', `/v1/w/${ws}/contributions/${id}/title`, { title }).then(reload)} className="max-w-xl text-sm" />
          </span>
        ) : null}
      </div>
      <ShareView
        snapshot={data.snapshot}
        actions={
          <>
            <FollowUpMenu getPrompt={() => followUpPrompt(data.snapshot)} say={say} />
            <CopyButton label={t('复制为 Markdown')} okText={t('已复制为 Markdown')} say={say} getText={() => snapshotToMarkdown(data.snapshot)} />
            <PdfButton getDoc={() => snapshotDoc(data.snapshot)} />
          </>
        }
        actionsNote={node}
      />
    </div>
  );
}

interface Member {
  id: string;
  display_name: string;
  role: Role;
  joined_at: number;
}

function Members({ ws, me, onChanged }: { ws: string; me: Me; onChanged: () => void }) {
  const { data, error, reload } = useLoad(
    () => api<{ workspace: { name: string; org_name: string | null }; role: Role; members: Member[]; me: string; plan: PlanInfo }>('GET', `/v1/workspaces/${ws}`),
    [ws],
  );
  const [invite, setInvite] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  if (error) return <p className="p-8 text-sm text-red-600">{error}</p>;
  if (!data) return <p className="p-8 text-sm text-zinc-500">{t('加载中…')}</p>;
  const owner = data.role === 'owner';
  const act = async (fn: () => Promise<unknown>) => {
    setMsg(null);
    try {
      await fn();
      reload();
      onChanged();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <div className="mx-auto max-w-2xl px-6 py-6">
      <a href={`#/w/${ws}`} className="text-xs text-sky-700 hover:underline dark:text-sky-400">
        ← {data.workspace.name}
      </a>
      <h1 className="mt-1 text-xl font-semibold">{t('成员')}</h1>
      <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-zinc-500">
        {data.workspace.org_name ? t`组织「${data.workspace.org_name}」的工作区` : t('个人工作区')} · {t('套餐')} <PlanBadge plan={data.plan} /> ·{' '}
        {t`成员 ${data.plan.usage.membersPerWorkspace ?? data.members.length} / ${data.plan.limits.membersPerWorkspace ?? t('不限')}`} ·{' '}
        {t`共享内容 ${data.plan.usage.contributionsPerWorkspace ?? 0} / ${data.plan.limits.contributionsPerWorkspace ?? t('不限')}`}
      </p>
      <ul className="mt-4 divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
        {data.members.map((m) => (
          <li key={m.id} className="flex items-center gap-3 px-4 py-2 text-sm">
            <span className="min-w-0 flex-1 truncate">
              {m.display_name}
              {m.id === data.me ? <span className="text-zinc-400">{t('（我）')}</span> : null}
            </span>
            {owner && m.id !== data.me ? (
              <select
                value={m.role}
                onChange={(e) => void act(() => api('PUT', `/v1/workspaces/${ws}/members/${m.id}`, { role: e.target.value }))}
                className="rounded border border-zinc-300 bg-transparent px-1 py-0.5 text-xs dark:border-zinc-700"
              >
                {(['owner', 'editor', 'viewer'] as const).map((r) => (
                  <option key={r} value={r}>
                    {ROLE_NAME[r]}
                  </option>
                ))}
              </select>
            ) : (
              <span className="text-xs text-zinc-500">{ROLE_NAME[m.role]}</span>
            )}
            {(owner && m.id !== data.me) || m.id === data.me ? (
              <button
                className="text-xs text-zinc-400 hover:text-red-600"
                onClick={() =>
                  void act(async () => {
                    await api('DELETE', `/v1/workspaces/${ws}/members/${m.id}`);
                    if (m.id === data.me) location.hash = '#/';
                  })
                }
              >
                {m.id === data.me ? t('退出工作区') : t('移除')}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {data.role !== 'viewer' ? (
        <div className="mt-6">
          <div className="text-sm font-medium">{t('邀请成员')}</div>
          <div className="mt-2 flex flex-wrap gap-2">
            {(owner ? (['editor', 'viewer'] as const) : (['viewer'] as const)).map((role) => (
              <button
                key={role}
                className="rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900"
                onClick={() =>
                  void act(async () => {
                    const r = await api<{ url: string }>('POST', `/v1/workspaces/${ws}/invites`, { role });
                    setInvite(r.url);
                    await navigator.clipboard.writeText(r.url).catch(() => {});
                  })
                }
              >
                {t`生成${ROLE_NAME[role]}邀请链接`}
              </button>
            ))}
          </div>
          {invite ? (
            <p className="mt-2 text-sm break-all text-emerald-700 dark:text-emerald-400">
              {t('已复制（7 天内有效，最多 10 人）：')}<span className="font-mono">{invite}</span>
            </p>
          ) : null}
        </div>
      ) : null}
      {msg ? <p className="mt-3 text-sm text-red-600">{msg}</p> : null}
      {me.workspaces.length ? null : null}
    </div>
  );
}

function MyShares() {
  const { data, error, reload } = useLoad(
    () => api<{ shares: Array<{ id: string; url: string; title: string; item_count: number; view_count: number; created_at: number; status: string; has_password: boolean }> }>('GET', '/v1/account/shares'),
    [],
  );
  if (error) return <p className="p-8 text-sm text-red-600">{error}</p>;
  if (!data) return <p className="p-8 text-sm text-zinc-500">{t('加载中…')}</p>;
  return (
    <div className="mx-auto max-w-3xl px-6 py-6">
      <h1 className="text-xl font-semibold">{t('我的分享')}</h1>
      <p className="mt-1 text-xs text-zinc-500">{t('登录扩展后发布的公开链接，以及登录时从设备迁入的分享。撤销请在扩展的“我的分享”中操作。')}</p>
      {!data.shares.length ? <p className="mt-6 text-sm text-zinc-500">{t('还没有分享。')}</p> : null}
      <ul className="mt-4 space-y-2">
        {data.shares.map((s) => (
          <li key={s.id} className="mw-card px-4 py-3">
            <div className="flex items-start gap-1.5">
              {s.status === 'revoked' ? (
                <span className="font-medium text-zinc-400 line-through">{s.title}</span>
              ) : (
                <EditableTitle title={s.title} onSave={(title) => api('PUT', `/v1/account/shares/${s.id}`, { title }).then(reload)} className="text-sm font-medium">
                  <a href={s.url} target="_blank" rel="noreferrer" className={`min-w-0 font-medium hover:underline ${s.status !== 'active' ? 'text-zinc-400 line-through' : ''}`}>
                    {s.title}
                  </a>
                </EditableTitle>
              )}
            </div>
            <div className="mt-0.5 text-xs text-zinc-500">
              {new Date(s.created_at).toLocaleString()} {t`· ${s.item_count} 条内容 · 浏览 ${s.view_count} 次`}
              {s.has_password ? t(' · 有密码') : ''}
              {s.status === 'revoked' ? t(' · 已撤销') : s.status === 'expired' ? t(' · 已过期') : ''}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 邀请加入页：/join/<邀请码> */
export function JoinPage({ code }: { code: string }) {
  const { me, reload } = useMe();
  const { data, error } = useLoad(() => api<{ workspace: string; inviter: string; role: Role; valid: boolean }>('GET', `/v1/invites/${code}`), [code]);
  const [msg, setMsg] = useState<string | null>(null);
  if (error) return <p className="mx-auto max-w-sm px-5 py-20 text-sm text-red-600">{error}</p>;
  if (!data || me === undefined) return <p className="p-8 text-sm text-zinc-500">{t('加载中…')}</p>;
  if (!data.valid) return <p className="mx-auto max-w-sm px-5 py-20 text-sm text-zinc-600">{t('这个邀请已失效，请向邀请人索取新的链接。')}</p>;
  if (me === null) return <Login onDone={() => void reload()} hint={t`${data.inviter} 邀请你以“${ROLE_NAME[data.role]}”身份加入「${data.workspace}」。登录或注册后即可加入。`} />;
  return (
    <main className="mx-auto max-w-sm px-5 py-20">
      <h1 className="text-xl font-semibold">{t`加入「${data.workspace}」`}</h1>
      <p className="mt-2 text-sm text-zinc-500">
        {data.inviter} {t`邀请你以“${ROLE_NAME[data.role]}”身份加入。当前登录：`}{me.account.email}
      </p>
      <button
        className="mt-6 w-full rounded-md bg-sky-600 py-1.5 font-medium text-white hover:bg-sky-700"
        onClick={async () => {
          try {
            const r = await api<{ workspace_id: string }>('POST', `/v1/invites/${code}/accept`);
            location.href = `/app#/w/${r.workspace_id}`;
          } catch (e) {
            setMsg(e instanceof Error ? e.message : String(e));
          }
        }}
      >
        {t('加入')}
      </button>
      {msg ? <p className="mt-3 text-sm text-red-600">{msg}</p> : null}
      <p className="mt-6 flex items-center gap-2 text-xs text-zinc-400">
        <PlatformBadge p="web" /> {t('加入后可在网页查看团队共享的内容')}
      </p>
    </main>
  );
}
