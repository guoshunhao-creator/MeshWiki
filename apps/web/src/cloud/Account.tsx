import { useState } from 'react';
import { t, tx } from '../i18n';
import { Avatar } from '@meshwiki/ui';
import { api, ROLE_NAME, type Me } from './api';
import { AvatarPicker } from './AvatarPicker';
import { saveAppearance, setUiLang } from '../Lang';
import { AppearanceDialog, AppearancePanel, appearanceReopen, ProductMark, useLang } from '@meshwiki/ui';
import { MeshIdBadge } from './Beans';
import { PlanBadge } from './Plans';

/** 菜单里的一行 */
const MENU_ROW = 'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800';

/** 外观与语言对话框（头像菜单打开） */
export function AppearanceSettingsDialog({ me, open, onClose, onChanged }: { me: Me; open: boolean; onClose: () => void; onChanged: () => void }) {
  const lang = useLang();
  return (
    <AppearanceDialog
      open={open}
      onClose={onClose}
      onAppearance={saveAppearance}
      lang={{ value: lang, onChange: (l) => setUiLang(l, true) }}
      aiLang={{ value: me.account.ai_lang, onChange: (l) => void api('PUT', '/v1/me', { ai_lang: l }).then(onChanged, () => {}) }}
      footer={t('登录后这些设置保存在账号里，MeshWiki 网页、浏览器扩展与 MeshChat 共用。')}
    />
  );
}

/** 顶栏头像：悬停显示账号详情与菜单，点击进入账号管理页；base 为云端网页地址（在 /app 以外的页面如管理后台用 '/app'） */
export function AvatarMenu({ me, onLogout, onChanged, base = '' }: { me: Me; onLogout: () => void; onChanged: () => void; base?: string }) {
  const [settings, setSettings] = useState(appearanceReopen.take);
  return (
    <>
    <div className="group relative">
      <a href={`${base}#/account`} aria-label={t`账号：${me.account.display_name}`} className="flex rounded-full ring-offset-2 hover:ring-2 hover:ring-sky-300 dark:ring-offset-zinc-950 dark:hover:ring-sky-700">
        <Avatar account={me.account} size={30} tier={me.plan.tier} />
      </a>
      <div className="invisible absolute top-full right-0 z-50 pt-2 opacity-0 transition-opacity delay-150 group-hover:visible group-hover:opacity-100">
        <div className="mw-pop w-72 p-2 text-xs">
          <div className="flex items-center gap-3 p-2">
            <Avatar account={me.account} size={44} tier={me.plan.tier} />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-sm font-medium">{me.account.display_name}</span>
                <PlanBadge plan={me.plan} />
              </div>
              <div className="truncate text-zinc-500">{me.account.email}</div>
              <MeshIdBadge id={me.account.mesh_id} className="mt-0.5" />
            </div>
          </div>
          <div className="mx-2 space-y-1 border-t border-zinc-200 py-2 text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
            <div>{t`团队工作区：${me.workspaces.length} 个`}</div>
            {me.orgs.length ? <div>{t('组织：')}{me.orgs.map((o) => `${o.name}（${tx(o.plan.label)}）`).join(t('、'))}</div> : null}
            {me.plan.tier !== 'free' && me.plan.expires_at ? <div>{t('套餐有效期至')} {new Date(me.plan.expires_at).toLocaleDateString()}</div> : null}
          </div>
          <div className="border-t border-zinc-200 pt-1.5 dark:border-zinc-800">
            <button className={MENU_ROW} onClick={() => setSettings(true)}>
              <MenuIcon d="M12 3a9 9 0 1 0 0 18c.8 0 1.5-.7 1.5-1.5 0-.4-.2-.7-.4-1-.2-.3-.4-.6-.4-1 0-.8.7-1.5 1.5-1.5H16a5 5 0 0 0 5-5c0-4.4-4-8-9-8zM7.5 12a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm3-4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm5 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3z" />
              {t('外观与语言')}
            </button>
            <a href={`${base}#/account`} className={MENU_ROW}>
              <MenuIcon d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 8c0-3.3 3.1-6 7-6s7 2.7 7 6" />
              {t('账号管理')}
            </a>
            <a href={`${base}#/plan`} className={MENU_ROW}>
              <MenuIcon d="M4 7h16v10H4zM4 11h16" />
              {t('套餐与用量')}
            </a>
            {me.account.is_admin ? (
              <a href="/admin" className={MENU_ROW}>
                <MenuIcon d="M12 3l8 4v5c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V7l8-4z" />
                {t('管理后台')}
              </a>
            ) : null}
            <a href={`${base}#/beans`} className={MENU_ROW}>
              <span className="w-4 shrink-0 text-center text-sm" aria-hidden>
                🫘
              </span>
              {t('MESH豆与邀请')}
            </a>
            <a href="/chat" className={MENU_ROW}>
              <ProductMark product="chat" size={16} plain />
              {t('MeshChat 群聊 ↗')}
            </a>
          </div>
          <div className="mt-1.5 border-t border-zinc-200 pt-1.5 dark:border-zinc-800">
            <button className={`${MENU_ROW} text-zinc-500 dark:text-zinc-400`} onClick={onLogout}>
              <MenuIcon d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l4-4-4-4M14 12H4" />
              {t('退出登录')}
            </button>
          </div>
        </div>
      </div>
    </div>
    <AppearanceSettingsDialog me={me} open={settings} onClose={() => setSettings(false)} onChanged={onChanged} />
    </>
  );
}

/** 菜单图标（线条） */
function MenuIcon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" width={16} height={16} aria-hidden="true" className="shrink-0 text-zinc-400" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  );
}

