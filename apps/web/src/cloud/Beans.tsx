import { useCallback, useEffect, useState } from 'react';
import { t, tx } from '../i18n';
import { Qr } from './Qr';
import { BEAN_REASONS, CONFIRM_BEANS_CHOICES, fmtBeans, meshIdTier, perMinuteItem, personalInvitePath, perUseCents, priceFeatureOf, TTS_CHARS_PER_USE, type BeanPrice, type PriceFeature, type BeanPriceNotice, type BeansSummary } from '@meshwiki/schema';
import { api } from './api';

/** Mesh ID 徽标：靓号金色、镇站号渐变 */
export function MeshIdBadge({ id, className = '' }: { id: number | null | undefined; className?: string }) {
  if (!id) return null;
  const tier = meshIdTier(id);
  const style =
    tier === 'vvip'
      ? 'border-amber-600 bg-gradient-to-r from-amber-500 to-rose-500 text-white'
      : tier === 'vip'
        ? 'border-amber-500 bg-amber-500 text-white'
        : 'border-zinc-300 text-zinc-600 dark:border-zinc-700 dark:text-zinc-400';
  return (
    <span className={`inline-block rounded border px-1.5 font-mono text-[11px] leading-4 whitespace-nowrap ${style} ${className}`} title={t('Mesh ID（数字身份编号）')}>
      {tier === 'vvip' ? '👑 ' : tier === 'vip' ? '★ ' : ''}Mesh ID {id}
    </span>
  );
}

const box = 'rounded-lg border border-zinc-200 p-4 dark:border-zinc-800';

/** 每次的单价（两位小数）；会议听写按分钟 */
export const perUseText = (p: BeanPrice, item?: string | null, unit?: string) => {
  const b = fmtBeans(perUseCents(p) / 100);
  if (perMinuteItem(item)) return t`${b} 豆/分钟`;
  if (unit === 'image') return t`${b} 豆/张`;
  if (unit === 'second') return t`${b} 豆/秒`;
  if (unit === 'song') return t`${b} 豆/首`;
  if (unit === 'clip') return t`${b} 豆/段`;
  if (unit === 'page') return t`${b} 豆/页`;
  return t`${b} 豆/次`;
};
/** 价格的原始写法：X 豆 / N 次（分钟、张、秒、首、段） */
const rawPrice = (p: BeanPrice, item: string, unit?: string) =>
  perMinuteItem(item)
    ? t`即 ${p.beans} 豆 / ${p.uses} 分钟`
    : unit === 'image'
      ? t`即 ${p.beans} 豆 / ${p.uses} 张`
      : unit === 'second'
        ? t`即 ${p.beans} 豆 / ${p.uses} 秒`
        : unit === 'song'
          ? t`即 ${p.beans} 豆 / ${p.uses} 首`
          : unit === 'clip'
            ? t`即 ${p.beans} 豆 / ${p.uses} 段`
            : unit === 'page'
              ? t`即 ${p.beans} 豆 / ${p.uses} 页`
              : t`即 ${p.beans} 豆 / ${p.uses} 次`;
/** 付费功能的名称、计次方式与付费人（价格表、管理后台共用） */
export function featureInfo(f: PriceFeature): { name: string; rule: string; payer: string } {
  switch (f) {
    case 'chat':
      return { name: t('AI 对话'), rule: t('每次回复算 1 次'), payer: t('@AI 的人付') };
    case 'notes':
      return { name: t('纪要'), rule: t('每份纪要算 1 次'), payer: t('生成纪要的人付') };
    case 'search':
      return { name: t('联网搜索'), rule: t('每次搜索算 1 次'), payer: t('群主付') };
    case 'tts':
      return { name: t('AI 朗读'), rule: t`每条消息每 ${TTS_CHARS_PER_USE} 字算 1 次`, payer: t('听的人付') };
    case 'meeting':
      return { name: t('会议听写'), rule: t('按分钟计，每天先用免费分钟'), payer: t('开启听写的人付') };
    case 'media':
      return { name: t('AI 创作'), rule: t('图片按张、视频按秒、音乐按首或段计；PPT 按页计，页数多时封面和结尾页配图，按图片单价另计'), payer: t('发起的人付') };
  }
}
/** 价格表上项目的类别 */
const itemKind = (item: string) => featureInfo(priceFeatureOf(item)).name;

