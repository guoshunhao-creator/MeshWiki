import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { t, tx } from '../i18n';
import {
  BEAN_REASONS,
  LIMIT_NAME,
  PAYWALL_TRIGGERS,
  PLANS,
  priceFeatureOf,
  STATS_RANGES,
  type AdminRuntime,
  type SpeakerTuningStatus,
  type AdminStats,
  type PlanLimitKey,
  type StatPair,
  type StatsScope,
} from '@meshwiki/schema';
import { api } from './api';
import { featureInfo, MeshIdBadge } from './Beans';

/**
 * 管理后台“数据与运行”：增长指标看板（获客裂变、活跃协同、MESH豆经济、商业化转化）与运行状态。
 * 口径见 docs/mesh-增长推广指标体系与埋点开发规范.md；每个指标的计算方式在卡片的提示里。
 */

const box = 'rounded-lg border border-zinc-200 p-4 dark:border-zinc-800';
const seg = (on: boolean) =>
  `px-3 py-1 text-sm first:rounded-l-md last:rounded-r-md border border-zinc-300 -ml-px first:ml-0 dark:border-zinc-700 ${on ? 'bg-sky-600 text-white border-sky-600 dark:border-sky-500 relative' : 'hover:bg-zinc-100 dark:hover:bg-zinc-900'}`;

// ---------------- 格式 ----------------
const fmtNum = (v: number | null | undefined, digits = 0) => (v === null || v === undefined ? '—' : v.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: 0 }));
const fmtPct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(v >= 0.1 || v === 0 ? 1 : 2)}%`);
function fmtDur(sec: number | null | undefined) {
  if (sec === null || sec === undefined) return '—';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return m >= 60 ? t`${Math.floor(m / 60)} 小时 ${m % 60} 分` : m ? t`${m} 分 ${s} 秒` : t`${s} 秒`;
}
const fmtBytes = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n >= 1 << 30 ? `${(n / (1 << 30)).toFixed(2)} GB` : `${(n / (1 << 20)).toFixed(1)} MB`);
const fmtMs = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${n} ms`);
type Fmt = 'num' | 'pct' | 'dec' | 'dur' | 'beans';
const fmtBy = (f: Fmt, v: number | null | undefined) => (f === 'pct' ? fmtPct(v) : f === 'dur' ? fmtDur(v) : f === 'dec' || f === 'beans' ? fmtNum(v, 2) : fmtNum(v, v !== null && v !== undefined && v < 10 && v % 1 ? 1 : 0));

// ---------------- 组件 ----------------
/** 指标卡：当前值、上一周期的值；悬停看计算方式 */
function Kpi({ label, v, fmt = 'num', tip, hero }: { label: string; v: StatPair; fmt?: Fmt; tip?: string; hero?: boolean }) {
  return (
    <div className={`${box} min-w-0`} title={tip}>
      <div className="flex items-center gap-1 text-xs text-zinc-500">
        <span className="truncate">{label}</span>
        {tip ? <span className="cursor-help text-zinc-400">ⓘ</span> : null}
      </div>
      <div className={`mt-1 font-semibold tabular-nums ${hero ? 'text-3xl' : 'text-2xl'}`}>{fmtBy(fmt, v.cur)}</div>
      <div className="mt-0.5 text-xs text-zinc-500 tabular-nums">{t`上期 ${fmtBy(fmt, v.prev)}`}</div>
    </div>
  );
}

function Section({ title, desc, children }: { title: string; desc?: string; children: ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="text-base font-semibold">{title}</h2>
      {desc ? <p className="mt-0.5 text-xs text-zinc-500">{desc}</p> : null}
      <div className="mt-3">{children}</div>
    </section>
  );
}

const grid = 'grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5';

