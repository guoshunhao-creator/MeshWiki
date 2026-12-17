import { useEffect, useState } from 'react';
import { DAV_PRESETS, type ConnectionProvider, type MailDiscovery, type OpConnection } from '@meshwiki/schema';
import { copyText } from '@meshwiki/ui/text';
import { useLang } from '@meshwiki/ui';
import { t } from '../i18n';
import { api } from './api';

/**
 * 我的连接（MeshOperat 的用户连接，L2）：在 MeshChat 里请 AI 发邮件、约日程、存纪要时可以选它们执行。
 * - 邮箱：填地址自动检测发信服务器，只需填授权码；
 * - 日历（CalDAV）：iCloud、飞书、钉钉…，登录后选一个日历；
 * - 网盘（WebDAV）：坚果云、Nextcloud…，纪要存成 .md；
 * - Git 仓库：GitHub / Gitee，用个人访问令牌，纪要存成 .md 并提交；
 * - Webhook：纪要推到自己的地址，签名密钥只显示一次。
 * 保存前都先实际测试；密码加密保存在服务器，页面不再显示。
 */
const input = 'mt-1 w-full rounded-md border border-zinc-300 bg-transparent px-3 py-1.5 text-sm dark:border-zinc-700';
const btn = 'rounded-md bg-sky-600 px-3 py-1.5 text-sm text-white disabled:opacity-50';

type Msg = { text: string; error?: boolean } | null;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const KIND_NAME: Record<ConnectionProvider, () => string> = {
  smtp: () => t('邮箱'),
  caldav: () => t('日历'),
  webdav: () => t('网盘'),
  webhook: () => t('Webhook'),
  git: () => t('Git 仓库'),
};

export function MailConnections() {
  const [list, setList] = useState<OpConnection[] | null>(null);
  const [adding, setAdding] = useState<ConnectionProvider | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);

  const load = () => api<{ connections: OpConnection[] }>('GET', '/v1/op/connections').then((r) => setList(r.connections), () => setList([]));
  useEffect(() => void load(), []);
  const done = async (text: string) => {
    setAdding(null);
    setMsg({ text });
    await load();
  };

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm">{t('我的连接')}</span>
        <span className="text-xs text-zinc-500">{t('（用自己的邮箱、日历、网盘执行 MeshChat 里的日程、邮件、存纪要）')}</span>
      </div>
      {list?.length ? (
        <ul className="mt-2 divide-y divide-zinc-200 rounded-lg border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
          {list.map((c) => (
            <li key={c.id} className="flex items-center gap-2 px-3 py-2">
              <span className="shrink-0 rounded bg-zinc-100 px-1.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">{KIND_NAME[c.provider]()}</span>
              <span className="min-w-0 flex-1 truncate">{c.label}</span>
              {c.provider === 'smtp' ? (
                <span className="hidden text-xs text-zinc-500 sm:inline">
                  {c.config.host}:{c.config.port}
                </span>
              ) : null}
              <button
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await api('DELETE', `/v1/op/connections/${c.id}`);
                    await load();
                  } catch (e) {
                    setMsg({ text: errText(e), error: true });
                  } finally {
                    setBusy(false);
                  }
                }}
                className="text-xs text-red-600 hover:underline disabled:opacity-40"
              >
                {t('删除')}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {!adding ? (
        <div className="mt-2 flex flex-wrap gap-2 text-sm">
          {(['smtp', 'caldav', 'webdav', 'git', 'webhook'] as const).map((p) => (
            <button key={p} onClick={() => (setAdding(p), setMsg(null))} className="rounded-md border border-zinc-300 px-3 py-1 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900">
              {t`＋ ${KIND_NAME[p]()}`}
            </button>
          ))}
        </div>
      ) : (
        <div className="mt-2 rounded-lg border border-zinc-200 p-3 text-sm dark:border-zinc-800">
          {adding === 'smtp' ? <MailForm onDone={done} onCancel={() => setAdding(null)} /> : null}
          {adding === 'caldav' ? <DavForm provider="caldav" onDone={done} onCancel={() => setAdding(null)} /> : null}
          {adding === 'webdav' ? <DavForm provider="webdav" onDone={done} onCancel={() => setAdding(null)} /> : null}
          {adding === 'git' ? <GitForm onDone={done} onCancel={() => setAdding(null)} /> : null}
          {adding === 'webhook' ? <WebhookForm onDone={load} onCancel={() => setAdding(null)} /> : null}
        </div>
      )}
      {msg ? <p className={`mt-1 text-xs ${msg.error ? 'text-red-600' : 'text-emerald-700 dark:text-emerald-400'}`}>{msg.text}</p> : null}
    </div>
  );
}

