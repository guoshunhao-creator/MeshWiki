import { useEffect, useRef, useState } from 'react';
import { setExtLang, t, tx } from '../lib/i18n';
import { appearanceFrom, isLang, langStore, type Lang } from '@meshwiki/schema';
import type { PlanInfo, PlanTier } from '@meshwiki/schema';
import { AppearanceDialog, appearanceReopen, Avatar, ProductMark } from '@meshwiki/ui';
import { getMe, openCloud, saveAiLang, saveAppearanceToAccount, saveUiLang, signIn, signOut, useSession } from '../lib/account';
import { setExtAppearance } from '../lib/theme';
import { useLang } from '../lib/lang-ui';

const TIER_STYLE: Record<PlanTier, string> = {
  free: 'border-zinc-300 text-zinc-600 dark:border-zinc-700 dark:text-zinc-400',
  pro: 'border-violet-500 bg-violet-600 text-white',
  ultra: 'border-amber-500 bg-amber-500 text-white',
  max: 'border-amber-600 bg-gradient-to-r from-amber-500 to-rose-500 text-white',
};

/** 套餐徽标（与云端网页同样的配色） */
export function PlanBadge({ plan }: { plan: Pick<PlanInfo, 'tier' | 'label'> }) {
  return <span className={`inline-block rounded border px-1 text-[10px] leading-4 font-semibold tracking-wide whitespace-nowrap ${TIER_STYLE[plan.tier]}`}>{tx(plan.label)}</span>;
}

const INPUT = 'w-full rounded border border-zinc-300 bg-white px-2 py-1 dark:border-zinc-700 dark:bg-zinc-900';

/** 登录 / 注册表单 */
export function LoginForm({ onDone }: { onDone?: (msg: string) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit() {
    setBusy(true);
    setError('');
    try {
      const n = await signIn(mode, email.trim(), password, mode === 'register' ? name.trim() || undefined : undefined);
      setPassword('');
      onDone?.(n ? t`已登录，本设备此前发布的 ${n} 个分享已归入账号` : t('已登录'));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="space-y-1.5 text-xs"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p className="text-zinc-500">{t('登录后可把主题或会话共享到团队工作区，分享在多台设备间共用。不登录也能正常使用全部本地功能。')}</p>
      <input className={INPUT} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t('邮箱')} autoComplete="email" />
      <input
        className={INPUT}
        type="password"
        required
        minLength={8}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder={t('密码（至少 8 位）')}
        autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
      />
      {mode === 'register' ? <input className={INPUT} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('显示名称（工作区成员可见，可选）')} /> : null}
      <div className="flex items-center gap-2">
        <button disabled={busy} className="rounded bg-zinc-900 px-3 py-1 text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900">
          {busy ? t('请稍候…') : mode === 'login' ? t('登录') : t('注册并登录')}
        </button>
        <button type="button" className="text-sky-700 hover:underline dark:text-sky-400" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
          {mode === 'login' ? t('没有账号？注册') : t('已有账号？登录')}
        </button>
      </div>
      {error ? <p className="text-red-600">{error}</p> : null}
    </form>
  );
}

type MeInfo = Awaited<ReturnType<typeof getMe>>;

/** 登录后读取账号详情（套餐、工作区、组织）；失败时为 null */
function useMe(token: string | undefined): MeInfo | null {
  const [me, setMe] = useState<MeInfo | null>(null);
  useEffect(() => {
    setMe(null);
    if (token)
      void getMe().then((m) => {
        // 账号里保存了界面语言：采用（与云端网页、MeshChat 一致）
        if (isLang(m.account.ui_lang) && m.account.ui_lang !== langStore.get()) void setExtLang(m.account.ui_lang);
        // 页面风格与明暗同理
        const look = appearanceFrom(m.account);
        if (look.theme || look.mode) void setExtAppearance(look);
        setMe(m);
      }, () => {});
  }, [token]);
  return me;
}

/** 外观与语言对话框：扩展内各页面同步；已登录时保存到账号（云端网页、MeshChat 共用） */
function SettingsDialog({ open, onClose, signedIn, aiLang }: { open: boolean; onClose: () => void; signedIn: boolean; aiLang?: string }) {
  const lang = useLang();
  const [ai, setAi] = useState<Lang>(isLang(aiLang) ? aiLang : 'zh');
  useEffect(() => {
    if (isLang(aiLang)) setAi(aiLang);
  }, [aiLang]);
  return (
    <AppearanceDialog
      open={open}
      onClose={onClose}
      onAppearance={(patch) => {
        void setExtAppearance(patch);
        if (signedIn) void saveAppearanceToAccount(patch).catch(() => {});
      }}
      lang={{
        value: lang,
        onChange: (l) => {
          void setExtLang(l);
          if (signedIn) void saveUiLang(l).catch(() => {});
        },
      }}
      aiLang={
        signedIn
          ? {
              value: ai,
              onChange: (l) => {
                setAi(l);
                void saveAiLang(l).catch(() => {});
              },
            }
          : undefined
      }
      footer={signedIn ? t('登录后这些设置保存在账号里，MeshWiki 网页、浏览器扩展与 MeshChat 共用。') : t('未登录时设置只保存在本浏览器的扩展里。')}
    />
  );
}

const MENU_ROW = 'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800';
const PALETTE = 'M12 3a9 9 0 1 0 0 18c.8 0 1.5-.7 1.5-1.5 0-.4-.2-.7-.4-1-.2-.3-.4-.6-.4-1 0-.8.7-1.5 1.5-1.5H16a5 5 0 0 0 5-5c0-4.4-4-8-9-8zM7.5 12a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm3-4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm5 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3z';
function MenuIcon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" width={16} height={16} aria-hidden="true" className="shrink-0 text-zinc-400" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  );
}

