import { useEffect, useState } from 'react';
import { ROLE_COLORS, ROLE_DESC_MAX, ROLE_NAME_MAX, ROLE_PROMPT_MAX, rolePrompt, roleRules, type AdminAiRole, type AdminAiRoleLog, type AdminAiRoles, type Lang } from '@meshwiki/schema';
import { t } from '../i18n';
import { api } from './api';

/**
 * 管理后台“AI 角色”（/admin#roles）：系统角色的增删改查。
 * - 改角色设定时版本号加 1，定制过这个角色的用户会看到“默认提示词已更新”；
 * - 新群缺省角色不能停用或删除；有群开启或用户定制的角色只能停用；出厂角色改过后可恢复出厂提示词；
 * - 基本规则在代码里（packages/schema/src/roles.ts），这里只能查看；每次修改都要填原因，记录操作人。
 */

const input = 'w-full rounded-md border border-zinc-300 bg-transparent px-3 py-1.5 text-sm dark:border-zinc-700';
const btn = 'rounded-md border border-zinc-300 px-2.5 py-1 text-xs hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-900';
const primary = 'rounded-md bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700 disabled:opacity-40';

type Draft = Pick<AdminAiRole, 'name_zh' | 'name_en' | 'desc_zh' | 'desc_en' | 'prompt_zh' | 'prompt_en' | 'color'>;
const EMPTY: Draft = { name_zh: '', name_en: '', desc_zh: '', desc_en: '', prompt_zh: '', prompt_en: '', color: ROLE_COLORS[0] };

const actionName = (a: AdminAiRoleLog['action']) =>
  ({ create: t('新建'), update: t('修改'), disable: t('停用'), enable: t('启用'), default: t('设为缺省'), reset: t('恢复出厂'), delete: t('删除') })[a];