function Actions({ busy, label, onSave, onCancel, disabled }: { busy: boolean; label: string; onSave: () => void; onCancel: () => void; disabled?: boolean }) {
  return (
    <div className="flex gap-2">
      <button disabled={busy || disabled} onClick={onSave} className={btn}>
        {busy ? t('正在测试…') : label}
      </button>
      <button onClick={onCancel} className="rounded-md px-3 py-1.5 text-zinc-500">
        {t('取消')}
      </button>
    </div>
  );
}

/** 邮箱：填地址 → 自动检测 → 填授权码 → 测试登录并保存 */
function MailForm({ onDone, onCancel }: { onDone: (text: string) => void; onCancel: () => void }) {
  const lang = useLang();
  const [email, setEmail] = useState('');
  const [found, setFound] = useState<MailDiscovery | null>(null);
  const [manual, setManual] = useState(false);
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setErr(null);
    try {
      await f();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const SOURCE: Record<MailDiscovery['source'], string> = {
    builtin: t('已识别的常见邮箱'),
    mx: t('按域名识别的企业邮箱'),
    ispdb: t('来自公开的邮箱配置库'),
    srv: t('来自域名的 DNS 记录'),
    guess: t('没有找到配置，这是猜测的地址，请核对'),
  };
  return (
    <div className="space-y-2">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            setFound(await api<MailDiscovery>('POST', '/v1/op/connections/discover', { email }));
            setManual(false);
          });
        }}
      >
        <input type="email" required value={email} onChange={(e) => (setEmail(e.target.value), setFound(null))} placeholder={t('你的邮箱地址，如 name@qq.com')} className={`${input} mt-0 flex-1`} />
        <button disabled={busy || !email.trim()} className={btn}>
          {busy && !found ? t('检测中…') : t('自动检测')}
        </button>
      </form>
      {found ? (
        <>
          <p className="text-xs text-zinc-500">
            {found.name ? `${found.name} · ` : ''}
            {SOURCE[found.source]}
          </p>
          {!manual ? (
            <p>
              {t('发信服务器：')}
              <span className="font-mono text-xs">
                {found.host}:{found.port} {found.secure ? 'SSL' : 'STARTTLS'}
              </span>{' '}
              <button type="button" onClick={() => setManual(true)} className="text-xs text-sky-700 hover:underline dark:text-sky-400">
                {t('修改')}
              </button>
            </p>
          ) : (
            <div className="grid grid-cols-[1fr_6rem] gap-2">
              <label>
                <span className="text-xs text-zinc-500">{t('发信服务器')}</span>
                <input value={found.host} onChange={(e) => setFound({ ...found, host: e.target.value.trim() })} className={input} />
              </label>
              <label>
                <span className="text-xs text-zinc-500">{t('端口')}</span>
                <input
                  type="number"
                  value={found.port}
                  onChange={(e) => {
                    const port = Number(e.target.value);
                    setFound({ ...found, port, secure: port === 465 });
                  }}
                  className={input}
                />
              </label>
              <label className="col-span-2">
                <span className="text-xs text-zinc-500">{t('登录用户名（通常就是邮箱地址）')}</span>
                <input value={found.user} onChange={(e) => setFound({ ...found, user: e.target.value.trim() })} className={input} />
              </label>
            </div>
          )}
          {found.password_hint ? (
            <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              {lang === 'en' ? found.password_hint.en : found.password_hint.zh}{' '}
              {found.help_url ? (
                <a href={found.help_url} target="_blank" rel="noopener noreferrer" className="underline">
                  {t('去设置')}
                </a>
              ) : null}
            </p>
          ) : null}
          {found.oauth ? <p className="text-xs text-zinc-500">{t('以后会提供一键授权（不用授权码）。')}</p> : null}
          <label className="block">
            <span className="text-xs text-zinc-500">{t('授权码 / 应用专用密码')}</span>
            <input type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} className={input} />
          </label>
          <Actions
            busy={busy}
            disabled={!pass}
            label={t('测试并保存')}
            onCancel={onCancel}
            onSave={() =>
              void run(async () => {
                const c = await api<OpConnection>('POST', '/v1/op/connections', { provider: 'smtp', email: found.email, host: found.host, port: found.port, secure: found.secure, user: found.user, pass });
                onDone(t`已连接 ${c.label}，发邮件和日程邀请时可以选“用我的邮箱发”`);
              })
            }
          />
          <p className="text-xs text-zinc-500">{t('授权码加密保存在服务器上，只在你确认发送时使用；随时可以删除。发出的邮件不会出现在你邮箱的“已发送”里。')}</p>
        </>
      ) : (
        <button onClick={onCancel} className="text-xs text-zinc-500">
          {t('取消')}
        </button>
      )}
      {err ? <p className="text-xs text-red-600">{err}</p> : null}
    </div>
  );
}

