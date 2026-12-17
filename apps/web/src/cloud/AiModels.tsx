import { useEffect, useState } from 'react';
import { t, tx } from '../i18n';
import { fmtBeans, perUseCents, type AiModelInfo, type AiPreset, type PlatformModelInfo } from '@meshwiki/schema';
import { api } from './api';

/**
 * 账号页 → 我的 AI 模型：添加自己的大模型与 API Key，在 MeshChat 群设置里选择使用。
 * API Key 加密保存在服务器，只显示末 4 位；用自备模型的 AI 回复与纪要不占套餐次数。
 */
export function AiModels() {
  const [presets, setPresets] = useState<AiPreset[]>([]);
  const [models, setModels] = useState<AiModelInfo[] | null>(null);
  const [platform, setPlatform] = useState<PlatformModelInfo[] | null>(null);
  const [editing, setEditing] = useState<AiModelInfo | 'new' | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = async () => setModels((await api<{ models: AiModelInfo[] }>('GET', '/v1/me/ai-models')).models);
  useEffect(() => {
    void api<{ presets: AiPreset[] }>('GET', '/v1/ai/presets').then((r) => setPresets(r.presets));
    void api<{ models: PlatformModelInfo[] }>('GET', '/v1/ai/platform-models').then((r) => setPlatform(r.models), () => setPlatform([]));
    void load().catch((e) => setErr(e instanceof Error ? e.message : String(e)));
  }, []);

  const test = async (id: string) => {
    setTesting(id);
    try {
      await api('POST', `/v1/me/ai-models/${id}/test`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
    await load();
    setTesting(null);
  };

  const presetLabel = (id: string) => tx(presets.find((p) => p.id === id)?.label ?? id);

  return (
    <>
    <section>
      <h2 className="text-sm font-medium">{t('平台提供的 AI 模型')}</h2>
      <p className="mt-1 text-xs text-zinc-500">{t('注册后即可直接使用，不需要 API Key。新建的群缺省使用标注“缺省”的模型，群主可以在 MeshChat 的“群信息与设置 → AI 模型”里切换。免费模型的使用次数计入套餐的每月 AI 次数；付费模型由 @AI 的人付MESH豆。')}</p>
      <ul className="mt-2 divide-y divide-zinc-200 rounded-lg border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
        {platform?.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-x-2 px-4 py-3">
            <span className="font-medium">{p.name}</span>
            <span className="text-xs text-zinc-500">{p.model}</span>
            {p.default ? <span className="rounded border border-sky-300 bg-sky-50 px-1.5 text-[11px] leading-4 text-sky-700 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-300">{t('缺省')}</span> : null}
            {p.price ? (
              <span className="ml-auto text-xs text-amber-700 dark:text-amber-400">{t`付费：${fmtBeans(perUseCents(p.price) / 100)} 豆/次（提问者付）`}</span>
            ) : (
              <span className="ml-auto text-xs text-emerald-700 dark:text-emerald-400">{t('可直接使用')}</span>
            )}
          </li>
        ))}
        {platform && !platform.length ? <li className="px-4 py-3 text-xs text-zinc-500">{t('服务器尚未配置平台模型，暂时只能使用自备模型。')}</li> : null}
        {!platform ? <li className="px-4 py-3 text-xs text-zinc-500">{t('加载中…')}</li> : null}
      </ul>
    </section>
    <section>
      <div className="flex items-center">
        <h2 className="text-sm font-medium">{t('我的 AI 模型')}</h2>
        {!editing ? (
          <button onClick={() => setEditing('new')} className="ml-auto text-xs text-sky-700 hover:underline dark:text-sky-400">
            {t('＋ 添加模型')}
          </button>
        ) : null}
      </div>
      <p className="mt-1 text-xs text-zinc-500">
        {t('添加自己的大模型和 API Key 后，可以在 MeshChat 的“群信息与设置”里为你建的群选择使用。用自备模型的 AI 回复和纪要不占套餐次数，费用由你的 API Key 承担。API Key 加密保存，只显示末 4 位。')}
      </p>
      {err ? <p className="mt-2 text-xs text-red-600">{err}</p> : null}

      {editing ? (
        <ModelForm
          presets={presets}
          platform={platform ?? []}
          initial={editing === 'new' ? null : editing}
          onCancel={() => setEditing(null)}
          onSaved={async (m) => {
            setEditing(null);
            await load();
            void test(m.id);
          }}
        />
      ) : null}

      <ul className="mt-2 divide-y divide-zinc-200 rounded-lg border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
        {models?.map((m) => (
          <li key={m.id} className="px-4 py-3">
            <div className="flex flex-wrap items-center gap-x-2">
              <span className="font-medium">{m.name}</span>
              <span className="text-xs text-zinc-500">
                {presetLabel(m.preset)} · {m.model} · Key {m.key_hint}
              </span>
              {m.group_count ? <span className="text-xs text-violet-700 dark:text-violet-300">{t`用于 ${m.group_count} 个群`}</span> : null}
            </div>
            <div className="mt-1 text-xs">
              {testing === m.id ? (
                <span className="text-zinc-500">{t('正在测试连接…')}</span>
              ) : m.last_test ? (
                <span className={m.last_test.ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600'}>
                  {m.last_test.ok ? t('✓ 连接正常：') : t('✗ 连接失败：')}
                  {tx(m.last_test.message)}
                </span>
              ) : (
                <span className="text-zinc-400">{t('尚未测试')}</span>
              )}
            </div>
            <div className="mt-2 flex gap-3 text-xs">
              <button disabled={testing === m.id} onClick={() => void test(m.id)} className="text-sky-700 hover:underline disabled:opacity-50 dark:text-sky-400">
                {t('测试连接')}
              </button>
              <button onClick={() => setEditing(m)} className="text-sky-700 hover:underline dark:text-sky-400">
                {t('修改')}
              </button>
              {confirmDel === m.id ? (
                <span className="text-red-600">
                  {m.group_count ? t`${m.group_count} 个群将改回默认模型。` : ''}
                  {t('确定删除？')}
                  <button
                    onClick={async () => {
                      await api('DELETE', `/v1/me/ai-models/${m.id}`);
                      setConfirmDel(null);
                      await load();
                    }}
                    className="ml-2 font-medium underline"
                  >
                    {t('删除')}
                  </button>
                  <button onClick={() => setConfirmDel(null)} className="ml-2 text-zinc-500 underline">
                    {t('取消')}
                  </button>
                </span>
              ) : (
                <button onClick={() => setConfirmDel(m.id)} className="text-red-600 hover:underline">
                  {t('删除')}
                </button>
              )}
            </div>
          </li>
        ))}
        {models && !models.length && !editing ? <li className="px-4 py-3 text-xs text-zinc-500">{t('还没有添加。不添加时，群聊使用平台提供的默认模型。')}</li> : null}
      </ul>
    </section>
    </>
  );
}

/** 模型名比较：忽略大小写与首尾空白 */
const sameModel = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function ModelForm({ presets, platform, initial, onCancel, onSaved }: { presets: AiPreset[]; platform: PlatformModelInfo[]; initial: AiModelInfo | null; onCancel: () => void; onSaved: (m: AiModelInfo) => void }) {
  const first = presets.find((p) => p.id === (initial?.preset ?? 'gemini')) ?? presets[0];
  const [preset, setPreset] = useState(initial?.preset ?? first?.id ?? 'custom');
  const [name, setName] = useState(initial?.name ?? (first ? t`我的 ${tx(first.label)}` : ''));
  const [baseUrl, setBaseUrl] = useState(initial?.base_url ?? first?.baseUrl ?? '');
  const [model, setModel] = useState(initial?.model ?? first?.models[0] ?? '');
  const [key, setKey] = useState('');
  const [extra, setExtra] = useState(initial?.extra_body ? JSON.stringify(initial.extra_body) : first?.extraBody ? JSON.stringify(first.extraBody) : '');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const p = presets.find((x) => x.id === preset);
  // 常用模型用下拉选择；其他模型手动填写
  const [manual, setManual] = useState(!!initial && !p?.models.includes(initial.model));

  const choose = (id: string) => {
    const np = presets.find((x) => x.id === id);
    setPreset(id);
    if (!np) return;
    setBaseUrl(np.baseUrl);
    setModel(np.models[0] ?? '');
    setManual(false);
    setExtra(np.extraBody ? JSON.stringify(np.extraBody) : '');
    if (!initial) setName(t`我的 ${tx(np.label)}`);
  };

  const input = 'mt-1 w-full rounded-md border border-zinc-300 bg-transparent px-3 py-1.5 text-sm dark:border-zinc-700';
  return (
    <form
      className="mt-3 space-y-3 rounded-lg border border-sky-200 p-4 text-sm dark:border-sky-900"
      onSubmit={async (e) => {
        e.preventDefault();
        setErr(null);
        let extraBody: Record<string, unknown> | null = null;
        if (extra.trim()) {
          try {
            extraBody = JSON.parse(extra) as Record<string, unknown>;
          } catch {
            return setErr(t('附加参数不是有效的 JSON'));
          }
        }
        setBusy(true);
        try {
          const body = { name, preset, base_url: baseUrl, model, api_key: key, extra_body: extraBody };
          onSaved(initial ? await api<AiModelInfo>('PUT', `/v1/me/ai-models/${initial.id}`, body) : await api<AiModelInfo>('POST', '/v1/me/ai-models', body));
        } catch (e2) {
          setErr(e2 instanceof Error ? e2.message : String(e2));
        } finally {
          setBusy(false);
        }
      }}
    >
      <h3 className="font-medium">{initial ? t('修改模型') : t('添加模型')}</h3>
      <label className="block">
        <span className="text-xs text-zinc-500">{t('服务商')}</span>
        <select value={preset} onChange={(e) => choose(e.target.value)} className={input}>
          {presets.map((x) => (
            <option key={x.id} value={x.id}>
              {tx(x.label)}
            </option>
          ))}
        </select>
      </label>
      {p?.note ? <p className="text-xs text-zinc-500">{tx(p.note)}</p> : null}
      <label className="block">
        <span className="text-xs text-zinc-500">{t('名称（在群设置里显示）')}</span>
        <input required maxLength={40} value={name} onChange={(e) => setName(e.target.value)} className={input} />
      </label>
      <label className="block">
        <span className="text-xs text-zinc-500">{t('接口地址（OpenAI 兼容，https）')}</span>
        <input required value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://…/v1" className={`${input} font-mono text-xs`} />
      </label>
      <label className="block">
        <span className="text-xs text-zinc-500">{t('模型名称')}</span>
        {p?.models.length ? (
          <select
            value={manual ? '' : model}
            onChange={(e) => {
              setManual(!e.target.value);
              setModel(e.target.value);
            }}
            className={`${input} font-mono text-xs`}
          >
            {p.models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
            <option value="">{t('其他（手动填写）')}</option>
          </select>
        ) : null}
        {manual || !p?.models.length ? <input required aria-label={t('模型名称')} value={model} onChange={(e) => setModel(e.target.value)} className={`${input} font-mono text-xs`} /> : null}
        {(() => {
          // 平台已提供同一个模型：提示不必自备 API Key（仍然允许添加，例如想用自己的额度）
          const dup = model ? platform.find((x) => sameModel(x.model, model)) : undefined;
          return dup ? (
            <span className="mt-1 block rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
              {dup.price ? t`平台已提供同一个模型「${dup.name}」（付费：${fmtBeans(perUseCents(dup.price) / 100)} 豆/次）。用自己的 API Key 则不扣豆、不占次数，费用由你的 Key 承担。` : t`平台已提供同一个模型「${dup.name}」，不需要自己的 API Key 也能直接使用。仍然添加的话，费用由你的 Key 承担、不占套餐次数。`}
            </span>
          ) : null;
        })()}
      </label>
      <label className="block">
        <span className="text-xs text-zinc-500">
          API Key{initial ? t`（当前 ${initial.key_hint}，留空则不修改）` : ''}
          {p?.keyUrl ? (
            <a href={p.keyUrl} target="_blank" rel="noreferrer" className="ml-2 text-sky-700 hover:underline dark:text-sky-400">
              {t('获取 API Key ↗')}
            </a>
          ) : null}
        </span>
        <input type="password" required={!initial} autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} className={`${input} font-mono text-xs`} />
      </label>
      <details>
        <summary className="cursor-pointer text-xs text-zinc-500">{t('高级：附加参数（JSON，可选）')}</summary>
        <textarea rows={2} value={extra} onChange={(e) => setExtra(e.target.value)} placeholder={t('如 {"reasoning_effort":"low"}')} className={`${input} font-mono text-xs`} />
      </details>
      {err ? <p className="text-xs text-red-600">{err}</p> : null}
      <div className="flex gap-2">
        <button disabled={busy} className="rounded-md bg-sky-600 px-4 py-1.5 text-white disabled:opacity-50">
          {busy ? t('保存中…') : t('保存并测试连接')}
        </button>
        <button type="button" onClick={onCancel} className="rounded-md border border-zinc-300 px-4 py-1.5 dark:border-zinc-700">
          {t('取消')}
        </button>
      </div>
    </form>
  );
}
