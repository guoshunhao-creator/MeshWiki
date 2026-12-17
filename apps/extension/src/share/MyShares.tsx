import { useEffect, useState } from 'react';
import { t } from '../lib/i18n';
import { EditableTitle } from '@meshwiki/ui';
import { listMyShares, renameShare, revokeShare, type MyShare } from '../lib/share-client';
import { removeShareRecords, renameShareRecord } from '../lib/share-history';

const STATUS: Record<MyShare['status'], { text: string; cls: string }> = {
  active: {
    get text() {
      return t('有效');
    },
    cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300',
  },
  revoked: {
    get text() {
      return t('已撤销');
    },
    cls: 'bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400',
  },
  expired: {
    get text() {
      return t('已过期');
    },
    cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
  },
};

/** 我的分享：本设备发布过的全部分享（来自服务器，按设备签名识别） */
export function MyShares() {
  const [shares, setShares] = useState<MyShare[] | null>(null);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  async function load() {
    setError('');
    try {
      setShares((await listMyShares()).shares);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  useEffect(() => {
    void load();
  }, []);

  async function revoke(id: string) {
    try {
      await revokeShare(id);
      await removeShareRecords(new Set([id]));
      setConfirming(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  /** 失败时抛出，由标题输入框显示原因 */
  async function rename(id: string, title: string) {
    await renameShare(id, title);
    await renameShareRecord(id, title);
    setShares((prev) => prev?.map((s) => (s.id === id ? { ...s, title } : s)) ?? null);
  }

  async function copy(url: string, id: string) {
    await navigator.clipboard.writeText(url);
    setCopied(id);
    setTimeout(() => setCopied(null), 1500);
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-6">
      <header className="mb-5 flex items-center gap-3">
        <a href={browser.runtime.getURL('/knowledge.html')} className="text-sm text-sky-700 hover:underline dark:text-sky-400">
          {t('← 知识库')}
        </a>
        <h1 className="flex-1 text-lg font-semibold">{t('我的分享')}</h1>
        <button onClick={() => void load()} className="rounded-md border border-zinc-300 px-2.5 py-1 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900">
          {t('刷新')}
        </button>
      </header>
      {error ? <p className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">{error}</p> : null}
      {!shares ? (
        !error ? <p className="text-sm text-zinc-500">{t('加载中…')}</p> : null
      ) : !shares.length ? (
        <p className="py-10 text-center text-sm text-zinc-500">{t('还没有分享过内容。在知识库中打开一个会话，点“分享…”即可生成链接。')}</p>
      ) : (
        <ul className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
          {shares.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] ${STATUS[s.status].cls}`}>{STATUS[s.status].text}</span>
                  {s.status === 'revoked' ? (
                    <span className="truncate font-medium text-zinc-500">{s.title}</span>
                  ) : (
                    <EditableTitle title={s.title} onSave={(v) => rename(s.id, v)} className="text-sm font-medium">
                      {s.status === 'active' ? (
                        <a href={s.url} target="_blank" rel="noreferrer" className="truncate font-medium hover:underline">
                          {s.title}
                        </a>
                      ) : (
                        <span className="truncate font-medium text-zinc-500">{s.title}</span>
                      )}
                    </EditableTitle>
                  )}
                </div>
                <div className="mt-0.5 text-xs text-zinc-500">
                  {new Date(s.created_at).toLocaleString()} {t`· ${s.item_count} 条内容 · 浏览 ${s.view_count} 次`}
                  {s.followup_count || s.save_count || s.install_click_count
                    ? t` · 继续追问 ${s.followup_count} · 保存 ${s.save_count} · 安装引导 ${s.install_click_count}`
                    : ''}
                  {s.has_password ? t(' · 🔒 有密码') : ''}
                  {s.expires_at ? ` · ${s.status === 'expired' ? t('已于') : t('有效期至')} ${new Date(s.expires_at).toLocaleDateString()}` : s.status === 'active' ? t(' · 永久有效') : ''}
                  {s.version > 1 ? t` · 已更新 ${s.version - 1} 次` : ''}
                </div>
              </div>
              {s.status === 'active' ? (
                <div className="flex items-center gap-2 text-xs">
                  <button onClick={() => void copy(s.url, s.id)} className="rounded border border-zinc-300 px-2 py-1 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900">
                    {copied === s.id ? t('已复制') : t('复制链接')}
                  </button>
                  {confirming === s.id ? (
                    <>
                      <span className="text-red-600 dark:text-red-400">{t('撤销后链接立即失效，确定？')}</span>
                      <button onClick={() => void revoke(s.id)} className="rounded bg-red-600 px-2 py-1 text-white hover:bg-red-700">
                        {t('确定撤销')}
                      </button>
                      <button onClick={() => setConfirming(null)} className="rounded px-2 py-1 hover:bg-zinc-100 dark:hover:bg-zinc-900">
                        {t('取消')}
                      </button>
                    </>
                  ) : (
                    <button onClick={() => setConfirming(s.id)} className="rounded px-2 py-1 text-zinc-500 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40">
                      {t('撤销')}
                    </button>
                  )}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-4 text-xs text-zinc-500">{t('分享与本设备绑定：卸载扩展后将无法再管理这些分享（链接本身仍有效）。')}</p>
    </div>
  );
}