/** 日历（CalDAV）与网盘（WebDAV）：选服务商（预填地址与说明）→ 填账号 → 测试；日历要再选一个 */
function DavForm({ provider, onDone, onCancel }: { provider: 'caldav' | 'webdav'; onDone: (text: string) => void; onCancel: () => void }) {
  const lang = useLang();
  const presets = DAV_PRESETS.filter((p) => p.provider === provider);
  const [preset, setPreset] = useState(presets[0]!.id);
  const p = presets.find((x) => x.id === preset)!;
  const [url, setUrl] = useState(p.url);
  const [username, setUsername] = useState('');
  const [pass, setPass] = useState('');
  const [folder, setFolder] = useState('MeshChat');
  const [cals, setCals] = useState<{ url: string; name: string }[] | null>(null);
  const [cal, setCal] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setErr(null);
    try {
      await f();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const ready = url.trim() && username.trim() && pass;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {presets.map((x) => (
          <button
            key={x.id}
            onClick={() => {
              setPreset(x.id);
              setUrl(x.url);
              setCals(null);
            }}
            className={`rounded-full px-2.5 py-0.5 text-xs ${preset === x.id ? 'bg-sky-600 text-white' : 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'}`}
          >
            {lang === 'en' ? x.name.en : x.name.zh}
          </button>
        ))}
      </div>
      <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
        {lang === 'en' ? p.hint.en : p.hint.zh}{' '}
        {p.help_url ? (
          <a href={p.help_url} target="_blank" rel="noopener noreferrer" className="underline">
            {t('去设置')}
          </a>
        ) : null}
      </p>
      <label className="block">
        <span className="text-xs text-zinc-500">{t('服务器地址')}</span>
        <input value={url} onChange={(e) => (setUrl(e.target.value), setCals(null))} placeholder="https://" className={input} />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label>
          <span className="text-xs text-zinc-500">{t('用户名')}</span>
          <input value={username} onChange={(e) => (setUsername(e.target.value), setCals(null))} autoComplete="off" className={input} />
        </label>
        <label>
          <span className="text-xs text-zinc-500">{t('应用密码')}</span>
          <input type="password" autoComplete="new-password" value={pass} onChange={(e) => (setPass(e.target.value), setCals(null))} className={input} />
        </label>
      </div>
      {provider === 'webdav' ? (
        <label className="block">
          <span className="text-xs text-zinc-500">{t('存放纪要的文件夹（会按年份再分文件夹）')}</span>
          <input value={folder} onChange={(e) => setFolder(e.target.value)} className={input} />
        </label>
      ) : null}
      {provider === 'caldav' && cals ? (
        <fieldset>
          <legend className="text-xs text-zinc-500">{t('写到哪个日历？')}</legend>
          {cals.map((c) => (
            <label key={c.url} className="flex items-center gap-2 py-0.5">
              <input type="radio" name="cal" checked={cal === c.url} onChange={() => setCal(c.url)} />
              {c.name}
            </label>
          ))}
        </fieldset>
      ) : null}
      {provider === 'caldav' && !cals ? (
        <Actions
          busy={busy}
          disabled={!ready}
          label={t('登录并查找日历')}
          onCancel={onCancel}
          onSave={() =>
            void run(async () => {
              const r = await api<{ calendars: { url: string; name: string }[] }>('POST', '/v1/op/connections/caldav-calendars', { url, username, pass });
              setCals(r.calendars);
              setCal(r.calendars[0]?.url ?? '');
            })
          }
        />
      ) : (
        <Actions
          busy={busy}
          disabled={!ready || (provider === 'caldav' && !cal)}
          label={t('测试并保存')}
          onCancel={onCancel}
          onSave={() =>
            void run(async () => {
              const body = provider === 'caldav' ? { provider, url, username, pass, calendar_url: cal, calendar_name: cals?.find((c) => c.url === cal)?.name } : { provider, url, username, pass, folder };
              const c = await api<OpConnection>('POST', '/v1/op/connections', body);
              onDone(provider === 'caldav' ? t`已连接日历 ${c.label}，约日程时可以选“写进我的日历”` : t`已连接网盘 ${c.label}，保存纪要时可以选“存到我的网盘”`);
            })
          }
        />
      )}
      <p className="text-xs text-zinc-500">{t('密码加密保存在服务器上，只在你确认执行时使用；随时可以删除。')}</p>
      {err ? <p className="text-xs text-red-600">{err}</p> : null}
    </div>
  );
}

