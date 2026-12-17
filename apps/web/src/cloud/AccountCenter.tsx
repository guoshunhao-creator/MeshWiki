import { useEffect, useState } from 'react';
import { t } from '../i18n';
import { Avatar } from '@meshwiki/ui';
import { api, type Me } from './api';
import { AccountPage } from './Account';
import { BeansPage } from './Beans';
import { Login } from './Login';
import { PlanPage } from './Plans';
import { ModelsPage, OperatPage } from './OperatSettings';
import { useMe } from './CloudApp';

/**
 * “我的账号”：账号、邮件与日历、AI 模型、套餐与用量、MESH豆与邀请。MeshWiki 与 MeshChat 共用一套账号，所以这里不属于任何一个产品：
 * - MeshWiki 网页里以弹窗显示（AccountModal）；
 * - MeshChat 在弹窗里加载 /account（AccountCenterApp，嵌入模式），保证两边完全一样；
 * - 浏览器扩展新开标签页打开 /account。
 */
export type AccountTab = 'account' | 'operat' | 'models' | 'plan' | 'beans';
export const ACCOUNT_TABS: AccountTab[] = ['account', 'operat', 'models', 'plan', 'beans'];
export const isAccountTab = (v: unknown): v is AccountTab => typeof v === 'string' && (ACCOUNT_TABS as string[]).includes(v);
const tabName = (k: AccountTab) => (k === 'account' ? t('账号') : k === 'operat' ? t('邮件与日历') : k === 'models' ? t('AI 模型') : k === 'plan' ? t('套餐与用量') : t('MESH豆与邀请'));

/** 面板本体：标题栏（关闭）+ 标签 + 内容 */
export function AccountCenter({ me, tab, onTab, onClose, onChanged, onLogout }: { me: Me; tab: AccountTab; onTab: (t: AccountTab) => void; onClose: () => void; onChanged: () => void; onLogout: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="flex h-full min-h-0 flex-col bg-white text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <div className="flex shrink-0 items-center gap-2.5 border-b border-zinc-200 px-4 pt-3 dark:border-zinc-800">
        <div className="min-w-0 flex-1">
          <div className="mb-2 flex items-center gap-2">
            <Avatar account={me.account} size={24} tier={me.plan.tier} />
            <h2 className="truncate text-base font-semibold">{t('我的账号')}</h2>
            <span className="hidden truncate text-xs text-zinc-500 sm:inline">{t('MeshWiki 与 MeshChat 共用')}</span>
          </div>
          <div className="-mb-px flex gap-1 overflow-x-auto" role="tablist">
            {ACCOUNT_TABS.map((k) => (
              <button
                key={k}
                role="tab"
                aria-selected={tab === k}
                onClick={() => onTab(k)}
                className={`shrink-0 border-b-2 px-3 py-2 text-sm ${tab === k ? 'border-sky-600 font-medium text-sky-700 dark:border-sky-400 dark:text-sky-300' : 'border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'}`}
              >
                {tabName(k)}
              </button>
            ))}
          </div>
        </div>
        <button onClick={onClose} aria-label={t('关闭')} title={t('关闭')} className="flex h-8 w-8 shrink-0 items-center justify-center self-start rounded-full text-lg text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100">
          ×
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'account' ? (
          <AccountPage me={me} onChanged={onChanged} onLogout={onLogout} />
        ) : tab === 'operat' ? (
          <OperatPage me={me} onChanged={onChanged} />
        ) : tab === 'models' ? (
          <ModelsPage />
        ) : tab === 'plan' ? (
          <PlanPage me={me} onChanged={onChanged} />
        ) : (
          <BeansPage />
        )}
      </div>
    </div>
  );
}

/** MeshWiki 网页里的弹窗（手机上全屏） */
export function AccountModal(props: Parameters<typeof AccountCenter>[0]) {
  return (
    <div className="fixed inset-0 z-[90] flex items-stretch justify-center bg-black/40 backdrop-blur-[2px] sm:items-center sm:p-6" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div role="dialog" aria-modal="true" aria-label={t('我的账号')} className="h-full w-full overflow-hidden shadow-2xl sm:h-[88vh] sm:max-w-3xl sm:rounded-2xl">
        <AccountCenter {...props} />
      </div>
    </div>
  );
}

/**
 * /account 页面：被 MeshChat 嵌入弹窗（iframe）时铺满整个框，关闭与修改通过 postMessage 告诉外层；
 * 单独打开（浏览器扩展新标签页）时关闭即返回上一页或 MeshWiki。标签在地址的 # 后（#account、#operat、#models、#plan、#beans）。
 */
export function AccountCenterApp() {
  const { me, reload } = useMe();
  const embedded = window.parent !== window;
  const fromHash = () => {
    const h = location.hash.slice(1);
    return isAccountTab(h) ? h : 'account';
  };
  const [tab, setTab] = useState<AccountTab>(fromHash);
  useEffect(() => {
    const on = () => setTab(fromHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const post = (type: string) => window.parent.postMessage({ type }, location.origin);
  const close = () => {
    if (embedded) post('mw-account-close');
    else if (history.length > 1) history.back();
    else location.href = '/app';
  };
  if (me === undefined) return <p className="p-8 text-sm text-zinc-500">{t('加载中…')}</p>;
  if (me === null) return <Login onDone={() => void reload()} />;
  return (
    <div className="h-screen">
      <AccountCenter
        me={me}
        tab={tab}
        onTab={(k) => {
          history.replaceState(null, '', `#${k}`);
          setTab(k);
        }}
        onClose={close}
        onChanged={() => {
          void reload();
          if (embedded) post('mw-account-changed');
        }}
        onLogout={async () => {
          await api('POST', '/v1/auth/logout').catch(() => {});
          if (embedded) post('mw-account-logout');
          else location.href = '/app';
        }}
      />
    </div>
  );
}
