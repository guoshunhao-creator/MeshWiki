import { useEffect, useState } from 'react';
import { t, tx } from '../i18n';
import { FREE_ITEM_NAMES, FREE_ITEMS, LIMIT_NAME, PLANS, PLAN_TIERS, priceFeatureOf, type FreeItem, type PlanInfo, type PlanLimitKey, type PlanScope, type PlanTier, type PricingInfo } from '@meshwiki/schema';
import { api, type Me } from './api';
import { featureInfo, perUseText } from './Beans';

/** 套餐徽标：FREE 灰、PRO 紫、ULTRA / MAX 金；企业版加“企业”前缀（label 已含） */
const TIER_STYLE: Record<PlanTier, string> = {
  free: 'border-zinc-300 text-zinc-600 dark:border-zinc-700 dark:text-zinc-400',
  pro: 'border-violet-500 bg-violet-600 text-white',
  ultra: 'border-amber-500 bg-amber-500 text-white',
  max: 'border-amber-600 bg-gradient-to-r from-amber-500 to-rose-500 text-white',
};

export function PlanBadge({ plan, className = '' }: { plan: Pick<PlanInfo, 'tier' | 'label'>; className?: string }) {
  return <span className={`inline-block rounded border px-1.5 text-[10px] leading-4 font-semibold tracking-wide whitespace-nowrap ${TIER_STYLE[plan.tier]} ${className}`}>{tx(plan.label)}</span>;
}

const fmt = (v: number | null) => (v === null ? t('不限') : String(v));

