import { useEffect, useState } from 'react';
import { fmtBeans, perUseCents, type AdminModelPresets, type ModelPreset } from '@meshwiki/schema';
import { t, tx } from '../i18n';
import { api } from './api';

/**
 * 管理后台“模型组合”（/admin#models）：每档套餐（个人 FREE / PRO，企业 FREE / PRO / ULTRA）用哪些平台模型。
 * - 对话：第一个为缺省（群主没选时用），其余为出错或限流时依次换用的备用；
 * - 重活：PPT 的提纲与大纲、纪要（群里纪要模型为平台默认时）；识图顺序；会议校对；群主可选的范围。
 * 组合里的模型对本档用户不扣豆（平台承担）；群主自己选的付费模型照常扣豆。缺省值在服务器的 meshwiki.models.json，这里改过的以这里为准。
 */

const btn = 'rounded px-1 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800';
const select = 'rounded-md border border-zinc-300 bg-transparent px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900';
const same = (a: ModelPreset, b: ModelPreset) => JSON.stringify(a) === JSON.stringify(b);

export function ModelsAdmin() {
  const [v, setV] = useState<AdminModelPresets | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api<AdminModelPresets>('GET', '/v1/admin/model-presets').then(setV, (e) => setErr(e instanceof Error ? e.message : String(e)));
  useEffect(() => void load(), []);
  if (err && !v) return <p className="text-sm text-red-600">{tx(err)}</p>;
  if (!v) return <p className="text-sm text-zinc-500">{t('加载中…')}</p>;
  return (
    <div className="space-y-4">
      {v.presets.map((p) => (
        <PresetCard key={p.key} v={v} p={p} onSaved={load} />
      ))}
    </div>
  );
}

