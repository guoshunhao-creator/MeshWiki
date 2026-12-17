import { useEffect, useState, type FormEvent } from 'react';
import { t, tx } from './i18n';
import { LangToggle } from './Lang';
import { appearanceFrom, isLang, langStore, themeStore, type SharePageData, type ShareSnapshot } from '@meshwiki/schema';
import { ProductBrand, ShareView } from '@meshwiki/ui';
import { useShareActions } from './Actions';

type Unavailable = 'revoked' | 'expired' | 'missing';
type State =
  | { kind: 'ready'; id: string; url: string; snapshot: ShareSnapshot; password?: string }
  | { kind: 'locked'; id: string; url: string }
  | { kind: 'gone'; status: Unavailable };

const GONE_TEXT: Record<Unavailable, () => string> = {
  revoked: () => t('分享者已撤销此分享。'),
  expired: () => t('此分享已过期。'),
  missing: () => t('分享不存在，请检查链接是否完整。'),
};

function toState(d: SharePageData): State {
  if (d.status === 'app') return { kind: 'gone', status: 'missing' };
  if (d.status === 'active') return { kind: 'ready', id: d.id, url: d.url, snapshot: d.snapshot };
  if (d.status === 'locked') return { kind: 'locked', id: d.id, url: d.url };
  return { kind: 'gone', status: d.status };
}

/** 每个浏览器会话只计一次浏览 */
function recordView(id: string) {
  const key = `mw-viewed-${id}`;
  try {
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, '1');
  } catch {
    /* 隐私模式等情况下照常计数 */
  }
  void fetch(`/v1/shares/${id}/view`, { method: 'POST' }).catch(() => {});
}

/**
 * 分享页顶部的账号入口：访客无需登录即可浏览；想加入团队、跨设备保存时可登录 / 注册，完成后回到本页。
 */
function AccountBar() {
  const [me, setMe] = useState<{ display_name: string; email: string } | null | undefined>(undefined);
  useEffect(() => {
    fetch('/v1/me', { credentials: 'same-origin' })
      .then(async (r) => {
        const a = r.ok ? ((await r.json()) as { account: { display_name: string; email: string; ui_lang?: string | null; ui_theme?: string | null; ui_mode?: string | null } }).account : null;
        if (a && isLang(a.ui_lang)) langStore.set(a.ui_lang);
        if (a) themeStore.set(appearanceFrom(a));
        setMe(a);
      })
      .catch(() => setMe(null));
  }, []);
  const next = encodeURIComponent(location.pathname + location.search);
  return (
    <div className="mw-topbar flex items-center gap-3 px-4 py-2 text-xs">
      <ProductBrand current="wiki" homeHref="/app" other={{ href: '/chat' }} compact />
      <span className="ml-auto" />
      <LangToggle signedIn={!!me} />
      {me === undefined ? null : me ? (
        <>
          <span className="flex items-center gap-1.5 text-zinc-600 dark:text-zinc-400">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-500" />
            {me.display_name || me.email}
          </span>
          <a href="/app" className="text-sky-700 hover:underline dark:text-sky-400">
            {t('我的工作区')}
          </a>
        </>
      ) : (
        <>
          <span className="hidden text-zinc-400 sm:inline">{t('正在以访客身份浏览')}</span>
          <a href={`/app?next=${next}`} className="rounded-md border border-zinc-300 px-2.5 py-0.5 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900">
            {t('登录 / 注册')}
          </a>
        </>
      )}
    </div>
  );
}

export function SharePage({ initial }: { initial: SharePageData }) {
  const [state, setState] = useState<State>(() => toState(initial));

  useEffect(() => {
    if (state.kind === 'ready') {
      document.title = `${state.snapshot.title} · MeshWiki`;
      recordView(state.id);
    } else if (state.kind === 'locked') document.title = t('需要访问密码 · MeshWiki');
    else document.title = t('分享不可用 · MeshWiki');
  }, [state]);

  return (
    <>
      <AccountBar />
      {state.kind === 'gone' ? (
        <Message title={t('分享不可用')} text={GONE_TEXT[state.status]()} />
      ) : state.kind === 'locked' ? (
        <PasswordForm id={state.id} url={state.url} onOpen={setState} />
      ) : (
        <Ready key={state.id} id={state.id} url={state.url} snapshot={state.snapshot} password={state.password} />
      )}
    </>
  );
}

function Ready(p: { id: string; url: string; snapshot: ShareSnapshot; password?: string }) {
  const { actions, note } = useShareActions(p);
  return <ShareView snapshot={p.snapshot} actions={actions} actionsNote={note} footer={<Footer id={p.id} />} />;
}

function Footer({ id }: { id: string }) {
  return (
    <div className="space-y-1">
      <div>{t('内容由分享者从 AI 对话中选取，仅代表分享者观点。')}</div>
      <div>
        {t('由')} <span className="font-medium text-zinc-700 dark:text-zinc-300">MeshWiki</span> {t('整理 ·')}{' '}
        <a href={`/install?ref=${encodeURIComponent(id)}`} className="underline hover:text-zinc-800 dark:hover:text-zinc-200">
          {t('你也可以这样保存和分享 AI 对话')}
        </a>
      </div>
    </div>
  );
}

function PasswordForm({ id, url, onOpen }: { id: string; url: string; onOpen: (s: State) => void }) {
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!pw || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/v1/shares/${id}`, { headers: { 'x-mw-password': pw } });
      const body = (await r.json().catch(() => ({}))) as { snapshot?: ShareSnapshot; error?: string; status?: Unavailable };
      if (r.ok && body.snapshot) onOpen({ kind: 'ready', id, url, snapshot: body.snapshot, password: pw });
      else if (r.status === 410 || r.status === 404) onOpen({ kind: 'gone', status: body.status ?? 'missing' });
      else setError(body.error ? tx(body.error) : t`打开失败（${r.status}）`);
    } catch {
      setError(t('网络错误，请稍后重试'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-sm px-5 py-24">
      <h1 className="text-xl font-semibold">{t('需要访问密码')}</h1>
      <p className="mt-2 text-sm text-zinc-500">{t('分享者为这条分享设置了密码，请向分享者索取。')}</p>
      <form onSubmit={(e) => void submit(e)} className="mt-6 flex gap-2">
        <input
          type="password"
          autoFocus
          value={pw}
          onChange={(e) => setPw(e.target.value)}
          placeholder={t('访问密码')}
          className="min-w-0 flex-1 rounded-md border border-zinc-300 bg-transparent px-3 py-1.5 outline-none focus:border-sky-500 dark:border-zinc-700"
        />
        <button disabled={!pw || busy} className="rounded-md bg-sky-600 px-4 py-1.5 text-white hover:bg-sky-700 disabled:opacity-50">
          {busy ? t('打开中…') : t('打开')}
        </button>
      </form>
      {error ? <p className="mt-3 text-sm text-red-600">{error}</p> : null}
    </main>
  );
}

function Message({ title, text }: { title: string; text: string }) {
  return (
    <main className="mx-auto max-w-xl px-5 py-24">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="mt-2 text-zinc-500">{text}</p>
      <p className="mt-8 text-sm text-zinc-400">{t('MeshWiki · 把日常 AI 问答整理成个人百科')}</p>
    </main>
  );
}