/**
 * 账号头像（侧边栏与知识库右上角共用，类似 Google 登录后的圆形头像）：
 * - 已登录：显示名称首字；鼠标悬停显示账号详情；点击直接进入云端账号页（免再次登录）；
 * - 未登录：灰色人形；点击弹出登录 / 注册。
 */
export function AccountAvatar({ size = 28 }: { size?: number }) {
  const session = useSession();
  const me = useMe(session?.token);
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState('');
  const [settings, setSettings] = useState(appearanceReopen.take);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  useEffect(() => {
    if (session) setOpen(false);
  }, [session?.token]);

  if (session === undefined) return <span style={{ width: size, height: size }} className="inline-block shrink-0" />;
  const ring = 'rounded-full ring-offset-2 hover:ring-2 hover:ring-zinc-300 focus:ring-2 focus:ring-sky-400 focus:outline-none dark:ring-offset-zinc-950 dark:hover:ring-zinc-700';

  if (!session)
    return (
      <div ref={ref} className="relative shrink-0">
        <button onClick={() => setOpen(!open)} title={t('未登录：点击登录或注册')} className={`flex ${ring}`}>
          <Avatar account={null} size={size} />
        </button>
        {open ? (
          <div className="mw-pop absolute top-full right-0 z-50 mt-2 w-72 p-3">
            <LoginForm onDone={setMsg} />
            {msg ? <p className="mt-1 text-xs text-emerald-700 dark:text-emerald-400">{msg}</p> : null}
            <div className="mt-3 border-t border-zinc-200 pt-2 dark:border-zinc-800">
              <button
                className={MENU_ROW}
                onClick={() => {
                  setOpen(false);
                  setSettings(true);
                }}
              >
                <MenuIcon d={PALETTE} />
                {t('外观与语言')}
              </button>
            </div>
          </div>
        ) : null}
        <SettingsDialog open={settings} onClose={() => setSettings(false)} signedIn={false} />
      </div>
    );

  const acc = session.account;
  return (
    <>
    <div className="group relative shrink-0">
      <button onClick={() => void openCloud('/account#account')} aria-label={t`账号：${acc.display_name}`} className={`flex ${ring}`}>
        <Avatar account={acc} size={size} tier={me?.plan.tier} />
      </button>
      {/* 悬停卡片：外层 pt-2 填补间隙，鼠标移到卡片上不会消失 */}
      <div className="invisible absolute top-full right-0 z-50 pt-2 opacity-0 transition-opacity delay-150 group-hover:visible group-hover:opacity-100">
        <div className="mw-pop w-72 p-2 text-xs">
          <div className="flex items-center gap-3 p-2">
            <Avatar account={acc} size={44} tier={me?.plan.tier} />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-sm font-medium">{acc.display_name}</span>
                {me ? <PlanBadge plan={me.plan} /> : null}
              </div>
              <div className="truncate text-zinc-500">{acc.email}</div>
            </div>
          </div>
          {me ? (
            <div className="mx-2 space-y-1 border-t border-zinc-200 py-2 text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
              <div>
                {t`团队工作区：${me.workspaces.length} 个`}
                {me.workspaces.length ? <span className="text-zinc-400">（{me.workspaces.slice(0, 3).map((w) => w.name).join('、')}{me.workspaces.length > 3 ? '…' : ''}）</span> : null}
              </div>
              {me.orgs.length ? <div>{t('组织：')}{me.orgs.map((o) => `${o.name}（${tx(o.plan.label)}）`).join(t('、'))}</div> : null}
              {me.plan.tier !== 'free' && me.plan.expires_at ? <div>{t('套餐有效期至')} {new Date(me.plan.expires_at).toLocaleDateString()}</div> : null}
              <div className="text-zinc-400">{t('服务器：')}{session.server.replace(/^https?:\/\//, '')}</div>
            </div>
          ) : null}
          <div className="border-t border-zinc-200 pt-1.5 dark:border-zinc-800">
            <button className={MENU_ROW} onClick={() => setSettings(true)}>
              <MenuIcon d={PALETTE} />
              {t('外观与语言')}
            </button>
            <button className={MENU_ROW} onClick={() => void openCloud('/account#account')}>
              <MenuIcon d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 8c0-3.3 3.1-6 7-6s7 2.7 7 6" />
              {t('账号管理 ↗')}
            </button>
            <button className={MENU_ROW} onClick={() => void openCloud('/account#plan')}>
              <MenuIcon d="M4 7h16v10H4zM4 11h16" />
              {t('套餐与用量 ↗')}
            </button>
            <button className={MENU_ROW} onClick={() => void openCloud('/chat')}>
              <ProductMark product="chat" size={16} plain />
              <span>{t('MeshChat 群聊 ↗')}</span>
              <span className="ml-auto text-xs text-zinc-400">{t('多人讨论，@AI 参与')}</span>
            </button>
          </div>
          <div className="mt-1.5 border-t border-zinc-200 pt-1.5 dark:border-zinc-800">
            <button className={`${MENU_ROW} text-zinc-500 dark:text-zinc-400`} onClick={() => void signOut()}>
              <MenuIcon d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l4-4-4-4M14 12H4" />
              {t('退出登录')}
            </button>
          </div>
        </div>
      </div>
    </div>
    <SettingsDialog open={settings} onClose={() => setSettings(false)} signedIn aiLang={me?.account.ai_lang} />
    </>
  );
}