/** 按天的柱状图（单一序列）：悬停显示日期与数值 */
function DailyBars({ title, dates, values, fmt = 'num' }: { title: string; dates: string[]; values: number[]; fmt?: Fmt }) {
  const [hover, setHover] = useState<number | null>(null);
  const ref = useRef<SVGSVGElement>(null);
  const W = 600;
  const H = 120;
  const max = Math.max(1, ...values);
  const step = W / values.length;
  const bw = Math.max(1, step - 2);
  const total = values.reduce((s, x) => s + x, 0);
  const pick = (clientX: number) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const i = Math.floor(((clientX - r.left) / r.width) * values.length);
    setHover(i >= 0 && i < values.length ? i : null);
  };
  return (
    <div className={`${box} min-w-0`}>
      <div className="flex items-baseline gap-2 text-sm">
        <span className="font-medium">{title}</span>
        <span className="ml-auto text-xs text-zinc-500 tabular-nums">
          {hover !== null ? `${dates[hover]} · ${fmtBy(fmt, values[hover])}` : t`合计 ${fmtBy(fmt, total)} · 最高 ${fmtBy(fmt, max === 1 && !values.some((x) => x) ? 0 : max)}`}
        </span>
      </div>
      <svg
        ref={ref}
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="mt-2 h-28 w-full touch-none"
        onMouseMove={(e) => pick(e.clientX)}
        onMouseLeave={() => setHover(null)}
        onTouchMove={(e) => pick(e.touches[0]!.clientX)}
        onTouchEnd={() => setHover(null)}
        role="img"
        aria-label={title}
      >
        <line x1="0" x2={W} y1={H - 0.5} y2={H - 0.5} className="stroke-zinc-200 dark:stroke-zinc-800" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        {values.map((v, i) => {
          const h = v ? Math.max(2, (v / max) * (H - 4)) : 0;
          return <rect key={i} x={i * step + 1} y={H - h} width={bw} height={h} rx={Math.min(2, bw / 2)} className={hover === i ? 'fill-sky-700 dark:fill-sky-300' : 'fill-sky-500 dark:fill-sky-400'} />;
        })}
      </svg>
      <div className="mt-1 flex justify-between text-[11px] text-zinc-400 tabular-nums">
        <span>{dates[0]?.slice(5)}</span>
        <span>{dates.at(-1)?.slice(5)}</span>
      </div>
    </div>
  );
}

