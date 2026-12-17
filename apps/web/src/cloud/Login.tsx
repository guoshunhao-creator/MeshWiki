import { useState, type FormEvent } from 'react';
import { t } from '../i18n';
import { api } from './api';
import { ProductBrand } from '@meshwiki/ui';

/** 登录后要返回的页面（?next=/s/xxx）；只接受本站路径，防止被用来跳转到外站 */
function nextPath(): string | null {
  const n = new URLSearchParams(location.search).get('next');
  return n && n.startsWith('/') && !n.startsWith('//') ? n : null;
}

/** 登录 / 注册（网页用 Cookie 会话） */
export function Login({ onDone, hint }: { onDone: () => void; hint?: string }) {
  const next = nextPath();
  // ?mode=register 时直接显示注册（如 MeshChat 访客点“注册”进来）
  const [mode, setMode] = useState<'login' | 'register'>(() => (new URLSearchParams(location.search).get('mode') === 'register' ? 'register' : 'login'));
  const fromChat = !!next?.startsWith('/chat');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/v1/auth/${mode}`, { email: email.trim(), password, client: 'web', ...(mode === 'register' && name.trim() ? { display_name: name.trim() } : {}) });
      if (next) location.replace(next);
      else onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  const input = 'w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-500/20 dark:border-zinc-700 dark:bg-zinc-950';
  return (
    <div className="mw-canvas min-h-screen px-5 py-12 sm:py-20">
    <div className="mx-auto mb-6 flex max-w-sm justify-center">
      <ProductBrand current={fromChat ? 'chat' : 'wiki'} />
    </div>
    <main className="mw-card mx-auto max-w-sm p-6 sm:p-8">
      <h1 className="text-xl font-semibold">{mode === 'login' ? t('登录') : t('注册')}</h1>
      <p className="mt-1 text-xs text-zinc-500">{t('MeshWiki 与 MeshChat 共用一个账号')}</p>
      {hint ? <p className="mt-2 text-sm text-zinc-500">{hint}</p> : null}
      {next ? (
        <p className="mt-2 text-sm text-zinc-500">
          {fromChat ? t('MeshWiki 与 MeshChat 共用账号。完成后自动回到群聊，访客期间的发言会保留在你的账号下。') : t('登录后自动回到刚才的页面。不登录也可以继续浏览分享内容。')}
        </p>
      ) : null}
      <form onSubmit={(e) => void submit(e)} className="mt-6 space-y-3">
        <input className={input} type="email" required autoComplete="email" placeholder={t('邮箱')} value={email} onChange={(e) => setEmail(e.target.value)} />
        <input
          className={input}
          type="password"
          required
          minLength={8}
          autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
          placeholder={t('密码（至少 8 位）')}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {mode === 'register' ? <input className={input} placeholder={t('显示名称（团队成员可见，可选）')} value={name} onChange={(e) => setName(e.target.value)} /> : null}
        <button disabled={busy} className="w-full rounded-lg bg-sky-600 py-2 font-medium text-white shadow-sm hover:bg-sky-700 disabled:opacity-50">
          {busy ? t('请稍候…') : mode === 'login' ? t('登录') : t('注册')}
        </button>
      </form>
      {error ? <p className="mt-3 text-sm text-red-600">{error}</p> : null}
      <button className="mt-4 text-sm text-sky-700 hover:underline dark:text-sky-400" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
        {mode === 'login' ? t('没有账号？注册') : t('已有账号？登录')}
      </button>
      {next ? (
        <a href={next} className="mt-3 block text-sm text-zinc-500 hover:underline">
          {fromChat ? t('← 暂不登录，回到群聊') : t('← 不登录，以访客身份继续浏览')}
        </a>
      ) : null}
    </main>
    <p className="mt-6 text-center text-sm">
      <a href="/install" className="text-sky-700 hover:underline dark:text-sky-400">
        {t('安装 MeshWiki 浏览器扩展 →')}
      </a>
      <span className="mt-1 block text-xs text-zinc-500">{t('自动保存 ChatGPT、Gemini、Claude 中的问答，整理成个人知识库')}</span>
    </p>
    </div>
  );
}