/** Webhook：填地址 → 推送一次测试（要返回 2xx）→ 显示签名密钥（只显示这一次） */
function WebhookForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const [url, setUrl] = useState('');
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  if (secret)
    return (
      <div className="space-y-2">
        <p className="text-emerald-700 dark:text-emerald-400">{t('已连接。签名密钥只显示这一次，请保存好：')}</p>
        <div className="flex gap-2">
          <code className="min-w-0 flex-1 truncate rounded bg-zinc-100 px-2 py-1 text-xs dark:bg-zinc-800">{secret}</code>
          <button onClick={async () => setCopied(await copyText(secret))} className="rounded-md px-2 text-xs ring-1 ring-zinc-300 dark:ring-zinc-700">
            {copied ? t('已复制') : t('复制')}
          </button>
        </div>
        <p className="text-xs text-zinc-500">{t('每次推送是一个 JSON（event 为 notes.write 或 notes.delete，含 title、markdown 等）；请求头 x-meshop-signature 为 sha256=HMAC-SHA256(密钥, 请求体)，用来确认是 MeshChat 发的。')}</p>
        <button onClick={onCancel} className="text-xs text-zinc-500">
          {t('完成')}
        </button>
      </div>
    );
  return (
    <div className="space-y-2">
      <label className="block">
        <span className="text-xs text-zinc-500">{t('接收地址（https://，会先推送一次 ping 测试，需返回 2xx）')}</span>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" className={input} />
      </label>
      <Actions
        busy={busy}
        disabled={!url.trim()}
        label={t('测试并保存')}
        onCancel={onCancel}
        onSave={async () => {
          setBusy(true);
          setErr(null);
          try {
            const r = await api<{ secret: string }>('POST', '/v1/op/connections', { provider: 'webhook', url });
            setSecret(r.secret);
            onDone();
          } catch (e) {
            setErr(errText(e));
          } finally {
            setBusy(false);
          }
        }}
      />
      {err ? <p className="text-xs text-red-600">{err}</p> : null}
    </div>
  );
}

/** Git 仓库：选 GitHub / Gitee，填“用户名/仓库名”和访问令牌（只需这个仓库的内容读写权限） */
function GitForm({ onDone, onCancel }: { onDone: (text: string) => void; onCancel: () => void }) {
  const [host, setHost] = useState<'github' | 'gitee'>('github');
  const [repo, setRepo] = useState('');
  const [branch, setBranch] = useState('');
  const [token, setToken] = useState('');
  const [folder, setFolder] = useState('MeshChat');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="space-y-2">
      <div className="flex gap-1.5">
        {(['github', 'gitee'] as const).map((h) => (
          <button key={h} onClick={() => setHost(h)} className={`rounded-full px-2.5 py-0.5 text-xs ${host === h ? 'bg-sky-600 text-white' : 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'}`}>
            {h === 'github' ? 'GitHub' : 'Gitee'}
          </button>
        ))}
      </div>
      <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
        {host === 'github' ? t('在 GitHub 设置 → Developer settings → Fine-grained tokens 生成令牌，只选这个仓库，权限 Contents 设为 Read and write。') : t('在 Gitee 设置 → 私人令牌 生成令牌，勾选 projects。')}{' '}
        <a href={host === 'github' ? 'https://github.com/settings/personal-access-tokens' : 'https://gitee.com/profile/personal_access_tokens'} target="_blank" rel="noopener noreferrer" className="underline">
          {t('去设置')}
        </a>
      </p>
      <div className="grid grid-cols-[1fr_7rem] gap-2">
        <label>
          <span className="text-xs text-zinc-500">{t('仓库（用户名/仓库名）')}</span>
          <input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="name/notes" className={input} />
        </label>
        <label>
          <span className="text-xs text-zinc-500">{t('分支（可空）')}</span>
          <input value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="main" className={input} />
        </label>
      </div>
      <label className="block">
        <span className="text-xs text-zinc-500">{t('访问令牌')}</span>
        <input type="password" autoComplete="new-password" value={token} onChange={(e) => setToken(e.target.value)} className={input} />
      </label>
      <label className="block">
        <span className="text-xs text-zinc-500">{t('存放纪要的文件夹（会按年份再分文件夹）')}</span>
        <input value={folder} onChange={(e) => setFolder(e.target.value)} className={input} />
      </label>
      <Actions
        busy={busy}
        disabled={!repo.trim() || !token.trim()}
        label={t('测试并保存')}
        onCancel={onCancel}
        onSave={async () => {
          setBusy(true);
          setErr(null);
          try {
            const c = await api<OpConnection>('POST', '/v1/op/connections', { provider: 'git', host_kind: host, repo, branch, token, folder });
            onDone(t`已连接 ${c.label}，保存纪要时可以选“存到仓库”`);
          } catch (e) {
            setErr(errText(e));
          } finally {
            setBusy(false);
          }
        }}
      />
      <p className="text-xs text-zinc-500">{t('令牌加密保存在服务器上，只在你确认保存纪要时使用；随时可以删除。')}</p>
      {err ? <p className="text-xs text-red-600">{err}</p> : null}
    </div>
  );
}