/** 横向条：名称、条、数值（漏斗、分布） */
function HBars({ rows, fmt = 'num', empty }: { rows: { label: ReactNode; value: number; note?: string }[]; fmt?: Fmt; empty?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <p className="text-sm text-zinc-500">{empty ?? t('暂无数据')}</p>;
  return (
    <ul className="space-y-2">
      {rows.map((r, i) => (
        <li key={i} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 text-sm">
          <span className="truncate text-zinc-700 dark:text-zinc-300">{r.label}</span>
          <span className="h-3 overflow-hidden rounded-sm bg-zinc-100 dark:bg-zinc-900">
            <span className="block h-full rounded-sm bg-sky-500 dark:bg-sky-400" style={{ width: `${(r.value / max) * 100}%` }} />
          </span>
          <span className="text-right tabular-nums">
            {fmtBy(fmt, r.value)}
            {r.note ? <span className="ml-1 text-xs text-zinc-500">{r.note}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

function triggerName(trigger: string) {
  if (trigger.startsWith('plan_limit:')) {
    const k = trigger.slice('plan_limit:'.length) as PlanLimitKey;
    return t`套餐上限：${tx(LIMIT_NAME[k] ?? k)}`;
  }
  return tx(PAYWALL_TRIGGERS[trigger] ?? trigger);
}
function itemKind(item: string) {
  if (/^(model|notes|tts|meeting|media):|^search$/.test(item)) return featureInfo(priceFeatureOf(item)).name;
  return t('兑换权益');
}

// ---------------- 页面 ----------------
export function StatsAdmin() {
  const [days, setDays] = useState<number>(30);
  const [scope, setScope] = useState<StatsScope>('all');
  const [s, setS] = useState<AdminStats | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      setS(await api<AdminStats>('GET', `/v1/admin/stats?days=${days}&scope=${scope}`));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [days, scope]);
  useEffect(() => {
    void load();
  }, [load]);

  const scopes: [StatsScope, string][] = [
    ['all', t('全部')],
    ['personal', t('个人')],
    ['enterprise', t('企业')],
  ];
  return (
    <div className="mx-auto max-w-6xl px-6 py-6">
      <h1 className="text-xl font-semibold">{t('数据与运行')}</h1>
      <p className="mt-1 text-xs text-zinc-500">{t('增长指标按北京时间统计；“上期”为前一个同样长度的周期。悬停在指标上可以看计算方式。企业指组织的群、钱包与套餐；用户类指标中的企业用户指当前属于任一组织的账号。')}</p>

      <div className="sticky top-14 z-20 -mx-6 mt-4 flex flex-wrap items-center gap-3 border-b border-zinc-200 bg-white/90 px-6 py-2 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/90">
        <div className="flex">
          {STATS_RANGES.map((d) => (
            <button key={d} className={seg(days === d)} onClick={() => setDays(d)}>
              {t`近 ${d} 天`}
            </button>
          ))}
        </div>
        <div className="flex">
          {scopes.map(([k, label]) => (
            <button key={k} className={seg(scope === k)} onClick={() => setScope(k)}>
              {label}
            </button>
          ))}
        </div>
        <button onClick={() => void load()} disabled={loading} className="ml-auto rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-900">
          {loading ? t('加载中…') : t('刷新')}
        </button>
      </div>

      {err ? <p className="mt-4 text-sm text-red-600">{err}</p> : null}
      {s ? <Growth s={s} /> : !err ? <p className="mt-6 text-sm text-zinc-500">{t('加载中…')}</p> : null}
      <Runtime />
    </div>
  );
}

function Growth({ s }: { s: AdminStats }) {
  const { acquisition: a, engagement: e, economy: b, monetization: m } = s;
  const tierRows = (rec: Record<string, number>, scope: 'personal' | 'enterprise') =>
    Object.entries(rec).map(([tier, n]) => ({ label: tx(PLANS[scope][tier as keyof (typeof PLANS)['personal']]?.label ?? tier), value: n }));
  return (
    <>
      <Section title={t('获客与群聊裂变')} desc={t('受邀者可以先以访客身份入群聊天，再注册。')}>
        <div className={grid}>
          <Kpi label={t('新注册')} v={a.registrations} hero />
          <Kpi label={t('经邀请注册')} v={a.invited} tip={t('通过邀请链接（个人或群）完成注册的新用户')} />
          <Kpi label={t('邀请落地页访客')} v={a.landing_uv} tip={t('打开邀请页（个人或群）、且未登录的去重访客（按随机 Cookie 去重）')} />
          <Kpi label={t('邀请注册转化率')} v={a.cvr} fmt="pct" tip={t('经邀请注册的新用户 ÷ 邀请落地页访客')} />
          <Kpi label={t('K 因子')} v={a.k} fmt="dec" tip={t('经邀请注册的新用户 ÷ 周期内活跃用户；≥ 1 表示可以自增长')} />
          <Kpi label={t('首次 @AI 激活率（受邀）')} v={a.activation_invited} fmt="pct" tip={t('注册后 24 小时内首次 @AI 并得到回复的受邀新用户 ÷ 受邀注册新用户')} />
          <Kpi label={t('首次 @AI 激活率（全部）')} v={a.activation_all} fmt="pct" tip={t('注册后 24 小时内首次 @AI 并得到回复的新用户 ÷ 全部新注册')} />
          <Kpi label={t('场景带人占比')} v={a.scene_share} fmt="pct" tip={t('经群邀请注册的新用户 ÷ 全部新注册')} />
          <Kpi label={t('邀请奖励截留率')} v={a.capped_rate} fmt="pct" tip={t('因每日上限没有发放的邀请奖励 ÷ 应发放的邀请奖励；突然升高可能有人刷量')} />
        </div>
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          <div className={box}>
            <div className="mb-3 text-sm font-medium">{t('邀请漏斗')}</div>
            <HBars
              rows={[
                { label: t('落地页访客'), value: a.funnel.landing },
                { label: t('入群（访客）'), value: a.funnel.joined_guest },
                { label: t('入群（已登录）'), value: a.funnel.joined_account },
                { label: t('经邀请注册'), value: a.funnel.registered, note: fmtPct(a.funnel.landing ? a.funnel.registered / a.funnel.landing : null) },
                { label: t('24 小时内激活'), value: a.funnel.activated, note: fmtPct(a.funnel.registered ? a.funnel.activated / a.funnel.registered : null) },
              ]}
            />
          </div>
          <div className={box}>
            <div className="mb-2 text-sm font-medium">{t('邀请最多的用户')}</div>
            {a.top_inviters.length ? (
              <table className="w-full text-sm">
                <thead className="text-xs text-zinc-500">
                  <tr>
                    <th className="py-1 text-left font-normal">{t('用户')}</th>
                    <th className="py-1 text-right font-normal">{t('邀请注册')}</th>
                    <th className="py-1 text-right font-normal">{t('已 @AI')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {a.top_inviters.map((u) => (
                    <tr key={u.account_id}>
                      <td className="py-1.5">
                        {u.name} <MeshIdBadge id={u.mesh_id} />
                      </td>
                      <td className="py-1.5 text-right tabular-nums">{u.invited}</td>
                      <td className="py-1.5 text-right tabular-nums">{u.activated}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="text-sm text-zinc-500">{t('暂无数据')}</p>
            )}
          </div>
        </div>
        <div className="mt-3 grid gap-3 lg:grid-cols-3">
          <DailyBars title={t('每日新注册')} dates={s.dates} values={a.series.registrations} />
          <DailyBars title={t('每日经邀请注册')} dates={s.dates} values={a.series.invited} />
          <DailyBars title={t('每日落地页访客')} dates={s.dates} values={a.series.landing} />
        </div>
      </Section>

      <Section title={t('活跃与协同')} desc={t('活跃用户：当天发过消息、@AI 或使用 MeshWiki 的账号；只打开页面的计为访问用户。访客不计入活跃用户。')}>
        <div className={grid}>
          <Kpi label={t('日均活跃用户（DAU）')} v={e.dau} hero />
          <Kpi label={t('月活跃用户（MAU）')} v={e.mau} tip={t('截至周期末的近 30 天活跃用户')} />
          <Kpi label={t('粘性（DAU / MAU）')} v={e.stickiness} fmt="pct" />
          <Kpi label={t('日均访问用户')} v={e.visitors} tip={t('当天用过任一端（含只打开页面）的账号，按天平均')} />
          <Kpi label={t('日均有效停留')} v={e.seconds} fmt="dur" tip={t('页面可见且 5 分钟内有操作时每分钟计一次（MeshChat 与网页）；÷ 活跃人天')} />
          <Kpi label={t('消息数')} v={e.messages} />
          <Kpi label={t('@AI 次数')} v={e.ai_mentions} />
          <Kpi label={t('访客发言人数')} v={e.guest_speakers} />
          <Kpi label={t('活跃群聊')} v={e.active_groups} tip={t('周期内有真人发言的群')} />
          <Kpi label={t('多人群聊占比')} v={e.multi_human_ratio} fmt="pct" tip={t('有 ≥ 2 名真人（账号或访客）发言的群 ÷ 活跃群聊；低于 20% 说明产品被当成单人 AI 工具')} />
          <Kpi label={t('生成纪要')} v={e.notes} />
          <Kpi label={t('纪要归档到 MeshWiki')} v={e.notes_archived} />
          <Kpi label={t('团队工作区新增内容')} v={e.contributions} tip={t('扩展共享与纪要归档；个人知识库在用户本机，服务器看不到')} />
          <Kpi label={t('知识沉淀率')} v={e.chat_to_wiki} fmt="dec" tip={t('纪要归档条目 ÷ 活跃的多人群聊')} />
        </div>
        <div className="mt-3 grid gap-3 lg:grid-cols-3">
          <DailyBars title={t('每日活跃用户')} dates={s.dates} values={e.series.dau} />
          <DailyBars title={t('每日消息')} dates={s.dates} values={e.series.messages} />
          <DailyBars title={t('每日 @AI')} dates={s.dates} values={e.series.ai} />
        </div>
      </Section>

      <Section title={t('MESH豆经济与算力')} desc={t('套餐豆不写入流水，按当前套餐每月额度折算成每天应发的量。')}>
        <div className={grid}>
          <Kpi label={t('消耗')} fmt="beans" v={b.spent} hero />
          <Kpi label={t('自有豆发放')} fmt="beans" v={b.issued} tip={t('注册礼、邀请奖励、运营发放')} />
          <Kpi label={t('套餐豆应发')} fmt="beans" v={b.plan_grant} tip={t('当前各套餐的每月赠豆 × 套餐数，按 30 天折算到周期长度')} />
          <Kpi label={t('流通率')} v={b.circulation} fmt="pct" tip={t('消耗 ÷（自有豆发放 + 套餐豆应发）；长期低于 15% 说明耗豆动力不足')} />
          <Kpi label={t('付费降级 / 豆不足')} v={b.fallbacks} tip={t('豆不够或访客，从付费模型降级到免费模型、或付费功能被拦截的次数')} />
          <Kpi label={t('自有豆归零用户')} v={b.zero_users} tip={t('周期内自有豆用到 0 的用户（只统计归零已满 7 天的）')} />
          <Kpi label={t('零豆断流率')} v={b.zero_churn} fmt="pct" tip={t('归零后 7 天内既没获得豆也没付费使用的用户 ÷ 归零用户')} />
        </div>
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          <div className={box}>
            <div className="mb-3 text-sm font-medium">{t('消耗分布')}</div>
            <HBars
              rows={b.by_item.map((x) => ({
                label: (
                  <span title={x.item}>
                    {tx(x.name)} <span className="text-xs text-zinc-400">{itemKind(x.item)}</span>
                  </span>
                ),
                value: x.beans,
                note: fmtPct(b.spent.cur ? x.beans / b.spent.cur : null),
              }))}
              fmt="beans"
            />
          </div>
          <div className={box}>
            <div className="mb-3 text-sm font-medium">{t('自有豆发放构成')}</div>
            <HBars rows={b.by_reason.map((x) => ({ label: tx(BEAN_REASONS[x.reason] ?? x.reason), value: x.beans }))} fmt="beans" />
          </div>
        </div>
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          <DailyBars title={t('每日消耗')} dates={s.dates} values={b.series.spent} fmt="beans" />
          <DailyBars title={t('每日自有豆发放')} dates={s.dates} values={b.series.issued} fmt="beans" />
        </div>
      </Section>

      <Section title={t('商业化转化')} desc={t('目前没有在线支付，升级指管理员开通套餐（plan_changes）。')}>
        <div className={grid}>
          <Kpi label={t('个人升级 PRO')} v={m.personal_upgrades} />
          <Kpi label={t('个人 FREE → PRO 转化率')} v={m.personal_cvr} fmt="pct" tip={t('周期内由 FREE 升级的账号 ÷ 周期内活跃的 FREE 账号')} />
          <Kpi label={t('组织升级')} v={m.org_upgrades} />
          <Kpi label={t('企业 FREE → PRO 转化率')} v={m.org_cvr} fmt="pct" tip={t('周期内升级的组织 ÷ 周期内有活跃组织群的组织')} />
        </div>
        <div className="mt-3 grid gap-3 lg:grid-cols-3">
          <div className={box}>
            <div className="mb-3 text-sm font-medium">{t('当前套餐分布')}</div>
            <HBars rows={[...tierRows(m.personal_tiers, 'personal'), ...tierRows(m.org_tiers, 'enterprise')]} />
          </div>
          <div className={box}>
            <div className="mb-3 text-sm font-medium">{t('付费墙曝光')}</div>
            <HBars rows={m.paywall.map((p) => ({ label: <span title={p.trigger}>{triggerName(p.trigger)}</span>, value: p.count, note: t`${p.users} 人` }))} />
          </div>
          <div className={box}>
            <div className="mb-2 text-sm font-medium">{t('企业升级时的规模（中位数）')}</div>
            {m.thresholds ? (
              <dl className="grid grid-cols-2 gap-y-1 text-sm">
                <dt className="text-zinc-500">{t('成员数')}</dt>
                <dd className="text-right tabular-nums">{fmtNum(m.thresholds.members, 1)}</dd>
                <dt className="text-zinc-500">{t('知识条目')}</dt>
                <dd className="text-right tabular-nums">{fmtNum(m.thresholds.wiki_entries, 1)}</dd>
                <dt className="text-zinc-500">{t('累计耗豆')}</dt>
                <dd className="text-right tabular-nums">{fmtNum(m.thresholds.beans_spent, 1)}</dd>
                <dt className="text-xs text-zinc-400">{t('样本')}</dt>
                <dd className="text-right text-xs text-zinc-400">{m.thresholds.samples}</dd>
              </dl>
            ) : (
              <p className="text-sm text-zinc-500">{t('还没有组织升级的记录')}</p>
            )}
          </div>
        </div>
      </Section>
    </>
  );
}

/** 会议听写区分发言人的阈值：自动（按用户的纠正调整）或固定（配置）；可清空纠正例子 */
function SpeakerTuningRow({ s, onReset }: { s: SpeakerTuningStatus; onReset: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const total = s.same + s.different;
  return (
    <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-zinc-500">
      <span>
        {s.mode === 'fixed'
          ? t`区分发言人：阈值 ${s.threshold}（配置里的固定值）`
          : total < s.min_examples
            ? t`区分发言人：阈值 ${s.threshold}（缺省值；纠正例子 ${total} 个，满 ${s.min_examples} 个后自动调整）`
            : t`区分发言人：阈值 ${s.threshold}（按纠正自动调整，缺省 ${s.default_threshold}）`}
      </span>
      <span>{t`同一个人 ${s.same} · 不同的人 ${s.different}`}</span>
      {total ? (
        confirm ? (
          <span className="flex items-center gap-1">
            <button
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                await api('POST', '/v1/admin/speakers/reset').catch(() => {});
                setBusy(false);
                setConfirm(false);
                onReset();
              }}
              className="text-red-600"
            >
              {t('确认清空')}
            </button>
            <button onClick={() => setConfirm(false)}>{t('取消')}</button>
          </span>
        ) : (
          <button onClick={() => setConfirm(true)} className="underline">
            {t('清空纠正例子')}
          </button>
        )
      ) : null}
    </p>
  );
}

/** 运行状态：每 30 秒自动刷新（页面可见时） */
function Runtime() {
  const [r, setR] = useState<AdminRuntime | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => api<AdminRuntime>('GET', '/v1/admin/runtime').then(setR, (e) => setErr(e instanceof Error ? e.message : String(e))), []);
  useEffect(() => {
    void load();
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 30_000);
    return () => clearInterval(id);
  }, [load]);
  const cell = (label: string, value: ReactNode, tip?: string) => (
    <div className={`${box} min-w-0`} title={tip}>
      <div className="truncate text-xs text-zinc-500">{label}</div>
      <div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>
    </div>
  );
  return (
    <Section title={t('运行状态')} desc={t('每 30 秒自动刷新。AI 调用统计为近 24 小时。')}>
      {err ? <p className="text-sm text-red-600">{err}</p> : null}
      {!r ? (
        <p className="text-sm text-zinc-500">{t('加载中…')}</p>
      ) : (
        <>
          <div className={grid}>
            {cell(t('已运行'), fmtDur(r.server.uptime_s), new Date(r.server.started_at).toLocaleString())}
            {cell(t('内存（RSS）'), fmtBytes(r.server.rss), t`堆 ${fmtBytes(r.server.heap_used)} / ${fmtBytes(r.server.heap_total)}`)}
            {cell(t('系统负载'), r.server.load.join(' / '), t`${r.server.cpus} 核 · ${r.server.os} · Node ${r.server.node}`)}
            {cell(t('数据库'), fmtBytes(r.server.db_bytes))}
            {cell(t('实时连接'), `${r.live.connections}`, t`${r.live.groups} 个群在线 · ${r.live.streaming} 条 AI 回复生成中`)}
          </div>
          <div className={`${grid} mt-3`}>
            {cell(t('@AI 调用'), fmtNum(r.ai24h.calls))}
            {cell(t('失败率'), <span className={r.ai24h.calls && r.ai24h.errors / r.ai24h.calls > 0.05 ? 'text-red-600 dark:text-red-400' : ''}>{fmtPct(r.ai24h.calls ? r.ai24h.errors / r.ai24h.calls : null)}</span>, t`失败 ${r.ai24h.errors} 次`)}
            {cell(t('平均 / P95 耗时'), `${fmtMs(r.ai24h.avg_ms)} / ${fmtMs(r.ai24h.p95_ms)}`)}
            {cell(t('tokens（输入 / 输出）'), `${fmtNum(r.ai24h.tokens_in)} / ${fmtNum(r.ai24h.tokens_out)}`)}
            {cell(t('纪要 / 搜索 / 朗读'), `${r.ai24h.notes} / ${r.ai24h.searches} / ${r.ai24h.tts_reads}`, t`纪要失败 ${r.ai24h.notes_errors} 次`)}
          </div>
          <div className="mt-3 grid gap-3 lg:grid-cols-2">
            <div className={`${box} overflow-x-auto`}>
              <div className="mb-2 text-sm font-medium">{t('按模型（近 24 小时）')}</div>
              {r.ai24h.by_model.length ? (
                <table className="w-full text-sm">
                  <thead className="text-xs text-zinc-500">
                    <tr>
                      <th className="py-1 text-left font-normal">{t('模型')}</th>
                      <th className="py-1 text-right font-normal">{t('调用')}</th>
                      <th className="py-1 text-right font-normal">{t('失败')}</th>
                      <th className="py-1 text-right font-normal">{t('平均耗时')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {r.ai24h.by_model.map((x) => (
                      <tr key={x.model}>
                        <td className="py-1.5 font-mono text-xs">{x.model || '—'}</td>
                        <td className="py-1.5 text-right tabular-nums">{x.calls}</td>
                        <td className={`py-1.5 text-right tabular-nums ${x.errors ? 'text-red-600 dark:text-red-400' : ''}`}>{x.errors}</td>
                        <td className="py-1.5 text-right tabular-nums">{fmtMs(x.avg_ms)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="text-sm text-zinc-500">{t('暂无数据')}</p>
              )}
              <p className="mt-3 border-t border-zinc-200 pt-2 text-xs text-zinc-500 dark:border-zinc-800">
                {t`平台模型 ${r.config.models} 个（缺省 ${r.config.default_model ?? '—'}）· AI 声音 ${r.config.tts_engines} 档 · 联网搜索${r.config.search ? t('已开启') : t('未开启')} · 语音识别${r.config.asr ? t('已开启') : t('未开启')}`}
                {t` · 会议听写${r.config.meeting ? t('已开启') : t('未开启')}`}
              </p>
              {r.speakers ? <SpeakerTuningRow s={r.speakers} onReset={load} /> : null}
            </div>
            <div className={`${box} min-w-0`}>
              <div className="mb-2 text-sm font-medium">{t('最近错误')}</div>
              {r.errors.length ? (
                <ul className="max-h-72 space-y-2 overflow-y-auto text-sm">
                  {r.errors.map((x, i) => (
                    <li key={i} className="border-b border-zinc-100 pb-2 last:border-0 dark:border-zinc-900">
                      <div className="flex flex-wrap gap-x-2 text-xs text-zinc-500">
                        <span>{new Date(x.at).toLocaleString()}</span>
                        <span>{x.kind === 'notes' ? t('纪要') : '@AI'}</span>
                        {x.group_name ? <span>{x.group_name}</span> : null}
                        {x.model ? <span className="font-mono">{x.model}</span> : null}
                      </div>
                      <div className="mt-0.5 break-words text-red-700 dark:text-red-400">{x.error}</div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-zinc-500">{t('没有错误')}</p>
              )}
            </div>
          </div>
          <p className="mt-3 text-xs text-zinc-500">{Object.entries(r.tables).map(([k, n]) => `${k} ${n.toLocaleString()}`).join(' · ')}</p>
        </>
      )}
    </Section>
  );
}