/** 调价公告里的值：每次单价 / 免费 / 豆数 / 次数 */
function noticeValue(n: BeanPriceNotice, v: BeanPriceNotice['from']): string {
  if (n.kind === 'price') return v && typeof v === 'object' ? perUseText(v as BeanPrice, n.item) : t('免费');
  if (n.kind === 'plan') return t`${Number(v)} 豆/月`;
  if (n.kind === 'shop') return t`${Number(v)} 豆`;
  return String(v ?? 0);
}
function noticeName(n: BeanPriceNotice): string {
  if (n.kind === 'plan') return t`${n.name} 套餐每月赠豆`;
  if (n.kind === 'shop') return t`${tx(n.name)}（兑换价）`;
  return tx(n.name);
}

/** 近期调价 */
function PriceNotices({ s }: { s: BeansSummary }) {
  if (!s.notices.length) return null;
  return (
    <section>
      <h2 className="text-sm font-medium">{t('近期调价')}</h2>
      <ul className="mt-2 divide-y divide-zinc-200 rounded-lg border border-amber-300 bg-amber-50/50 text-sm dark:divide-zinc-800 dark:border-amber-900/60 dark:bg-amber-950/20">
        {s.notices.map((n) => {
          return (
            <li key={n.key} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2">
              <span className="font-medium">{noticeName(n)}</span>
              <span className="tabular-nums">
                <span className="text-zinc-500 line-through">{noticeValue(n, n.from)}</span>
                {' → '}
                <span className={n.worse ? 'text-amber-700 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-400'}>{noticeValue(n, n.to)}</span>
              </span>
              <span className="text-xs text-zinc-500">{new Date(n.changed_at).toLocaleDateString()}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** 我的邀请链接：二维码 + 链接 + 复制（好友扫码或打开链接注册即算你邀请的） */
function InviteLink({ meshId }: { meshId: number }) {
  const url = `${location.origin}${personalInvitePath(meshId)}`;
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* 剪贴板不可用：链接文字可直接选中复制 */
    }
  };
  return (
    <div className="mt-3 flex flex-wrap items-center gap-4 border-t border-zinc-200 pt-3 dark:border-zinc-800">
      <div className="shrink-0 rounded-md border border-zinc-200 bg-white p-1 dark:border-zinc-700">
        <Qr text={url} size={128} label={t('邀请二维码')} />
      </div>
      <div className="min-w-0 flex-1 basis-56 space-y-2">
        <div className="text-xs text-zinc-500">{t('我的邀请链接（好友扫码或打开链接注册即可）')}</div>
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded bg-zinc-100 px-2 py-1.5 text-xs select-all dark:bg-zinc-900">{url}</code>
          <button onClick={() => void copy()} className="shrink-0 rounded-md border border-zinc-300 px-3 py-1.5 text-xs hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-800">
            {copied ? t('已复制') : t('复制')}
          </button>
        </div>
        <p className="text-xs text-zinc-500">{t('在 MeshChat 群里生成的群邀请链接同样有效：好友入群后注册，也算你邀请的。')}</p>
      </div>
    </div>
  );
}

/** MESH豆页：#/beans——余额、邀请、次数包、价格与兑换、流水 */
export function BeansPage() {
  const [s, setS] = useState<BeansSummary | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(() => api<BeansSummary>('GET', '/v1/beans').then(setS, (e) => setErr(e instanceof Error ? e.message : String(e))), []);
  useEffect(() => {
    void load();
  }, [load]);
  if (err) return <p className="px-6 py-8 text-sm text-red-600">{err}</p>;
  if (!s) return <p className="px-6 py-8 text-sm text-zinc-500">{t('加载中…')}</p>;
  const total = s.own + s.plan.left;
  const nameOf = (item: string | null) => (item ? (s.prices.find((p) => p.item === item)?.name ?? tx(s.shop.find((x) => x.item === item)?.name ?? item)) : '');

  return (
    <div className="mx-auto max-w-3xl space-y-8 px-6 py-6">
      <section>
        <h2 className="text-sm font-medium">{t('邀请好友得豆')}</h2>
        <div className={`${box} mt-2 text-sm`}>
          <ul className="space-y-1 text-zinc-700 dark:text-zinc-300">
            <li>{t`· 好友通过你的邀请链接完成注册：+${s.rules.inviteSignup} 豆`}</li>
            <li>{t`· 该好友第一次 @AI 并得到回复：再 +${s.rules.inviteFirstAi} 豆`}</li>
            <li className="text-xs text-zinc-500">{t`每天最多获得 ${s.rules.inviteRewardsPerDay} 次邀请奖励；新用户注册即送 ${s.rules.signup} 豆。`}</li>
          </ul>
          {s.mesh_id ? <InviteLink meshId={s.mesh_id} /> : null}
          <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 border-t border-zinc-200 pt-3 text-xs text-zinc-500 dark:border-zinc-800">
            <span>{t`已邀请 ${s.invite.invited} 人`}</span>
            <span>{t`已 @AI ${s.invite.activated} 人`}</span>
            <span>{t`今日奖励 ${s.invite.today} / ${s.invite.per_day} 次`}</span>
          </div>
        </div>
      </section>

      <section>
        <h1 className="flex flex-wrap items-center gap-2 text-xl font-semibold">
          {t('MESH豆')} <MeshIdBadge id={s.mesh_id} />
        </h1>
        <p className="mt-1 text-xs text-zinc-500">{t('平台内的算力与权益积分：日常群聊、缺省模型和本机声音免费；付费模型、AI 声音等按“X 豆 / N 次”使用，谁使用谁付。')}</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <div className={box}>
            <div className="text-xs text-zinc-500">{t('可用')}</div>
            <div className="mt-1 text-3xl font-semibold text-amber-600 dark:text-amber-400">
              <span aria-hidden>🫘 </span>
              {fmtBeans(total)}
            </div>
          </div>
          <div className={box}>
            <div className="text-xs text-zinc-500">{t('自有豆（长期有效）')}</div>
            <div className="mt-1 text-2xl font-semibold">{fmtBeans(s.own)}</div>
          </div>
          <div className={box}>
            <div className="text-xs text-zinc-500">{t('本月套餐豆（当月有效，先扣）')}</div>
            <div className="mt-1 text-2xl font-semibold">
              {fmtBeans(s.plan.left)}
              <span className="text-sm font-normal text-zinc-500"> / {s.plan.monthly}</span>
            </div>
            {!s.plan.monthly ? (
              <a href="#/plan" className="text-xs text-sky-700 hover:underline dark:text-sky-400">
                {t('PRO 套餐每月赠豆 →')}
              </a>
            ) : null}
          </div>
        </div>
      </section>

      <FreeUsage s={s} />

      <PriceNotices s={s} />

      <section>
        <h2 className="text-sm font-medium">{t('付费功能价格')}</h2>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[420px] text-sm">
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {s.prices.map((p) => (
                <tr key={p.item}>
                  <td className="py-2">
                    {tx(p.name)}
                    <span className="ml-2 text-xs text-zinc-400">{itemKind(p.item)}</span>
                  </td>
                  <td className="py-2 text-amber-700 dark:text-amber-400">{perUseText(p.price, p.item, p.unit)}</td>
                  <td className="py-2 text-right text-xs text-zinc-500">{rawPrice(p.price, p.item, p.unit)}</td>
                </tr>
              ))}
              {!s.prices.length ? (
                <tr>
                  <td className="py-2 text-xs text-zinc-500">{t('服务器暂未提供付费模型或 AI 声音。')}</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <p className="mt-1 text-xs text-zinc-500">{t('每次使用按单价直接扣豆（精确到 0.01 豆），先扣本月套餐豆；余额不够一次时改用免费方案并提示；调用失败的不收费。')}</p>
        <ConfirmSetting value={s.confirm_beans} onChange={(v) => setS({ ...s, confirm_beans: v })} />
        <MediaPrefsSetting s={s} onChange={(p) => setS({ ...s, media_prefs: p })} />
      </section>

      <section>
        <h2 className="text-sm font-medium">{t('兑换永久权益')}</h2>
        <div className="mt-2 space-y-2">
          {s.shop.map((x) => (
            <div key={x.item} className={`${box} flex items-center gap-3 py-3`}>
              <span className="min-w-0 flex-1 text-sm">
                {tx(x.name)}
                {x.item === 'chat_group_slot' && s.extra_chat_groups ? <span className="ml-2 text-xs text-zinc-500">{t`已兑换 ${s.extra_chat_groups} 个`}</span> : null}
              </span>
              <span className="text-sm text-amber-700 dark:text-amber-400">{t`${x.beans} 豆`}</span>
              <button
                disabled={!x.available || total < x.beans}
                onClick={async () => {
                  setMsg(null);
                  try {
                    setS(await api<BeansSummary>('POST', '/v1/beans/buy', { item: x.item }));
                    setMsg(t('兑换成功'));
                  } catch (e) {
                    setMsg(e instanceof Error ? e.message : String(e));
                  }
                }}
                className="rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-900"
              >
                {x.available ? t('兑换') : t('即将推出')}
              </button>
            </div>
          ))}
        </div>
        {msg ? <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">{msg}</p> : null}
      </section>

      <section>
        <h2 className="text-sm font-medium">{t('最近记录')}</h2>
        {!s.ledger.length ? <p className="mt-2 text-sm text-zinc-500">{t('还没有记录')}</p> : null}
        <ul className="mt-2 divide-y divide-zinc-200 rounded-lg border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
          {s.ledger.map((e) => (
            <li key={e.id} className="flex items-center gap-3 px-4 py-2">
              <span className="w-24 shrink-0 text-xs text-zinc-500">{new Date(e.created_at).toLocaleDateString()}</span>
              <span className="min-w-0 flex-1 truncate">
                {tx(BEAN_REASONS[e.reason] ?? e.reason)}
                {e.note || e.item ? <span className="ml-1 text-xs text-zinc-500">· {e.note ?? nameOf(e.item)}</span> : null}
                {e.wallet === 'org' ? <span className="ml-1 text-xs text-zinc-400">{t('（组织）')}</span> : e.bucket === 'plan' ? <span className="ml-1 text-xs text-zinc-400">{t('（套餐豆）')}</span> : null}
              </span>
              <span className={`shrink-0 font-medium tabular-nums ${e.delta > 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-zinc-700 dark:text-zinc-300'}`}>
                {e.delta > 0 ? `+${fmtBeans(e.delta)}` : fmtBeans(e.delta)}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/** AI 生成前确认的阈值：单次预计费用达到它时，群里先出确认卡片 */
function ConfirmSetting({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [saving, setSaving] = useState(false);
  const choices: number[] = CONFIRM_BEANS_CHOICES.includes(value as (typeof CONFIRM_BEANS_CHOICES)[number]) ? [...CONFIRM_BEANS_CHOICES] : [...CONFIRM_BEANS_CHOICES, value].sort((a, b) => a - b);
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md bg-zinc-50 px-3 py-2 text-sm dark:bg-zinc-900">
      <span className="min-w-0 flex-1">
        {t('AI 生成前确认')}
        <span className="block text-xs text-zinc-500">{t('在 MeshChat 里请 AI 生成图片、视频、音乐或 PPT 时，单次预计花费达到这个数，先确认再生成')}</span>
      </span>
      <select
        value={value}
        disabled={saving}
        onChange={async (e) => {
          const v = Number(e.target.value);
          setSaving(true);
          try {
            await api('PUT', '/v1/me', { confirm_beans: v });
            onChange(v);
          } finally {
            setSaving(false);
          }
        }}
        className="rounded-md border border-zinc-300 bg-transparent px-2 py-1 text-sm dark:border-zinc-700"
      >
        {choices.map((c) => (
          <option key={c} value={c}>
            {c === 0 ? t('不提醒') : t`达到 ${fmtBeans(c)} 豆时`}
          </option>
        ))}
      </select>
    </div>
  );
}

/** 本月的免费额度：每项已用 / 总数（不限的写“不限”），用完的标出 */
function FreeUsage({ s }: { s: BeansSummary }) {
  const list = (s.free_usage ?? []).filter((x) => x.max !== 0);
  if (!list.length) return null;
  return (
    <section>
      <h2 className="text-sm font-medium">{t('本月免费额度')}</h2>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {list.map((x) => {
          const left = x.max === null ? null : Math.max(0, x.max - x.used);
          return (
            <div key={x.item} className="flex items-center justify-between rounded-md bg-zinc-50 px-3 py-2 text-sm dark:bg-zinc-900">
              <span>{tx(x.name)}</span>
              <span className={`tabular-nums ${left === 0 ? 'text-zinc-400' : 'text-emerald-700 dark:text-emerald-400'}`}>{x.max === null ? t`已用 ${x.used} · 不限` : t`剩 ${left} / ${x.max}`}</span>
            </div>
          );
        })}
      </div>
      <p className="mt-1 text-xs text-zinc-500">{t('每月 1 日（UTC）重新计算。AI 回复、纪要、语音转写为你建的群用量；AI 创作体验为你发起的次数，用完后升级 PRO 可继续。')}</p>
    </section>
  );
}

/** AI 创作偏好：每类功能选首选引擎（显示单价）；首选失败时按平台顺序换下一个 */
function MediaPrefsSetting({ s, onChange }: { s: BeansSummary; onChange: (p: NonNullable<BeansSummary['media_prefs']>) => void }) {
  const [saving, setSaving] = useState(false);
  const prefs = s.media_prefs ?? {};
  const tools = (['image', 'video', 'music'] as const).map((tool) => ({ tool, engines: s.prices.filter((p) => p.tool === tool) })).filter((g) => g.engines.length > 1);
  if (!tools.length) return null;
  const name = (tool: string) => (tool === 'image' ? t('图片 / 改图 / PPT 配图') : tool === 'video' ? t('视频') : t('音乐'));
  return (
    <div className="mt-3 rounded-md bg-zinc-50 px-3 py-2 text-sm dark:bg-zinc-900">
      <div>{t('AI 创作偏好')}</div>
      <div className="text-xs text-zinc-500">{t('为每类功能选首选引擎；不选时按平台推荐的顺序。首选失败时自动换下一个，按实际使用的引擎扣豆。')}</div>
      <div className="mt-2 space-y-1.5">
        {tools.map((g) => (
          <label key={g.tool} className="flex flex-wrap items-center gap-2">
            <span className="w-32 shrink-0 text-xs text-zinc-600 dark:text-zinc-400">{name(g.tool)}</span>
            <select
              value={prefs[g.tool] ?? ''}
              disabled={saving}
              onChange={async (e) => {
                const next = { ...prefs, [g.tool]: e.target.value || undefined };
                if (!e.target.value) delete next[g.tool];
                setSaving(true);
                try {
                  await api('PUT', '/v1/me', { media_prefs: next });
                  onChange(next);
                } finally {
                  setSaving(false);
                }
              }}
              className="min-w-0 flex-1 rounded-md border border-zinc-300 bg-transparent px-2 py-1 text-sm dark:border-zinc-700"
            >
              <option value="">{t`自动（平台推荐：${tx(g.engines[0]!.name.split(' · ').at(-1)!)}）`}</option>
              {g.engines.map((p) => (
                <option key={p.item} value={p.item.slice('media:'.length)}>
                  {p.name.split(' · ').at(-1)}
                  {p.variant === 'clip' ? t('（片段）') : p.variant === 'song' ? t('（歌曲）') : ''} · {perUseText(p.price, p.item, p.unit)}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
    </div>
  );
}