function PresetCard({ v, p, onSaved }: { v: AdminModelPresets; p: AdminModelPresets['presets'][number]; onSaved: () => Promise<unknown> }) {
  const [d, setD] = useState<ModelPreset>(p.current);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  useEffect(() => setD(p.current), [p.current]);
  const changed = !same(d, p.current);
  const model = (id: string) => v.models.find((m) => m.id === id);
  const label = (id: string) => {
    const m = model(id);
    if (!m) return id;
    return `${m.name} · ${m.price ? t`${fmtBeans(perUseCents(m.price) / 100)} 豆/次` : t('免费')}`;
  };
  const save = async (value: ModelPreset | 'default') => {
    setBusy(true);
    setMsg(null);
    try {
      await api('PUT', '/v1/admin/pricing', { changes: { [`models:${p.key}`]: value }, reason: reason.trim() });
      setReason('');
      await onSaved();
      setMsg({ text: t('已保存') });
    } catch (e) {
      setMsg({ text: tx(e instanceof Error ? e.message : String(e)), error: true });
    } finally {
      setBusy(false);
    }
  };
  const visionModels = v.models.filter((m) => m.vision);
  return (
    <section className={`rounded-lg border p-4 ${changed ? 'border-amber-300 dark:border-amber-800' : 'border-zinc-200 dark:border-zinc-800'}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-medium">{tx(p.label)}</h2>
        {!p.available ? <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-500 dark:bg-zinc-800">{t('套餐暂未开放')}</span> : null}
        {p.overridden ? <span className="rounded bg-sky-50 px-1.5 py-0.5 text-xs text-sky-700 dark:bg-sky-950 dark:text-sky-300">{t('后台已调整')}</span> : <span className="text-xs text-zinc-400">{t('缺省（配置文件）')}</span>}
      </div>
      <div className="mt-3 grid gap-4 md:grid-cols-2">
        <OrderList
          title={t('对话模型（第一个为缺省，其余为备用）')}
          hint={t('群里 @AI 时用缺省模型回答并调度工具；出错或限流时依次换备用')}
          ids={d.chat}
          options={v.models.map((m) => m.id)}
          label={label}
          tag={(i) => (i === 0 ? t('缺省') : t('备用'))}
          min={1}
          onChange={(chat) => setD({ ...d, chat })}
        />
        <OrderList
          title={t('识图顺序')}
          hint={t('对话模型看不到图片时，按这个顺序把图片转成文字；空为平台的识图顺序')}
          ids={d.vision}
          options={visionModels.map((m) => m.id)}
          label={label}
          min={0}
          onChange={(vision) => setD({ ...d, vision })}
        />
        <label className="block text-sm">
          <span className="block font-medium">{t('重活模型')}</span>
          <span className="block text-xs text-zinc-500">{t('PPT 的提纲与大纲、纪要（群里纪要模型为平台默认时）；频率低，建议选能力最强的')}</span>
          <select className={`${select} mt-1 w-full`} value={d.plan ?? ''} onChange={(e) => setD({ ...d, plan: e.target.value || null })}>
            <option value="">{t('与对话缺省模型相同')}</option>
            {v.models.map((m) => (
              <option key={m.id} value={m.id}>
                {label(m.id)}
              </option>
            ))}
          </select>
        </label>
        {v.meeting ? (
          <label className="block text-sm">
            <span className="block font-medium">{t('会议 AI 校对模型')}</span>
            <span className="block text-xs text-zinc-500">{t('会议听写每段识别后修正错字和标点（用户在收音设置里开启，缺省关闭）；频率高，建议选便宜快速的')}</span>
            <select className={`${select} mt-1 w-full`} value={d.polish ?? ''} onChange={(e) => setD({ ...d, polish: e.target.value || null })}>
              <option value="">{t('按服务器配置')}</option>
              {v.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {label(m.id)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <div className="text-sm md:col-span-2">
          <span className="block font-medium">{t('群主可选的模型')}</span>
          <span className="block text-xs text-zinc-500">{t('都不勾为全部可选。组合里的模型对本档用户不扣豆；群主自己选的付费模型按价扣豆')}</span>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
            {v.models.map((m) => (
              <label key={m.id} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={d.allowed.includes(m.id)}
                  onChange={(e) => setD({ ...d, allowed: e.target.checked ? [...d.allowed, m.id] : d.allowed.filter((x) => x !== m.id) })}
                />
                {label(m.id)}
              </label>
            ))}
          </div>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder={t('修改原因（必填）')} className="min-w-0 flex-1 rounded-md border border-zinc-300 bg-transparent px-3 py-1.5 text-sm dark:border-zinc-700" />
        <button className="rounded-md bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700 disabled:opacity-40" disabled={!changed || !reason.trim() || busy} onClick={() => void save(d)}>
          {t('保存')}
        </button>
        {changed ? (
          <button className="rounded-md px-3 py-1.5 text-sm text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => setD(p.current)}>
            {t('撤销')}
          </button>
        ) : null}
        {p.overridden ? (
          <button className="rounded-md px-3 py-1.5 text-sm text-zinc-500 hover:bg-zinc-100 disabled:opacity-40 dark:hover:bg-zinc-800" disabled={!reason.trim() || busy} onClick={() => void save('default')} title={t('恢复为配置文件里的缺省组合')}>
            {t('恢复缺省')}
          </button>
        ) : null}
      </div>
      {msg ? <p className={`mt-2 text-sm ${msg.error ? 'text-red-600' : 'text-emerald-600'}`}>{msg.text}</p> : null}
    </section>
  );
}

/** 有顺序的模型列表：上移、下移、移除，下面可以添加 */
function OrderList(o: { title: string; hint: string; ids: string[]; options: string[]; label: (id: string) => string; tag?: (i: number) => string; min: number; onChange: (ids: string[]) => void }) {
  const move = (i: number, by: number) => {
    const ids = [...o.ids];
    const j = i + by;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    o.onChange(ids);
  };
  const rest = o.options.filter((id) => !o.ids.includes(id));
  return (
    <div className="text-sm">
      <span className="block font-medium">{o.title}</span>
      <span className="block text-xs text-zinc-500">{o.hint}</span>
      <ol className="mt-1 space-y-1">
        {o.ids.map((id, i) => (
          <li key={id} className="flex items-center gap-2">
            <span className="w-4 text-xs text-zinc-400">{i + 1}</span>
            <span className="min-w-0 flex-1 truncate">
              {o.label(id)}
              {o.tag ? <span className="ml-1 text-xs text-zinc-400">{o.tag(i)}</span> : null}
            </span>
            <button className={btn} disabled={i === 0} onClick={() => move(i, -1)} aria-label={t('上移')}>
              ↑
            </button>
            <button className={btn} disabled={i === o.ids.length - 1} onClick={() => move(i, 1)} aria-label={t('下移')}>
              ↓
            </button>
            <button className={btn} disabled={o.ids.length <= o.min} onClick={() => o.onChange(o.ids.filter((x) => x !== id))} aria-label={t('移除')}>
              ✕
            </button>
          </li>
        ))}
      </ol>
      {rest.length ? (
        <select className={`${select} mt-1`} value="" onChange={(e) => e.target.value && o.onChange([...o.ids, e.target.value])}>
          <option value="">{t('＋ 添加…')}</option>
          {rest.map((id) => (
            <option key={id} value={id}>
              {o.label(id)}
            </option>
          ))}
        </select>
      ) : null}
    </div>
  );
}