export function RolesAdmin() {
  const [v, setV] = useState<AdminAiRoles | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [edit, setEdit] = useState<{ id: string | null; draft: Draft } | null>(null);
  const [act, setAct] = useState<{ title: string; danger?: boolean; run: (reason: string) => Promise<AdminAiRoles> } | null>(null);
  useEffect(() => {
    api<AdminAiRoles>('GET', '/v1/admin/roles').then(setV, (e) => setMsg({ text: e instanceof Error ? e.message : String(e), error: true }));
  }, []);
  if (!v) return msg ? <p className="text-sm text-red-600">{msg.text}</p> : <p className="text-sm text-zinc-500">{t('加载中…')}</p>;

  const quick = (title: string, path: string, body: Record<string, unknown>, method = 'PUT', danger = false) =>
    setAct({ title, danger, run: (reason) => api<AdminAiRoles>(method, path, { ...body, reason }) });

  return (
    <div className="space-y-6">
      {msg ? <p className={`text-sm ${msg.error ? 'text-red-600' : 'text-emerald-700 dark:text-emerald-400'}`}>{msg.text}</p> : null}
      <section className="mw-card overflow-x-auto p-0">
        <div className="flex items-center px-4 py-3">
          <h2 className="text-sm font-medium">{t`系统角色（${v.roles.length}）`}</h2>
          <button className={`${primary} ml-auto`} onClick={() => setEdit({ id: null, draft: { ...EMPTY } })}>
            {t('新建角色')}
          </button>
        </div>
        <table className="w-full min-w-[860px] text-sm">
          <thead>
            <tr className="border-y border-zinc-200 text-left text-xs text-zinc-500 dark:border-zinc-800">
              <th className="px-4 py-2 font-normal">{t('角色')}</th>
              <th className="px-2 py-2 font-normal">{t('状态')}</th>
              <th className="px-2 py-2 text-right font-normal">{t('版本')}</th>
              <th className="px-2 py-2 text-right font-normal" title={t('开启这个角色的群数')}>
                {t('群')}
              </th>
              <th className="px-2 py-2 text-right font-normal" title={t('定制了这个角色的用户数')}>
                {t('定制')}
              </th>
              <th className="px-2 py-2 text-right font-normal">{t('近 30 天调用')}</th>
              <th className="px-4 py-2 text-right font-normal">{t('操作')}</th>
            </tr>
          </thead>
          <tbody>
            {v.roles.map((r) => (
              <tr key={r.id} className={`border-b border-zinc-100 dark:border-zinc-800/60 ${r.status === 'disabled' ? 'opacity-50' : ''}`}>
                <td className="px-4 py-2">
                  <div className="flex items-center gap-2">
                    <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: r.color }} />
                    <span className="font-medium">{r.name_zh}</span>
                    <span className="text-xs text-zinc-500">{r.name_en}</span>
                    {r.is_default ? <span className="rounded bg-emerald-100 px-1.5 text-[11px] text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">{t('新群缺省')}</span> : null}
                    {r.seed_key ? <span className="rounded bg-zinc-100 px-1.5 text-[11px] text-zinc-500 dark:bg-zinc-800">{r.edited ? t('出厂 · 已修改') : t('出厂')}</span> : null}
                  </div>
                  <div className="mt-0.5 max-w-md truncate pl-5 text-xs text-zinc-500">{r.desc_zh}</div>
                </td>
                <td className="px-2 py-2 text-xs">{r.status === 'active' ? t('已启用') : <span className="text-amber-700 dark:text-amber-400">{t('已停用')}</span>}</td>
                <td className="px-2 py-2 text-right tabular-nums">v{r.version}</td>
                <td className="px-2 py-2 text-right tabular-nums">{r.groups}</td>
                <td className="px-2 py-2 text-right tabular-nums">{r.customs}</td>
                <td className="px-2 py-2 text-right tabular-nums">{r.calls_30d}</td>
                <td className="px-4 py-2">
                  <div className="flex flex-wrap justify-end gap-1">
                    <button className={btn} onClick={() => setEdit({ id: r.id, draft: { name_zh: r.name_zh, name_en: r.name_en, desc_zh: r.desc_zh, desc_en: r.desc_en, prompt_zh: r.prompt_zh, prompt_en: r.prompt_en, color: r.color } })}>
                      {t('编辑')}
                    </button>
                    {r.status === 'active' && !r.is_default ? (
                      <button className={btn} onClick={() => quick(t`把“${r.name_zh}”设为新群缺省角色`, `/v1/admin/roles/${r.id}`, { is_default: true })}>
                        {t('设为缺省')}
                      </button>
                    ) : null}
                    {r.status === 'active' ? (
                      !r.is_default ? (
                        <button className={btn} onClick={() => quick(t`停用“${r.name_zh}”（群里不再出现，用户的定制保留）`, `/v1/admin/roles/${r.id}`, { status: 'disabled' })}>
                          {t('停用')}
                        </button>
                      ) : null
                    ) : (
                      <button className={btn} onClick={() => quick(t`启用“${r.name_zh}”`, `/v1/admin/roles/${r.id}`, { status: 'active' })}>
                        {t('启用')}
                      </button>
                    )}
                    {r.seed_key && r.edited ? (
                      <button className={btn} onClick={() => quick(t`把“${r.name_zh}”恢复为出厂内容`, `/v1/admin/roles/${r.id}/reset`, {}, 'POST')}>
                        {t('恢复出厂')}
                      </button>
                    ) : null}
                    {!r.is_default ? (
                      <button
                        className={`${btn} text-red-600`}
                        disabled={r.groups > 0 || r.customs > 0}
                        title={r.groups > 0 || r.customs > 0 ? t('有群开启或用户定制的角色只能停用') : undefined}
                        onClick={() => quick(t`删除“${r.name_zh}”（不能撤销）`, `/v1/admin/roles/${r.id}/delete`, {}, 'POST', true)}
                      >
                        {t('删除')}
                      </button>
                    ) : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="mw-card">
        <h2 className="text-sm font-medium">{t('基本规则（所有角色通用，写在代码里，这里只能查看）')}</h2>
        <div className="mt-2 grid gap-4 md:grid-cols-2">
          {(['zh', 'en'] as Lang[]).map((l) => (
            <ol key={l} className="list-decimal space-y-1 pl-5 text-xs text-zinc-600 dark:text-zinc-400">
              {roleRules(l).map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ol>
          ))}
        </div>
      </section>

      <section className="mw-card">
        <h2 className="text-sm font-medium">{t('修改记录')}</h2>
        {v.log.length ? (
          <table className="mt-2 w-full text-sm">
            <tbody>
              {v.log.map((l, i) => (
                <tr key={i} className="border-t border-zinc-100 dark:border-zinc-800/60">
                  <td className="py-1.5 pr-3 text-xs whitespace-nowrap text-zinc-500">{new Date(l.created_at).toLocaleString()}</td>
                  <td className="py-1.5 pr-3 whitespace-nowrap">{actionName(l.action)}</td>
                  <td className="py-1.5 pr-3">{l.name}</td>
                  <td className="py-1.5 pr-3 text-zinc-600 dark:text-zinc-400">{l.reason}</td>
                  <td className="py-1.5 text-right text-xs text-zinc-500">{l.operator ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="mt-2 text-xs text-zinc-500">{t('还没有修改记录')}</p>
        )}
      </section>

      {edit ? (
        <RoleEditor
          id={edit.id}
          initial={edit.draft}
          onClose={() => setEdit(null)}
          onSaved={(nv) => {
            setV(nv);
            setEdit(null);
            setMsg({ text: t('已保存，立即生效') });
          }}
        />
      ) : null}
      {act ? (
        <ReasonDialog
          title={act.title}
          danger={act.danger}
          onClose={() => setAct(null)}
          onConfirm={async (reason) => {
            const nv = await act.run(reason);
            setV(nv);
            setAct(null);
            setMsg({ text: t('已保存，立即生效') });
          }}
        />
      ) : null}
    </div>
  );
}

function Modal({ children, onClose, wide }: { children: React.ReactNode; onClose: () => void; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:items-center" onClick={onClose}>
      <div className={`mw-pop w-full ${wide ? 'max-w-5xl' : 'max-w-md'} p-5`} onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}

/** 需要填原因的操作（启用 / 停用 / 设为缺省 / 恢复出厂 / 删除） */
function ReasonDialog({ title, danger, onClose, onConfirm }: { title: string; danger?: boolean; onClose: () => void; onConfirm: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal onClose={onClose}>
      <h3 className="font-medium">{title}</h3>
      <input autoFocus className={`${input} mt-3`} value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder={t('原因（必填，记录在修改记录里）')} />
      {err ? <p className="mt-2 text-sm text-red-600">{err}</p> : null}
      <div className="mt-4 flex justify-end gap-2">
        <button className={btn} onClick={onClose}>
          {t('取消')}
        </button>
        <button
          className={danger ? 'rounded-md bg-red-600 px-4 py-1.5 text-sm font-medium text-white disabled:opacity-40' : primary}
          disabled={busy || !reason.trim()}
          onClick={async () => {
            setBusy(true);
            setErr(null);
            try {
              await onConfirm(reason.trim());
            } catch (e) {
              setErr(e instanceof Error ? e.message : String(e));
              setBusy(false);
            }
          }}
        >
          {t('确定')}
        </button>
      </div>
    </Modal>
  );
}

/** 新建 / 编辑系统角色：中英文名称、说明、角色设定；右侧预览完整提示词 */
function RoleEditor({ id, initial, onClose, onSaved }: { id: string | null; initial: Draft; onClose: () => void; onSaved: (v: AdminAiRoles) => void }) {
  const [d, setD] = useState<Draft>(initial);
  const [reason, setReason] = useState('');
  const [lang, setLang] = useState<Lang>('zh');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof Draft, val: string) => setD((x) => ({ ...x, [k]: val }));
  const changed = JSON.stringify(d) !== JSON.stringify(initial);
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      onSaved(id ? await api<AdminAiRoles>('PUT', `/v1/admin/roles/${id}`, { ...d, reason: reason.trim() }) : await api<AdminAiRoles>('POST', '/v1/admin/roles', { ...d, reason: reason.trim() }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  const field = (k: keyof Draft, label: string, max: number, placeholder?: string) => (
    <label className="block text-xs text-zinc-500">
      {label}
      <input className={`${input} mt-1`} value={d[k]} maxLength={max} onChange={(e) => set(k, e.target.value)} placeholder={placeholder} />
    </label>
  );
  const area = (k: 'prompt_zh' | 'prompt_en', label: string) => (
    <label className="block text-xs text-zinc-500">
      <span className="flex">
        {label}
        <span className={`ml-auto tabular-nums ${d[k].length > ROLE_PROMPT_MAX ? 'text-red-600' : ''}`}>
          {d[k].length} / {ROLE_PROMPT_MAX}
        </span>
      </span>
      <textarea className={`${input} mt-1 min-h-[150px] leading-relaxed`} value={d[k]} onChange={(e) => set(k, e.target.value)} />
    </label>
  );
  return (
    <Modal onClose={onClose} wide>
      <h3 className="font-medium">{id ? t`编辑系统角色“${initial.name_zh}”` : t('新建系统角色')}</h3>
      <div className="mt-3 grid gap-5 md:grid-cols-2">
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            {field('name_zh', t('中文名称（@ 时用）'), ROLE_NAME_MAX, t('如：采购顾问'))}
            {field('name_en', t('英文名称'), ROLE_NAME_MAX, 'Procurement Advisor')}
            {field('desc_zh', t('中文说明'), ROLE_DESC_MAX)}
            {field('desc_en', t('英文说明'), ROLE_DESC_MAX)}
          </div>
          <div className="text-xs text-zinc-500">
            {t('标识色')}
            <div className="mt-1 flex flex-wrap gap-1.5">
              {ROLE_COLORS.map((c) => (
                <button key={c} aria-label={c} onClick={() => set('color', c)} className={`h-6 w-6 rounded-full ${d.color === c ? 'ring-2 ring-zinc-900 ring-offset-2 dark:ring-white dark:ring-offset-zinc-900' : ''}`} style={{ background: c }} />
              ))}
            </div>
          </div>
          {area('prompt_zh', t('角色设定（中文，必填）'))}
          {area('prompt_en', t('角色设定（英文，AI 用英文回复的群使用；空则用中文版）'))}
          <p className="text-xs text-zinc-500">{t('写清“看什么、查什么、怎么输出”。修改角色设定后版本号加 1，定制过这个角色的用户会看到“默认提示词已更新”。')}</p>
        </div>
        <div>
          <div className="flex items-center text-xs text-zinc-500">
            {t('完整提示词预览')}
            <span className="ml-auto flex gap-1">
              {(['zh', 'en'] as Lang[]).map((l) => (
                <button key={l} className={`${btn} ${lang === l ? 'bg-zinc-100 dark:bg-zinc-800' : ''}`} onClick={() => setLang(l)}>
                  {l === 'zh' ? '中文' : 'English'}
                </button>
              ))}
            </span>
          </div>
          <pre className="mt-1 max-h-[520px] overflow-y-auto rounded-md bg-zinc-50 p-3 text-xs whitespace-pre-wrap text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400">
            {rolePrompt({
              groupName: t('（群名）'),
              topic: t('（讨论主题）'),
              roleName: (lang === 'en' && d.name_en ? d.name_en : d.name_zh) || t('（角色名）'),
              setting: lang === 'en' && d.prompt_en ? d.prompt_en : d.prompt_zh,
              lang,
            })}
          </pre>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <input className={`${input} max-w-md flex-1`} value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder={t('修改原因（必填）')} />
        {err ? <span className="text-sm text-red-600">{err}</span> : null}
        <span className="ml-auto flex gap-2">
          <button className={btn} onClick={onClose}>
            {t('取消')}
          </button>
          <button className={primary} disabled={busy || !reason.trim() || !d.name_zh.trim() || !d.prompt_zh.trim() || (!!id && !changed)} onClick={() => void save()}>
            {t('保存')}
          </button>
        </span>
      </div>
    </Modal>
  );
}