/** 账号管理页：#/account */
export function AccountPage({ me, onChanged, onLogout }: { me: Me; onChanged: () => void; onLogout: () => void }) {
  const [name, setName] = useState(me.account.display_name);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  return (
    <div className="mx-auto max-w-2xl space-y-8 px-6 py-8">
      <section className="flex items-center gap-4">
        <Avatar account={me.account} size={64} tier={me.plan.tier} />
        <div className="min-w-0">
          <h1 className="flex flex-wrap items-center gap-2 text-xl font-semibold">
            {me.account.display_name} <PlanBadge plan={me.plan} /> <MeshIdBadge id={me.account.mesh_id} />
          </h1>
          <div className="text-sm text-zinc-500">{me.account.email}</div>
        </div>
      </section>

      <section>
        <h2 className="text-sm font-medium">{t('个人资料')}</h2>
        <form
          className="mt-2 flex gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            setMsg(null);
            try {
              await api('PUT', '/v1/me', { display_name: name.trim() });
              setMsg({ text: t('已保存') });
              onChanged();
            } catch (err) {
              setMsg({ text: err instanceof Error ? err.message : String(err), error: true });
            }
          }}
        >
          <label className="min-w-0 flex-1">
            <span className="text-xs text-zinc-500">{t('显示名称（工作区成员可见）')}</span>
            <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} className="mt-1 w-full rounded-md border border-zinc-300 bg-transparent px-3 py-1.5 text-sm dark:border-zinc-700" />
          </label>
          <button disabled={!name.trim() || name.trim() === me.account.display_name} className="self-end rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-900">
            {t('保存')}
          </button>
        </form>
        {msg ? <p className={`mt-1 text-xs ${msg.error ? 'text-red-600' : 'text-emerald-700 dark:text-emerald-400'}`}>{msg.text}</p> : null}
        <AvatarPicker me={me} onChanged={onChanged} />
      </section>

      <AppearanceSettings me={me} onChanged={onChanged} />


      <section>
        <div className="flex items-center">
          <h2 className="text-sm font-medium">{t('套餐')}</h2>
          <a href="#/plan" className="ml-auto text-xs text-sky-700 hover:underline dark:text-sky-400">
            {t('套餐与用量 →')}
          </a>
        </div>
        <div className="mt-2 rounded-lg border border-zinc-200 px-4 py-3 text-sm dark:border-zinc-800">
          <div className="flex items-center gap-2">
            {t('个人')} <PlanBadge plan={me.plan} />
            <span className="text-xs text-zinc-500">
              {t`个人工作区 ${me.plan.usage.workspaces ?? 0} / ${me.plan.limits.workspaces ?? t('不限')}`}
            </span>
          </div>
          {me.orgs.map((o) => (
            <div key={o.id} className="mt-1 flex items-center gap-2">
              {t`组织「${o.name}」`} <PlanBadge plan={o.plan} />
              <span className="text-xs text-zinc-500">
                {t`席位 ${o.plan.usage.seats ?? 0} / ${o.plan.limits.seats ?? t('不限')}`}
              </span>
            </div>
          ))}
        </div>
      </section>


      <section>
        <h2 className="text-sm font-medium">{t('团队工作区')}</h2>
        {!me.workspaces.length ? <p className="mt-2 text-sm text-zinc-500">{t('还没有加入工作区。可在左侧“＋ 新建工作区”。')}</p> : null}
        <ul className="mt-2 divide-y divide-zinc-200 rounded-lg border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
          {me.workspaces.map((w) => (
            <li key={w.id} className="flex items-center gap-2 px-4 py-2">
              <a href={`#/w/${w.id}`} className="min-w-0 flex-1 truncate hover:underline">
                {w.name}
                {w.org_name ? <span className="text-xs text-zinc-400"> · {w.org_name}</span> : null}
              </a>
              <span className="text-xs text-zinc-500">
                {ROLE_NAME[w.role]} {t`· ${w.member_count} 人 · ${w.contribution_count} 条`}
              </span>
              <a href={`#/w/${w.id}/members`} className="text-xs text-sky-700 hover:underline dark:text-sky-400">
                {t('成员与邀请')}
              </a>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <button onClick={onLogout} className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm text-red-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-red-400 dark:hover:bg-zinc-900">
          {t('退出登录')}
        </button>
      </section>
    </div>
  );
}

/** 外观与语言：页面风格、明暗、界面语言（本浏览器 + 账号）；AI 回复与纪要语言（你建的 MeshChat 群里 AI 用这种语言回复、生成纪要） */
function AppearanceSettings({ me, onChanged }: { me: Me; onChanged: () => void }) {
  const ui = useLang();
  const [err, setErr] = useState<string | null>(null);
  return (
    <section>
      <h2 className="text-sm font-medium">{t('外观与语言')}</h2>
      <p className="mt-1 text-xs text-zinc-500">{t('登录后这些设置保存在账号里，MeshWiki 网页、浏览器扩展与 MeshChat 共用。')}</p>
      <div className="mw-card mt-3 p-4">
        <AppearancePanel
          onAppearance={saveAppearance}
          lang={{ value: ui, onChange: (l) => setUiLang(l, true) }}
          aiLang={{
            value: me.account.ai_lang,
            onChange: async (l) => {
              setErr(null);
              try {
                await api('PUT', '/v1/me', { ai_lang: l });
                onChanged();
              } catch (e) {
                setErr(e instanceof Error ? e.message : String(e));
              }
            },
          }}
        />
      </div>
      {err ? <p className="mt-1 text-xs text-red-600">{err}</p> : null}
    </section>
  );
}
