import { useCallback, useEffect, useState } from 'react';
import { t, tx } from '../i18n';
import { ADMIN_BEANS_MAX, PLAN_TIERS, PLANS, perUseCents, type PlanScope, type PlanTier, BEAN_REASONS, fmtBeans, perMinuteItem, PRICE_FEATURES, priceFeatureOf, type AdminLedgerEntry, type AdminPricing, type AdminUserRow, type BeansSummary } from '@meshwiki/schema';
import { api } from './api';
import { featureInfo, MeshIdBadge, perUseText } from './Beans';
import { Login } from './Login';
import { useMe } from './CloudApp';
import { ProductMark } from '@meshwiki/ui';
import { StatsAdmin } from './AdminStats';
import { RolesAdmin } from './AdminRoles';
import { ModelsAdmin } from './AdminModels';
import { PromptsAdmin } from './AdminPrompts';
import { AvatarMenu } from './Account';
import { LangToggle } from '../Lang';

type PlanChange = { id: string; from_tier: string; to_tier: string; expires_at: number | null; reason: string; changed_at: number; operator: string | null };
type Detail = {
  account: { id: string; email: string; display_name: string; created_at: number };
  plan: { tier: string; set_tier: string; expires_at: number | null; changes: PlanChange[] };
  beans: BeansSummary;
  ledger: AdminLedgerEntry[];
  actions: { id: string; kind: string; reason: string; created_at: number; operator: string | null }[];
};

const input = 'rounded-md border border-zinc-300 bg-transparent px-3 py-1.5 text-sm dark:border-zinc-700';
const btn = 'rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-900';

/** 管理后台的“用户管理”：搜索用户、查看与调整MESH豆 */
export function AdminPage() {
  const [q, setQ] = useState('');
  const [list, setList] = useState<{ users: AdminUserRow[]; total: number } | null>(null);
  const [offset, setOffset] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);

  const load = useCallback(async (query: string, off: number) => {
    setErr(null);
    try {
      setList(await api('GET', `/v1/admin/users?q=${encodeURIComponent(query)}&offset=${off}`));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    const id = setTimeout(() => void load(q, offset), 250);
    return () => clearTimeout(id);
  }, [q, offset, load]);

  return (
    <div className="mx-auto max-w-5xl px-6 py-6">
      <h1 className="text-xl font-semibold">{t('用户管理')}</h1>
      <p className="mt-1 text-xs text-zinc-500">{t('搜索用户，查看MESH豆余额与记录，增减自有豆，修改套餐，重置密码。每次操作都会记录原因和操作人。')}</p>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <input
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOffset(0);
          }}
          placeholder={t('搜索邮箱、名称或 Mesh ID')}
          className={`${input} w-full max-w-sm`}
        />
        {list ? <span className="text-xs text-zinc-500">{t`共 ${list.total} 个用户`}</span> : null}
      </div>
      {err ? <p className="mt-2 text-sm text-red-600">{err}</p> : null}

      <div className="mt-3 grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
        <div className="overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800">
          <table className="w-full min-w-[560px] text-sm">
            <thead className="bg-zinc-50 text-left text-xs text-zinc-500 dark:bg-zinc-900">
              <tr>
                <th className="px-3 py-2 font-normal">Mesh ID</th>
                <th className="px-3 py-2 font-normal">{t('用户')}</th>
                <th className="px-3 py-2 font-normal">{t('套餐')}</th>
                <th className="px-3 py-2 text-right font-normal">{t('自有豆')}</th>
                <th className="px-3 py-2 font-normal">{t('注册时间')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {list?.users.map((u) => (
                <tr key={u.id} onClick={() => setSel(u.id)} className={`cursor-pointer ${sel === u.id ? 'bg-sky-50 dark:bg-sky-950/40' : 'hover:bg-zinc-50 dark:hover:bg-zinc-900'}`}>
                  <td className="px-3 py-2 font-mono text-xs">{u.mesh_id ?? '—'}</td>
                  <td className="px-3 py-2">
                    <div className="truncate">{u.display_name}</div>
                    <div className="truncate text-xs text-zinc-500">{u.email}</div>
                  </td>
                  <td className="px-3 py-2 text-xs uppercase">{u.plan}</td>
                  <td className="px-3 py-2 text-right font-medium tabular-nums">{fmtBeans(u.own)}</td>
                  <td className="px-3 py-2 text-xs text-zinc-500">{new Date(u.created_at).toLocaleDateString()}</td>
                </tr>
              ))}
              {list && !list.users.length ? (
                <tr>
                  <td colSpan={5} className="px-3 py-6 text-center text-sm text-zinc-500">
                    {t('没有找到用户')}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
          {list && list.total > 50 ? (
            <div className="flex items-center gap-2 border-t border-zinc-200 px-3 py-2 text-xs dark:border-zinc-800">
              <button className={btn} disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))}>
                {t('上一页')}
              </button>
              <span className="text-zinc-500">
                {offset + 1}–{Math.min(offset + 50, list.total)} / {list.total}
              </span>
              <button className={btn} disabled={offset + 50 >= list.total} onClick={() => setOffset(offset + 50)}>
                {t('下一页')}
              </button>
            </div>
          ) : null}
        </div>

        <div>{sel ? <UserPanel key={sel} id={sel} onChanged={() => void load(q, offset)} /> : <p className="rounded-lg border border-dashed border-zinc-300 p-6 text-center text-sm text-zinc-500 dark:border-zinc-700">{t('选择左侧的用户查看详情')}</p>}</div>
      </div>
    </div>
  );
}