function Usage({ plan, keys }: { plan: PlanInfo; keys: PlanLimitKey[] }) {
  return (
    <div className="mt-3 space-y-2">
      {keys.map((k) => {
        const max = plan.limits[k];
        const used = plan.usage[k] ?? 0;
        const pct = max ? Math.min(100, (used / max) * 100) : 0;
        return (
          <div key={k}>
            <div className="flex text-xs text-zinc-600 dark:text-zinc-400">
              <span>{tx(LIMIT_NAME[k])}</span>
              <span className={`ml-auto ${max !== null && used >= max ? 'font-medium text-red-600' : ''}`}>
                {used} / {fmt(max)}
              </span>
            </div>
            {max !== null ? (
              <div className="mt-1 h-1.5 overflow-hidden rounded bg-zinc-200 dark:bg-zinc-800">
                <div className={`h-full ${used >= max ? 'bg-red-500' : 'bg-sky-500'}`} style={{ width: `${pct}%` }} />
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function Expiry({ plan }: { plan: PlanInfo }) {
  if (plan.set_tier !== plan.tier) return <p className="mt-1 text-xs text-red-600">{tx(PLANS[plan.scope][plan.set_tier].label)} {t`已于 ${new Date(plan.expires_at!).toLocaleDateString()} 到期，现按 FREE 计算（已有内容保留）`}</p>;
  if (plan.tier !== 'free' && plan.expires_at) return <p className="mt-1 text-xs text-zinc-500">{t('有效期至')} {new Date(plan.expires_at).toLocaleDateString()}</p>;
  return null;
}

/** 套餐对比表（个人 / 企业两条线；ULTRA、MAX 预留，标“即将推出”） */
function Compare({ scope, current }: { scope: PlanScope; current?: PlanTier }) {
  // 套餐每月赠豆可在管理后台调整：按服务器当前生效的数值显示
  // 赠豆、免费额度、价格都可在管理后台调整：按服务器当前生效的数值显示
  const [pi, setPi] = useState<PricingInfo | null>(null);
  useEffect(() => {
    api<PricingInfo>('GET', '/v1/pricing').then(setPi, () => {});
  }, []);
  const planBeans = pi?.plan_beans;
  const valueOf = (k: PlanLimitKey, tier: PlanTier) => (k === 'beansPerMonth' && planBeans?.[`${scope}.${tier}`] !== undefined ? planBeans[`${scope}.${tier}`]! : PLANS[scope][tier].limits[k]);
  const freeOf = (item: FreeItem, tier: PlanTier) => {
    const v = pi?.free[`${scope}.${tier}`];
    return v ? v[item] : undefined;
  };
  const wiki: PlanLimitKey[] = scope === 'enterprise' ? ['seats', 'workspaces', 'membersPerWorkspace', 'contributionsPerWorkspace'] : ['workspaces', 'membersPerWorkspace', 'contributionsPerWorkspace'];
  const groups: { title: string; keys: PlanLimitKey[] }[] = [
    { title: t('MeshWiki 知识共享'), keys: wiki },
    { title: t('MeshChat 群聊'), keys: ['chatGroups', 'membersPerChatGroup', 'aiRoles', 'beansPerMonth'] },
  ];
  return (
    <div className="overflow-x-auto">
      <table className="mt-2 w-full min-w-[520px] border-collapse text-sm">
        <thead>
          <tr>
            <th className="py-2 text-left text-xs font-normal text-zinc-500" />
            {PLAN_TIERS.map((tier) => {
              const d = PLANS[scope][tier];
              return (
                <th key={tier} className={`px-2 py-2 text-center ${current === tier ? 'rounded-t-md bg-sky-50 dark:bg-sky-950/40' : ''}`}>
                  <PlanBadge plan={d} />
                  <div className="mt-1 text-xs font-normal text-zinc-500">{d.available ? tx(d.summary) : t('即将推出')}</div>
                </th>
              );
            })}
          </tr>
        </thead>
        {groups.map((g) => (
        <tbody key={g.title}>
          <tr>
            <td colSpan={PLAN_TIERS.length + 1} className="pt-3 pb-1 text-xs font-medium text-zinc-500">
              {g.title}
            </td>
          </tr>
          {g.keys.map((k) => (
            <tr key={k} className="border-t border-zinc-200 dark:border-zinc-800">
              <td className="py-1.5 text-xs text-zinc-600 dark:text-zinc-400">{tx(LIMIT_NAME[k])}</td>
              {PLAN_TIERS.map((t) => {
                const d = PLANS[scope][t];
                return (
                  <td key={t} className={`px-2 py-1.5 text-center ${current === t ? 'bg-sky-50 dark:bg-sky-950/40' : ''} ${d.available ? '' : 'text-zinc-400'}`}>
                    {d.available ? fmt(valueOf(k, t)) : '—'}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
        ))}
        {pi ? (
          <tbody>
            <tr>
              <td colSpan={PLAN_TIERS.length + 1} className="pt-3 pb-1 text-xs font-medium text-zinc-500">
                {t('免费额度')}
              </td>
            </tr>
            {FREE_ITEMS.map((item) => (
              <tr key={item} className="border-t border-zinc-200 dark:border-zinc-800">
                <td className="py-1.5 text-xs text-zinc-600 dark:text-zinc-400">{tx(FREE_ITEM_NAMES[item])}</td>
                {PLAN_TIERS.map((tier) => {
                  const d = PLANS[scope][tier];
                  const v = freeOf(item, tier);
                  return (
                    <td key={tier} className={`px-2 py-1.5 text-center ${current === tier ? 'bg-sky-50 dark:bg-sky-950/40' : ''} ${d.available ? '' : 'text-zinc-400'}`}>
                      {d.available && v !== undefined ? (v === 0 ? '—' : fmt(v)) : '—'}
                    </td>
                  );
                })}
              </tr>
            ))}
            {pi.meeting_free
              .filter((m) => m.minutes > 0)
              .map((m) => (
                <tr key={m.id} className="border-t border-zinc-200 dark:border-zinc-800">
                  <td className="py-1.5 text-xs text-zinc-600 dark:text-zinc-400">{t`会议听写 · ${m.name}（分钟 / 天）`}</td>
                  {PLAN_TIERS.map((tier) => (
                    <td key={tier} className={`px-2 py-1.5 text-center ${current === tier ? 'bg-sky-50 dark:bg-sky-950/40' : ''} ${PLANS[scope][tier].available ? '' : 'text-zinc-400'}`}>
                      {PLANS[scope][tier].available ? m.minutes : '—'}
                    </td>
                  ))}
                </tr>
              ))}
          </tbody>
        ) : null}
        <tbody>
          <tr>
            <td colSpan={PLAN_TIERS.length + 1} className="pt-3 pb-1 text-xs font-medium text-zinc-500">
              {t('功能')}
            </td>
          </tr>
          <tr className="border-t border-zinc-200 dark:border-zinc-800">
            <td className="py-1.5 text-xs text-zinc-600 dark:text-zinc-400">{t('AI 创作（图片 / 视频 / 音乐 / PPT）')}</td>
            {PLAN_TIERS.map((tier) => {
              const d = PLANS[scope][tier];
              return (
                <td key={tier} className={`px-2 py-1.5 text-center ${current === tier ? 'bg-sky-50 dark:bg-sky-950/40' : ''} ${d.available ? '' : 'text-zinc-400'}`}>
                  {d.available ? (d.features.aiMedia ? '✓' : '—') : '—'}
                </td>
              );
            })}
          </tr>
        </tbody>
      </table>
      {pi?.prices.length ? (
        <div className="mt-4">
          <div className="text-xs font-medium text-zinc-500">{t('收费项目与价格（用MESH豆，先扣套餐赠豆）')}</div>
          <table className="mt-1 w-full text-xs">
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {pi.prices.map((p) => {
                const f = featureInfo(priceFeatureOf(p.item));
                return (
                  <tr key={p.item}>
                    <td className="py-1.5 text-zinc-500">{f.name}</td>
                    <td className="py-1.5">{tx(p.name)}</td>
                    <td className="py-1.5 text-amber-700 dark:text-amber-400">{perUseText(p.price, p.item, p.unit)}</td>
                    <td className="py-1.5 text-right text-zinc-500">{f.payer}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="mt-1 text-xs text-zinc-500">{t('免费额度用完后按单价扣豆；AI 创作在体验次数之外需要 PRO 套餐。调用失败不收费。')}</p>
        </div>
      ) : null}
    </div>
  );
}

/** 套餐与用量页：#/plan */
export function PlanPage({ me, onChanged }: { me: Me; onChanged: () => void }) {
  const [orgName, setOrgName] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="mx-auto max-w-3xl space-y-8 px-6 py-6">
      <section>
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          {t('个人套餐')} <PlanBadge plan={me.plan} />
        </h1>
        <Expiry plan={me.plan} />
        <div className="mt-2 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
          <p className="text-xs text-zinc-500">{t('个人工作区（不属于组织的）按个人套餐计算；每个工作区的成员与内容上限，按工作区创建者的套餐。')}</p>
          <Usage plan={me.plan} keys={['workspaces']} />
        </div>
        <Compare scope="personal" current={me.plan.tier} />
        <UpgradeNote />
      </section>

      <section>
        <h2 className="text-lg font-semibold">{t('企业版')}</h2>
        <p className="mt-1 text-xs text-zinc-500">
          {t('建立组织后，在组织名下新建的工作区按企业套餐计算（不占个人额度），并按席位（组织所有工作区里的不同成员数）计。你可以创建组织并免费试用企业 FREE。')}
        </p>
        {me.orgs.map((o) => (
          <div key={o.id} className="mt-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
            <div className="flex items-center gap-2">
              <span className="font-medium">{o.name}</span>
              <PlanBadge plan={o.plan} />
              <span className="ml-auto text-xs text-zinc-500">{o.role === 'owner' ? t('所有者') : t('管理员')}</span>
            </div>
            <Expiry plan={o.plan} />
            <Usage plan={o.plan} keys={['seats', 'workspaces']} />
          </div>
        ))}
        <form
          className="mt-3 flex gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!orgName.trim()) return;
            setMsg(null);
            try {
              await api('POST', '/v1/orgs', { name: orgName.trim() });
              setOrgName('');
              onChanged();
            } catch (err) {
              setMsg(err instanceof Error ? err.message : String(err));
            }
          }}
        >
          <input value={orgName} onChange={(e) => setOrgName(e.target.value)} placeholder={t('组织名称（公司 / 团队）')} className="min-w-0 flex-1 rounded-md border border-zinc-300 bg-transparent px-3 py-1.5 text-sm dark:border-zinc-700" />
          <button className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900">{t('创建组织')}</button>
        </form>
        {msg ? <p className="mt-2 text-sm text-red-600">{msg}</p> : null}
        <Compare scope="enterprise" current={me.orgs[0]?.plan.tier} />
        <UpgradeNote />
      </section>
    </div>
  );
}

function UpgradeNote() {
  return <p className="mt-2 text-xs text-zinc-500">{t('在线升级即将开放；内测期间如需 PRO，请联系管理员开通。')}</p>;
}