/** 用户详情：余额、调整MESH豆、流水 */
function UserPanel({ id, onChanged }: { id: string; onChanged: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    api<Detail>('GET', `/v1/admin/users/${id}`).then(setD, (e) => setErr(e instanceof Error ? e.message : String(e)));
  }, [id]);
  if (err) return <p className="text-sm text-red-600">{err}</p>;
  if (!d) return <p className="text-sm text-zinc-500">{t('加载中…')}</p>;

  const delta = Number(amount);
  const valid = Number.isInteger(delta) && delta !== 0 && Math.abs(delta) <= ADMIN_BEANS_MAX && d.beans.own + delta >= 0 && !!reason.trim();
  const submit = async () => {
    setBusy(true);
    setMsg(null);
    try {
      setD(await api<Detail>('POST', `/v1/admin/users/${id}/beans`, { delta, reason: reason.trim() }));
      setMsg(delta > 0 ? t`已增加 ${delta} 豆` : t`已扣减 ${-delta} 豆`);
      setAmount('');
      setReason('');
      onChanged();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    <div className="space-y-4 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <div>
        <div className="flex flex-wrap items-center gap-2 font-medium">
          {d.account.display_name} <MeshIdBadge id={d.beans.mesh_id} />
        </div>
        <div className="text-xs text-zinc-500">
          {d.account.email} · {t('注册于')} {new Date(d.account.created_at).toLocaleDateString()}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="rounded-md bg-zinc-50 py-2 dark:bg-zinc-900">
          <div className="text-xs text-zinc-500">{t('自有豆')}</div>
          <div className="text-lg font-semibold">{fmtBeans(d.beans.own)}</div>
        </div>
        <div className="rounded-md bg-zinc-50 py-2 dark:bg-zinc-900">
          <div className="text-xs text-zinc-500">{t('本月套餐豆')}</div>
          <div className="text-lg font-semibold">
            {fmtBeans(d.beans.plan.left)}
            <span className="text-xs font-normal text-zinc-500">/{d.beans.plan.monthly}</span>
          </div>
        </div>
        <div className="rounded-md bg-zinc-50 py-2 dark:bg-zinc-900">
          <div className="text-xs text-zinc-500">{t('邀请')}</div>
          <div className="text-lg font-semibold">{d.beans.invite.invited}</div>
        </div>
      </div>

      <PlanEditor d={d} id={id} onSaved={(nd) => (setD(nd), onChanged())} />

      <PasswordReset d={d} id={id} onSaved={setD} />

      <div className="border-t border-zinc-200 pt-3 dark:border-zinc-800">
        <div className="text-sm font-medium">{t('调整自有豆')}</div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {[5, 10, 50, 100, -5, -10].map((n) => (
            <button key={n} className={`${btn} px-2 py-0.5 text-xs`} onClick={() => setAmount(String(n))}>
              {n > 0 ? `+${n}` : n}
            </button>
          ))}
        </div>
        <div className="mt-2 flex gap-2">
          <input value={amount} onChange={(e) => setAmount(e.target.value.trim())} inputMode="numeric" placeholder={t('数量，负数为扣减')} className={`${input} w-32`} />
          <input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder={t('原因（必填，用户可见）')} className={`${input} min-w-0 flex-1`} />
        </div>
        {amount && Number.isInteger(delta) && delta !== 0 ? (
          <p className={`mt-1 text-xs ${d.beans.own + delta < 0 ? 'text-red-600' : 'text-zinc-500'}`}>{t`调整后自有豆：${fmtBeans(d.beans.own + delta)}`}</p>
        ) : null}
        {confirming ? (
          <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
            <span className="min-w-0 flex-1">{delta > 0 ? t`确认给「${d.account.display_name}」增加 ${delta} 豆？` : t`确认从「${d.account.display_name}」扣减 ${-delta} 豆？`}</span>
            <button className="rounded-md bg-amber-600 px-3 py-1 text-white hover:bg-amber-700 disabled:opacity-50" disabled={busy} onClick={() => void submit()}>
              {t('确认')}
            </button>
            <button className={btn} onClick={() => setConfirming(false)}>
              {t('取消')}
            </button>
          </div>
        ) : (
          <button className="mt-2 rounded-md bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700 disabled:opacity-40" disabled={!valid} onClick={() => setConfirming(true)}>
            {t('提交调整')}
          </button>
        )}
        {msg ? <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">{msg}</p> : null}
      </div>

      <div className="border-t border-zinc-200 pt-3 dark:border-zinc-800">
        <div className="text-sm font-medium">{t('MESH豆记录')}</div>
        <ul className="mt-2 max-h-80 divide-y divide-zinc-200 overflow-y-auto text-xs dark:divide-zinc-800">
          {d.ledger.map((e) => (
            <li key={e.id} className="flex items-start gap-2 py-1.5">
              <span className="w-20 shrink-0 text-zinc-500">{new Date(e.created_at).toLocaleDateString()}</span>
              <span className="min-w-0 flex-1">
                {tx(BEAN_REASONS[e.reason] ?? e.reason)}
                {e.note ? <span className="text-zinc-500"> · {e.note}</span> : null}
                {e.bucket === 'plan' ? <span className="text-zinc-400">{t('（套餐豆）')}</span> : null}
                {e.operator ? <span className="block text-zinc-400">{t`操作人：${e.operator}`}</span> : null}
              </span>
              <span className={`shrink-0 font-medium tabular-nums ${e.delta > 0 ? 'text-emerald-700 dark:text-emerald-400' : ''}`}>{e.delta > 0 ? `+${fmtBeans(e.delta)}` : fmtBeans(e.delta)}</span>
            </li>
          ))}
          {!d.ledger.length ? <li className="py-2 text-zinc-500">{t('还没有记录')}</li> : null}
        </ul>
      </div>
    </div>
  );
}

/** 重置密码：留空自动生成临时密码（只显示这一次），或由管理员指定；重置后该用户所有设备需重新登录 */
function PasswordReset({ d, id, onSaved }: { d: Detail; id: string; onSaved: (d: Detail) => void }) {
  const [password, setPassword] = useState('');
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [temp, setTemp] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const tooShort = password.length > 0 && password.length < 8;
  const save = async () => {
    setBusy(true);
    setMsg(null);
    setTemp(null);
    setCopied(false);
    try {
      const r = await api<Detail & { password: string | null }>('POST', `/v1/admin/users/${id}/password`, { password: password || undefined, reason: reason.trim() });
      onSaved(r);
      setTemp(r.password);
      setMsg(r.password ? null : t('密码已重置，请把新密码告诉用户'));
      setPassword('');
      setReason('');
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };
  const copy = () =>
    navigator.clipboard?.writeText(temp ?? '').then(
      () => setCopied(true),
      () => setCopied(false),
    );
  const resets = d.actions.filter((x) => x.kind === 'password_reset');
  return (
    <div className="border-t border-zinc-200 pt-3 dark:border-zinc-800">
      <div className="text-sm font-medium">{t('重置密码')}</div>
      <div className="mt-2 flex flex-wrap gap-2">
        <input value={password} type="text" autoComplete="off" maxLength={200} onChange={(e) => setPassword(e.target.value)} placeholder={t('新密码（留空自动生成）')} className={`${input} w-48`} />
        <input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder={t('原因（必填）')} className={`${input} min-w-0 flex-1`} />
      </div>
      <p className={`mt-1 text-xs ${tooShort ? 'text-red-600' : 'text-zinc-500'}`}>{tooShort ? t('密码至少 8 位') : t('重置后该用户在所有设备上的登录立即失效，需要用新密码重新登录。')}</p>
      {confirming ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
          <span className="min-w-0 flex-1">{t`确认重置「${d.account.display_name}」的密码？`}</span>
          <button className="rounded-md bg-amber-600 px-3 py-1 text-white hover:bg-amber-700 disabled:opacity-50" disabled={busy} onClick={() => void save()}>
            {t('确认')}
          </button>
          <button className={btn} onClick={() => setConfirming(false)}>
            {t('取消')}
          </button>
        </div>
      ) : (
        <button className="mt-2 rounded-md bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700 disabled:opacity-40" disabled={!reason.trim() || tooShort} onClick={() => setConfirming(true)}>
          {t('重置密码')}
        </button>
      )}
      {temp ? (
        <div className="mt-2 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200">
          <div className="text-xs">{t('临时密码（只显示这一次，请转告用户并提醒其登录后修改）：')}</div>
          <div className="mt-1 flex items-center gap-2">
            <code className="rounded bg-white px-2 py-0.5 font-mono text-base select-all dark:bg-zinc-900">{temp}</code>
            <button className={`${btn} px-2 py-0.5 text-xs`} onClick={() => void copy()}>
              {copied ? t('已复制') : t('复制')}
            </button>
          </div>
        </div>
      ) : null}
      {msg ? <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">{msg}</p> : null}
      {resets.length ? (
        <ul className="mt-2 divide-y divide-zinc-200 text-xs dark:divide-zinc-800">
          {resets.map((x) => (
            <li key={x.id} className="flex flex-wrap gap-x-2 py-1">
              <span className="w-20 shrink-0 text-zinc-500">{new Date(x.created_at).toLocaleDateString()}</span>
              <span className="min-w-0 flex-1 text-zinc-500">{x.reason}</span>
              {x.operator ? <span className="text-zinc-400">{t`操作人：${x.operator}`}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** /admin：独立的管理后台页面（不属于 MeshWiki 或 MeshChat），只有管理员可用 */
/** 套餐名：personal 的显示名（FREE / PRO …） */
const planLabel = (tier: string) => PLANS.personal[tier as PlanTier]?.label ?? tier;

/** 修改用户的个人套餐：等级、有效期（30 / 90 / 365 天或长期）、原因；显示修改记录 */
function PlanEditor({ d, id, onSaved }: { d: Detail; id: string; onSaved: (d: Detail) => void }) {
  const tiers = PLAN_TIERS.filter((x) => PLANS.personal[x].available);
  const [tier, setTier] = useState<string>(d.plan.tier === 'free' ? 'pro' : d.plan.tier);
  const [days, setDays] = useState('365');
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const expired = d.plan.set_tier !== d.plan.tier;
  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      onSaved(await api<Detail>('POST', `/v1/admin/users/${id}/plan`, { tier, days: tier === 'free' || days === 'forever' ? null : Number(days), reason: reason.trim() }));
      setMsg(t`已改为 ${planLabel(tier)}`);
      setReason('');
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };
  const until = tier === 'free' || days === 'forever' ? t('长期') : new Date(Date.now() + Number(days) * 86_400_000).toLocaleDateString();
  return (
    <div className="border-t border-zinc-200 pt-3 dark:border-zinc-800">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="text-sm font-medium">{t('套餐')}</span>
        <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${d.plan.tier === 'free' ? 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'}`}>{planLabel(d.plan.tier)}</span>
        <span className="text-xs text-zinc-500">
          {expired ? t`${planLabel(d.plan.set_tier)} 已于 ${new Date(d.plan.expires_at!).toLocaleDateString()} 到期` : d.plan.tier === 'free' ? '' : d.plan.expires_at ? t`到期：${new Date(d.plan.expires_at).toLocaleDateString()}` : t('长期有效')}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <select value={tier} onChange={(e) => setTier(e.target.value)} className={input}>
          {tiers.map((x) => (
            <option key={x} value={x}>
              {PLANS.personal[x].label}
            </option>
          ))}
        </select>
        {tier !== 'free' ? (
          <select value={days} onChange={(e) => setDays(e.target.value)} className={input}>
            <option value="30">{t('30 天')}</option>
            <option value="90">{t('90 天')}</option>
            <option value="365">{t('1 年')}</option>
            <option value="forever">{t('长期')}</option>
          </select>
        ) : null}
        <input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder={t('原因（必填）')} className={`${input} min-w-0 flex-1`} />
      </div>
      <p className="mt-1 text-xs text-zinc-500">{tier === 'free' ? t('改回 FREE 后立即生效；已有数据不删除，只是不能再新增超出 FREE 限额的部分。') : t`从现在起生效，有效期至 ${until}；会覆盖原来的到期时间。`}</p>
      {confirming ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
          <span className="min-w-0 flex-1">{t`确认把「${d.account.display_name}」的套餐改为 ${planLabel(tier)}（${until}）？`}</span>
          <button className="rounded-md bg-amber-600 px-3 py-1 text-white hover:bg-amber-700 disabled:opacity-50" disabled={busy} onClick={() => void save()}>
            {t('确认')}
          </button>
          <button className={btn} onClick={() => setConfirming(false)}>
            {t('取消')}
          </button>
        </div>
      ) : (
        <button className="mt-2 rounded-md bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700 disabled:opacity-40" disabled={!reason.trim()} onClick={() => setConfirming(true)}>
          {t('修改套餐')}
        </button>
      )}
      {msg ? <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">{msg}</p> : null}
      {d.plan.changes.length ? (
        <ul className="mt-2 divide-y divide-zinc-200 text-xs dark:divide-zinc-800">
          {d.plan.changes.map((c) => (
            <li key={c.id} className="flex flex-wrap gap-x-2 py-1">
              <span className="w-20 shrink-0 text-zinc-500">{new Date(c.changed_at).toLocaleDateString()}</span>
              <span>
                {planLabel(c.from_tier)} → {planLabel(c.to_tier)}
                {c.to_tier !== 'free' ? <span className="text-zinc-500"> · {c.expires_at ? t`至 ${new Date(c.expires_at).toLocaleDateString()}` : t('长期')}</span> : null}
              </span>
              <span className="min-w-0 flex-1 text-zinc-500">· {c.reason}</span>
              {c.operator ? <span className="text-zinc-400">{t`操作人：${c.operator}`}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function AdminApp() {
  const { me, reload } = useMe();
  useEffect(() => {
    document.title = t('Mesh 管理后台');
  }, []);
  if (me === undefined) return <p className="p-8 text-sm text-zinc-500">{t('加载中…')}</p>;
  if (me === null) return <Login onDone={() => void reload()} />;
  const link = 'flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800';
  return (
    <div className="min-h-screen bg-white dark:bg-zinc-950">
      <header className="mw-topbar sticky top-0 z-30 flex h-14 items-center gap-3 px-4">
        <span className="text-base font-semibold">{t('Mesh 管理后台')}</span>
        <span className="ml-auto" />
        <a href="/app" className={link}>
          <ProductMark product="wiki" size={16} plain />
          MeshWiki
        </a>
        <a href="/chat" className={link}>
          <ProductMark product="chat" size={16} plain />
          MeshChat
        </a>
        <LangToggle signedIn />
        <AvatarMenu
          me={me}
          base="/app"
          onChanged={() => void reload()}
          onLogout={async () => {
            await api('POST', '/v1/auth/logout').catch(() => {});
            await reload();
          }}
        />
      </header>
      {me.account.is_admin ? (
        <AdminTabs />
      ) : (
        <div className="mx-auto max-w-md px-6 py-16 text-center text-sm text-zinc-600 dark:text-zinc-400">
          <p>{t('需要管理员权限')}</p>
          <a href="/app" className="mt-3 inline-block text-sky-700 hover:underline dark:text-sky-400">
            {t('返回 MeshWiki')}
          </a>
        </div>
      )}
    </div>
  );
}

type PriceVal = { beans: number; uses: number } | null | 'default';

/** 价格与额度：付费功能价格（X 豆换 N 次）、套餐每月赠豆、获取规则、兑换价；改完填原因一起保存 */
export function PricingAdmin() {
  const [v, setV] = useState<AdminPricing | null>(null);
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<AdminPricing>('GET', '/v1/admin/pricing').then(setV, (e) => setMsg({ text: e instanceof Error ? e.message : String(e), error: true }));
  }, []);
  if (!v) return msg ? <p className="text-sm text-red-600">{msg.text}</p> : <p className="text-sm text-zinc-500">{t('加载中…')}</p>;

  const changed = Object.keys(draft).length;
  const set = (key: string, value: unknown, current: unknown) => {
    setMsg(null);
    setDraft((d) => {
      const n = { ...d };
      if (JSON.stringify(value) === JSON.stringify(current)) delete n[key];
      else n[key] = value;
      return n;
    });
  };
  const save = async () => {
    setBusy(true);
    try {
      const r = await api<AdminPricing & { changed: number }>('PUT', '/v1/admin/pricing', { changes: draft, reason: reason.trim() });
      setV(r);
      setDraft({});
      setReason('');
      setMsg({ text: t`已保存 ${r.changed} 项，立即生效` });
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : String(e), error: true });
    } finally {
      setBusy(false);
    }
  };
  const priceText = (p: { beans: number; uses: number } | null, minute = false, page = false) => (p ? (minute ? t`${p.beans} 豆 / ${p.uses} 分钟` : page ? t`${p.beans} 豆 / ${p.uses} 页` : t`${p.beans} 豆 / ${p.uses} 次`) : t('免费'));
  // 每一项的功能与（含未保存修改的）显示值；按功能分组，同一模型用于不同功能时各占一行、分别定价
  const rows = v.prices.map((p) => {
    const item = p.key.slice('price:'.length);
    const d = draft[p.key] as PriceVal | undefined;
    const shown = p.locked ? null : d === undefined ? p.current : d === 'default' ? p.default : d;
    return { ...p, item, feature: priceFeatureOf(item), shown, dirty: d !== undefined };
  });
  const groups = PRICE_FEATURES.map((f) => ({ f, info: featureInfo(f), rows: rows.filter((r) => r.feature === f) })).filter((g) => g.rows.length);
  const unitText = (r: (typeof rows)[number]) => (r.shown && r.shown.beans > 0 && r.shown.uses > 0 ? perUseText(r.shown, r.item, r.unit) : t('免费'));
  const num = 'w-20 rounded-md border border-zinc-300 bg-transparent px-2 py-1 text-sm tabular-nums dark:border-zinc-700';
  const resetBtn = (key: string, overridden: boolean, current: unknown) =>
    overridden && draft[key] !== 'default' ? (
      <button className="text-xs text-sky-700 hover:underline dark:text-sky-400" onClick={() => set(key, 'default', current)}>
        {t('恢复缺省')}
      </button>
    ) : draft[key] === 'default' ? (
      <span className="text-xs text-amber-700 dark:text-amber-400">{t('将恢复缺省')}</span>
    ) : null;

  return (
    <div className="space-y-6">
      <section>
        <h2 className="text-sm font-medium">{t('单价一览')}</h2>
        <p className="mt-0.5 text-xs text-zinc-500">{t('每次使用实际扣的豆数（X 豆 / N 次四舍五入到 0.01 豆）；同一个模型用于不同功能时分别定价。黄色为尚未保存的修改。')}</p>
        <div className="mt-2 overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800">
          <table className="w-full min-w-[560px] text-sm">
            <thead className="bg-zinc-50 text-left text-xs text-zinc-500 dark:bg-zinc-900">
              <tr>
                <th className="px-3 py-2 font-normal">{t('功能')}</th>
                <th className="px-3 py-2 font-normal">{t('模型 / 引擎')}</th>
                <th className="px-3 py-2 text-right font-normal">{t('单价')}</th>
              </tr>
            </thead>
            {groups.map((g) => (
              <tbody key={g.f} className="border-t border-zinc-200 dark:border-zinc-800">
                {g.rows.map((r, i) => (
                  <tr key={r.key}>
                    {i === 0 ? (
                      <td rowSpan={g.rows.length} className="px-3 py-2 align-top">
                        <div className="font-medium">{g.info.name}</div>
                        <div className="text-xs text-zinc-500">
                          {g.info.payer} · {g.info.rule}
                        </div>
                      </td>
                    ) : null}
                    <td className="border-l border-zinc-100 px-3 py-1.5 dark:border-zinc-900">{tx(r.name)}</td>
                    <td className={`px-3 py-1.5 text-right tabular-nums ${r.dirty ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300' : r.shown ? 'text-zinc-800 dark:text-zinc-200' : 'text-zinc-500'}`}>{unitText(r)}</td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      </section>

      <section className="space-y-4">
        <div>
          <h2 className="text-sm font-medium">{t('按功能设置价格（X 豆换 N 次）')}</h2>
          <p className="mt-0.5 text-xs text-zinc-500">{t('缺省值来自服务器配置；这里改过的值优先。用户每次使用按单价（四舍五入到 0.01 豆）直接扣豆，调价后下一次使用即按新价格。')}</p>
        </div>
        {groups.map((g) => (
          <div key={g.f} className="overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800">
            <div className="flex flex-wrap items-baseline gap-x-2 border-b border-zinc-200 bg-zinc-50 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900">
              <span className="text-sm font-medium">{g.info.name}</span>
              <span className="text-xs text-zinc-500">
                {g.info.payer} · {g.info.rule}
              </span>
            </div>
            <table className="w-full min-w-[640px] table-fixed text-sm">
              <colgroup>
                <col className="w-[24%]" />
                <col className="w-[15%]" />
                <col className="w-[37%]" />
                <col className="w-[14%]" />
                <col className="w-[10%]" />
              </colgroup>
              <thead className="text-left text-xs text-zinc-500">
                <tr>
                  <th className="px-3 py-2 font-normal">{g.f === 'chat' || g.f === 'notes' ? t('模型') : g.f === 'search' ? t('服务') : t('引擎')}</th>
                  <th className="px-3 py-2 font-normal">{t('缺省')}</th>
                  <th className="px-3 py-2 font-normal">{t('当前价格')}</th>
                  <th className="px-3 py-2 font-normal">{t('单价')}</th>
                  <th className="px-3 py-2 font-normal" />
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {g.rows.map((p) => {
                  const minute = g.f === 'meeting';
                  const shown = p.shown;
                  const free = shown === null;
                  return (
                    <tr key={p.key}>
                      <td className="px-3 py-2">
                        <div>{tx(p.name)}</div>
                        {p.model ? <div className="text-xs text-zinc-500">{p.model}</div> : null}
                      </td>
                      <td className="px-3 py-2 text-xs text-zinc-500">{priceText(p.default, minute, p.unit === 'page')}</td>
                      <td className="px-3 py-2">
                        {p.locked ? (
                          <span className="text-xs text-zinc-500">
                            {t('免费')}（{tx(p.locked)}）
                          </span>
                        ) : (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <label className="flex items-center gap-1 text-xs">
                              <input type="checkbox" checked={free} onChange={(e) => set(p.key, e.target.checked ? null : (p.default ?? { beans: 1, uses: 10 }), p.current)} />
                              {t('免费')}
                            </label>
                            {!free ? (
                              <>
                                <input type="number" min={1} className={num} value={shown.beans} onChange={(e) => set(p.key, { beans: Number(e.target.value), uses: shown.uses }, p.current)} />
                                <span className="text-xs text-zinc-500">{t('豆换')}</span>
                                <input type="number" min={1} className={num} value={shown.uses} onChange={(e) => set(p.key, { beans: shown.beans, uses: Number(e.target.value) }, p.current)} />
                                <span className="text-xs text-zinc-500">{minute ? t('分钟') : p.unit === 'page' ? t('页') : t('次')}</span>
                              </>
                            ) : null}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-xs text-zinc-600 tabular-nums dark:text-zinc-400">{unitText(p)}</td>
                      <td className="px-3 py-2 text-right">{resetBtn(p.key, p.overridden, p.current)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ))}
      </section>

      <FreeMatrix v={v} draft={draft} set={set} resetBtn={resetBtn} />
      <MediaOrder v={v} draft={draft} set={set} />

      <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-4">
        {(
          [
            [t('套餐每月赠豆'), v.plans, t('当月有效，先于自有豆扣')],
            [t('获取规则'), v.rules, t('注册礼与邀请奖励；会议听写免费分钟为没单独设置的引擎的缺省值')],
            [t('会议听写每天免费（分钟，按引擎）'), v.meeting_free ?? [], t('每个引擎各算各的；0 为没有免费额度')],
            [t('永久权益兑换价（豆）'), v.shop, t('如群聊槽位 +1')],
          ] as const
        ).map(([title, rows, hint]) => (
          <section key={title}>
            <h2 className="text-sm font-medium">{title}</h2>
            <p className="mt-0.5 text-xs text-zinc-500">{hint}</p>
            <div className="mt-2 space-y-2 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
              {rows.map((r) => {
                const d = draft[r.key];
                const shown = d === undefined ? r.current : d === 'default' ? r.default : (d as number);
                return (
                  <div key={r.key} className="flex items-center gap-2 text-sm">
                    <span className="min-w-0 flex-1 truncate" title={tx(r.name)}>
                      {tx(r.name)}
                      {'available' in r && !r.available ? <span className="ml-1 text-xs text-zinc-400">{t('（未开放）')}</span> : null}
                    </span>
                    <input type="number" min={0} className={num} value={shown} onChange={(e) => set(r.key, Number(e.target.value), r.current)} />
                    <span className="w-16 text-right">{resetBtn(r.key, r.overridden, r.current) ?? <span className="text-xs text-zinc-400">{t`缺省 ${r.default}`}</span>}</span>
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>

      <section className="sticky bottom-0 -mx-1 flex flex-wrap items-center gap-2 border-t border-zinc-200 bg-white/95 px-1 py-3 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/95">
        <span className="text-sm text-zinc-600 dark:text-zinc-400">{changed ? t`有 ${changed} 项修改` : t('没有修改')}</span>
        <input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder={t('修改原因（必填）')} className="min-w-0 flex-1 rounded-md border border-zinc-300 bg-transparent px-3 py-1.5 text-sm dark:border-zinc-700" />
        <button className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-900" disabled={!changed || busy} onClick={() => setDraft({})}>
          {t('放弃修改')}
        </button>
        <button className="rounded-md bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700 disabled:opacity-40" disabled={!changed || !reason.trim() || busy} onClick={() => void save()}>
          {t('保存并生效')}
        </button>
        {msg ? <span className={`w-full text-xs ${msg.error ? 'text-red-600' : 'text-emerald-700 dark:text-emerald-400'}`}>{msg.text}</span> : null}
      </section>

      <section>
        <h2 className="text-sm font-medium">{t('修改记录')}</h2>
        <ul className="mt-2 max-h-72 divide-y divide-zinc-200 overflow-y-auto rounded-lg border border-zinc-200 text-xs dark:divide-zinc-800 dark:border-zinc-800">
          {v.log.map((l) => (
            <li key={l.id} className="flex flex-wrap gap-x-3 gap-y-0.5 px-3 py-2">
              <span className="text-zinc-500">{new Date(l.changed_at).toLocaleString()}</span>
              <span className="font-mono">{l.key}</span>
              <span>
                {fmtVal(l.from, l.key)} → {fmtVal(l.to, l.key)}
              </span>
              <span className="text-zinc-500">{l.reason}</span>
              <span className="ml-auto text-zinc-400">{l.operator}</span>
            </li>
          ))}
          {!v.log.length ? <li className="px-3 py-2 text-zinc-500">{t('还没有记录')}</li> : null}
        </ul>
      </section>
    </div>
  );
}

/** 修改记录里的值：缺省 / 免费 / X 豆 / N 次 / 不限 / 引擎顺序 / 停用 / 数字 */
function fmtVal(v: unknown, key: string): string {
  if (v === null || v === undefined || v === 'default') return t('缺省');
  if (Array.isArray(v)) return v.join(' → ');
  if (typeof v === 'boolean') return v ? t('停用') : t('启用');
  if (typeof v === 'object' && (v as { unlimited?: boolean }).unlimited) return t('不限');
  if (typeof v === 'object') {
    const o = v as { free?: boolean; beans?: number; uses?: number };
    return o.free ? t('免费') : perMinuteItem(key.slice('price:'.length)) ? t`${o.beans} 豆 / ${o.uses} 分钟` : t`${o.beans} 豆 / ${o.uses} 次`;
  }
  return String(v);
}

type AdminTab = 'users' | 'stats' | 'pricing' | 'models' | 'prompts' | 'roles';
const TAB_HASH: Record<AdminTab, string> = { users: '', stats: '#stats', pricing: '#pricing', models: '#models', prompts: '#prompts', roles: '#roles' };

/** 后台的页面：用户管理、数据与运行、价格与额度（# 后为当前页） */
function AdminTabs() {
  const [tab, setTab] = useState<AdminTab>(() => (location.hash === '#pricing' ? 'pricing' : location.hash === '#stats' ? 'stats' : location.hash === '#roles' ? 'roles' : location.hash === '#models' ? 'models' : location.hash === '#prompts' ? 'prompts' : 'users'));
  const go = (k: AdminTab) => {
    history.replaceState(null, '', `/admin${TAB_HASH[k]}`);
    setTab(k);
  };
  const cls = (on: boolean) => `border-b-2 px-3 py-2 text-sm ${on ? 'border-sky-600 font-medium text-sky-700 dark:border-sky-400 dark:text-sky-300' : 'border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'}`;
  return (
    <>
      <div className="mx-auto flex max-w-6xl gap-1 overflow-x-auto border-b border-zinc-200 px-6 pt-3 dark:border-zinc-800">
        <button className={cls(tab === 'users')} onClick={() => go('users')}>
          {t('用户管理')}
        </button>
        <button className={cls(tab === 'stats')} onClick={() => go('stats')}>
          {t('数据与运行')}
        </button>
        <button className={cls(tab === 'pricing')} onClick={() => go('pricing')}>
          {t('价格与额度')}
        </button>
        <button className={cls(tab === 'models')} onClick={() => go('models')}>
          {t('模型组合')}
        </button>
        <button className={cls(tab === 'prompts')} onClick={() => go('prompts')}>
          {t('AI 提示词')}
        </button>
        <button className={cls(tab === 'roles')} onClick={() => go('roles')}>
          {t('AI 角色')}
        </button>
      </div>
      {tab === 'users' ? (
        <AdminPage />
      ) : tab === 'stats' ? (
        <StatsAdmin />
      ) : tab === 'models' ? (
        <div className="mx-auto max-w-5xl px-6 py-6">
          <h1 className="text-xl font-semibold">{t('模型组合')}</h1>
          <p className="mt-1 mb-4 text-xs text-zinc-500">
            {t('每档套餐用哪些平台模型：对话缺省与备用、重活、识图、会议校对，以及群主可选的范围。缺省值在服务器的 meshwiki.models.json，这里改过的以这里为准；保存后立即生效，每次修改都记录原因和操作人。')}
          </p>
          <ModelsAdmin />
        </div>
      ) : tab === 'prompts' ? (
        <div className="mx-auto max-w-5xl px-6 py-6">
          <h1 className="text-xl font-semibold">{t('AI 提示词')}</h1>
          <p className="mt-1 mb-4 text-xs text-zinc-500">
            {t('AI 创作用到的提示词模板：PPT 的两步（提纲、排版）与配图，以及告诉对话模型何时调用各生成工具的说明。{变量} 会换成运行时的内容；标“必需”的变量不能删。保存后立即生效，每次修改都记录原因和操作人。')}
          </p>
          <PromptsAdmin />
        </div>
      ) : tab === 'roles' ? (
        <div className="mx-auto max-w-6xl px-6 py-6">
          <h1 className="text-xl font-semibold">{t('AI 角色')}</h1>
          <p className="mt-1 mb-4 text-xs text-zinc-500">{t('管理 MeshChat 的系统 AI 角色：群主可在群里开启它们，用户可以定制。保存后立即生效，每次修改都记录原因和操作人。')}</p>
          <RolesAdmin />
        </div>
      ) : (
        <div className="mx-auto max-w-5xl px-6 py-6">
          <h1 className="text-xl font-semibold">{t('价格与额度')}</h1>
          <p className="mt-1 mb-4 text-xs text-zinc-500">{t('调整 1 MESH豆能换多少服务、每月赠送多少、邀请奖励多少。保存后立即生效，每次修改都记录原因和操作人。')}</p>
          <PricingAdmin />
        </div>
      )}
    </>
  );
}

type PricingDraft = { v: AdminPricing; draft: Record<string, unknown>; set: (key: string, value: unknown, current: unknown) => void };

/** 免费额度矩阵：项目 × 套餐（个人 / 企业的 FREE、PRO）；数字或“不限”（AI 创作体验不能不限） */
function FreeMatrix({ v, draft, set, resetBtn }: PricingDraft & { resetBtn: (key: string, overridden: boolean, current: unknown) => React.ReactNode }) {
  const rows = v.free ?? [];
  if (!rows.length) return null;
  const cols = [...new Map(rows.map((r) => [`${r.scope}.${r.tier}`, { scope: r.scope, tier: r.tier }])).values()];
  const items = [...new Set(rows.map((r) => r.item))];
  const cell = (item: string, c: { scope: string; tier: string }) => rows.find((r) => r.item === item && r.scope === c.scope && r.tier === c.tier)!;
  const num = 'w-20 rounded-md border border-zinc-300 bg-transparent px-2 py-1 text-sm tabular-nums dark:border-zinc-700';
  return (
    <section>
      <h2 className="text-sm font-medium">{t('免费额度（按套餐）')}</h2>
      <p className="mt-0.5 text-xs text-zinc-500">{t('每月的免费量：AI 回复、纪要、语音转写按群主或组织的套餐计（只针对免费模型）；AI 创作体验按发起人计，组织群取组织与个人中较多的；体验规格（视频秒数、PPT 页数）在“获取规则”里。扣费顺序：免费额度 → 套餐赠豆 → 自有豆。')}</p>
      <div className="mt-2 overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="bg-zinc-50 text-left text-xs text-zinc-500 dark:bg-zinc-900">
            <tr>
              <th className="px-3 py-2 font-normal">{t('项目')}</th>
              {cols.map((c) => (
                <th key={`${c.scope}.${c.tier}`} className="px-3 py-2 font-normal">
                  {PLANS[c.scope as PlanScope][c.tier as PlanTier]?.label ?? c.tier}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {items.map((item) => (
              <tr key={item}>
                <td className="px-3 py-2">{tx(cell(item, cols[0]!).name)}</td>
                {cols.map((c) => {
                  const r = cell(item, c);
                  const d = draft[r.key];
                  const shown = d === undefined ? r.current : d === 'default' ? r.default : (d as number | null);
                  const media = item.startsWith('media:');
                  return (
                    <td key={r.key} className={`px-3 py-2 ${d !== undefined ? 'bg-amber-50 dark:bg-amber-950/30' : ''}`}>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {shown === null ? (
                          <span className="text-xs text-zinc-500">{t('不限')}</span>
                        ) : (
                          <input type="number" min={0} className={num} value={shown} onChange={(e) => set(r.key, Number(e.target.value), r.current)} />
                        )}
                        {!media ? (
                          <label className="flex items-center gap-1 text-xs text-zinc-500">
                            <input type="checkbox" checked={shown === null} onChange={(e) => set(r.key, e.target.checked ? null : (r.default ?? 0), r.current)} />
                            {t('不限')}
                          </label>
                        ) : null}
                        {resetBtn(r.key, r.overridden, r.current)}
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** AI 创作的引擎顺序（第一个为缺省，失败时依次换下一个）与停用 */
function MediaOrder({ v, draft, set }: PricingDraft) {
  const groups = v.media_order ?? [];
  if (!groups.length) return null;
  const toolName = (tool: string) => (tool === 'image' ? t('生成图片 / 改图 / PPT 配图') : tool === 'video' ? t('生成视频') : t('生成音乐'));
  const unitWord = (u: string) => (u === 'second' ? t('秒') : u === 'song' ? t('首') : u === 'clip' ? t('段') : t('张'));
  return (
    <section>
      <h2 className="text-sm font-medium">{t('AI 创作引擎顺序')}</h2>
      <p className="mt-0.5 text-xs text-zinc-500">{t('排在前面的先用；失败或限流时换下一个，按实际使用的引擎计费。用户可以在“我的MESH豆”里为每类功能选首选引擎；停用的引擎任何人都不会用到。')}</p>
      <div className="mt-2 grid gap-3 md:grid-cols-3">
        {groups.map((g) => {
          const key = `order:media:${g.tool}`;
          const cur = g.engines.map((e) => e.id);
          const order = (Array.isArray(draft[key]) ? (draft[key] as string[]) : draft[key] === 'default' ? cur : cur).map((id) => g.engines.find((e) => e.id === id)!).filter(Boolean);
          const move = (i: number, d: number) => {
            const ids = order.map((e) => e.id);
            const j = i + d;
            if (j < 0 || j >= ids.length) return;
            [ids[i], ids[j]] = [ids[j]!, ids[i]!];
            set(key, ids, cur);
          };
          return (
            <div key={g.tool} className={`rounded-lg border p-3 ${draft[key] !== undefined ? 'border-amber-300 dark:border-amber-800' : 'border-zinc-200 dark:border-zinc-800'}`}>
              <div className="text-sm font-medium">{toolName(g.tool)}</div>
              <ol className="mt-2 space-y-1.5">
                {order.map((e, i) => {
                  const offKey = `off:media:${e.id}`;
                  const off = draft[offKey] === undefined ? e.off : draft[offKey] === true;
                  return (
                    <li key={e.id} className={`flex items-center gap-2 text-sm ${off ? 'opacity-50' : ''}`}>
                      <span className="w-4 text-xs text-zinc-400">{i + 1}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">
                          {e.name}
                          {e.variant ? <span className="text-xs text-zinc-400">{e.variant === 'clip' ? t('（片段）') : t('（歌曲）')}</span> : null}
                        </span>
                        <span className="block text-xs text-zinc-500">
                          {e.price ? t`${fmtBeans(perUseCents(e.price) / 100)} 豆 / ${unitWord(e.unit)}` : t('免费')} · {e.model}
                        </span>
                      </span>
                      <button className="rounded px-1 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t('上移')}>
                        ↑
                      </button>
                      <button className="rounded px-1 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800" disabled={i === order.length - 1} onClick={() => move(i, 1)} aria-label={t('下移')}>
                        ↓
                      </button>
                      <label className="flex items-center gap-1 text-xs text-zinc-500">
                        <input type="checkbox" checked={off} onChange={(ev) => set(offKey, ev.target.checked, e.off)} />
                        {t('停用')}
                      </label>
                    </li>
                  );
                })}
              </ol>
            </div>
          );
        })}
      </div>
    </section>
  );
}
