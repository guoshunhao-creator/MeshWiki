import { useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../i18n';
import { useLive, useStore, type OrgOp, type OrgSnapshot } from '../store';
import { ConfirmButton } from './ConfirmButton';

/**
 * 知识组织界面：领域 → 主题 → 会话（均为多对多，类似标签）。
 * 用户操作：把会话加入主题 / 从主题移出到未归类；把主题加入领域 / 从领域移出；新建、改名、删除。
 */

export type OrgSelection = { kind: 'all' } | { kind: 'unassigned' } | { kind: 'topic'; id: string } | { kind: 'domain'; id: string };

/** 当前组织状态与常用查询；加载中为 undefined，store 不支持时为 null */
export function useOrg(): OrgView | null | undefined {
  const snap = useLive((s) => (s.orgSnapshot ? s.orgSnapshot() : Promise.resolve(null)), []);
  return useMemo(() => (snap === undefined ? undefined : snap ? new OrgView(snap) : null), [snap]);
}

export class OrgView {
  constructor(readonly s: OrgSnapshot) {}
  topicName = (id: string) => this.s.topics.find((t) => t.id === id)?.name ?? '';
  domainName = (id: string) => this.s.domains.find((d) => d.id === id)?.name ?? '';
  /** 会话所属主题 */
  topicsOf(sourceId: string) {
    const ids = new Set(this.s.topicMembers.filter((m) => m.source_id === sourceId && m.state === 'in').map((m) => m.topic_id));
    return this.s.topics.filter((t) => ids.has(t.id));
  }
  /** 主题内的会话 */
  sourcesOf(topicId: string) {
    return new Set(this.s.topicMembers.filter((m) => m.topic_id === topicId && m.state === 'in').map((m) => m.source_id));
  }
  /** 主题所属领域 */
  domainsOf(topicId: string) {
    const ids = new Set(this.s.domainMembers.filter((m) => m.topic_id === topicId && m.state === 'in').map((m) => m.domain_id));
    return this.s.domains.filter((d) => ids.has(d.id));
  }
  /** 领域内的主题 */
  topicsOfDomain(domainId: string) {
    const ids = new Set(this.s.domainMembers.filter((m) => m.domain_id === domainId && m.state === 'in').map((m) => m.topic_id));
    return this.s.topics.filter((t) => ids.has(t.id));
  }
  /** 已归入任一主题的会话 */
  assigned() {
    const live = new Set(this.s.topics.map((t) => t.id));
    return new Set(this.s.topicMembers.filter((m) => m.state === 'in' && live.has(m.topic_id)).map((m) => m.source_id));
  }
  /** 按选择筛选会话；all 返回 null 表示不筛选 */
  sourceFilter(sel: OrgSelection): ((sourceId: string) => boolean) | null {
    if (sel.kind === 'all') return null;
    if (sel.kind === 'unassigned') {
      const a = this.assigned();
      return (id) => !a.has(id);
    }
    if (sel.kind === 'topic') {
      const set = this.sourcesOf(sel.id);
      return (id) => set.has(id);
    }
    const set = new Set(this.topicsOfDomain(sel.id).flatMap((t) => [...this.sourcesOf(t.id)]));
    return (id) => set.has(id);
  }
}

/** 运行组织操作 */
export function useOrgRun() {
  const store = useStore();
  return store.orgRun ? (op: OrgOp) => store.orgRun!(op) : null;
}

const CHIP = 'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs';

/** 选择器：从已有项中选一个，或输入新名称新建 */
export function OrgPicker({
  label,
  options,
  onPick,
  onCreate,
  createLabel,
}: {
  label: string;
  options: Array<{ id: string; name: string }>;
  onPick: (id: string) => void;
  onCreate: (name: string) => void;
  createLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const term = q.trim();
  const shown = options.filter((o) => o.name.toLowerCase().includes(term.toLowerCase()));
  const exact = options.some((o) => o.name === term);
  const done = () => {
    setOpen(false);
    setQ('');
  };
  return (
    <span ref={ref} className="relative inline-block">
      <button className={`${CHIP} border-dashed border-zinc-300 text-zinc-500 hover:border-zinc-500 hover:text-zinc-800 dark:border-zinc-700 dark:hover:text-zinc-200`} onClick={() => setOpen((v) => !v)}>
        ＋ {label}
      </button>
      {open ? (
        <div className="absolute left-0 z-30 mt-1 w-64 rounded-md border border-zinc-200 bg-white p-1.5 text-sm shadow-lg dark:border-zinc-800 dark:bg-zinc-900">
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && term && !exact) {
                onCreate(term);
                done();
              }
              if (e.key === 'Escape') done();
            }}
            placeholder={t('搜索或输入新名称…')}
            className="mb-1 w-full rounded border border-zinc-200 bg-transparent px-2 py-1 text-xs outline-none focus:border-zinc-400 dark:border-zinc-700"
          />
          <div className="max-h-56 overflow-y-auto">
            {shown.map((o) => (
              <button
                key={o.id}
                className="block w-full truncate rounded px-2 py-1 text-left text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800"
                onClick={() => {
                  onPick(o.id);
                  done();
                }}
              >
                {o.name}
              </button>
            ))}
            {term && !exact ? (
              <button
                className="block w-full truncate rounded px-2 py-1 text-left text-xs text-sky-700 hover:bg-zinc-100 dark:text-sky-400 dark:hover:bg-zinc-800"
                onClick={() => {
                  onCreate(term);
                  done();
                }}
              >
                {createLabel}「{term}」
              </button>
            ) : null}
            {!shown.length && !term ? <div className="px-2 py-1 text-xs text-zinc-400">{t('还没有，输入名称新建')}</div> : null}
          </div>
        </div>
      ) : null}
    </span>
  );
}

/** 标签：点名称跳转，✕ 移出 */
function Chip({ name, color, onOpen, onRemove, removeTitle }: { name: string; color: string; onOpen?: () => void; onRemove?: () => void; removeTitle: string }) {
  return (
    <span className={`${CHIP} ${color}`}>
      <button onClick={onOpen} className="max-w-48 truncate hover:underline" disabled={!onOpen}>
        {name}
      </button>
      {onRemove ? (
        <button onClick={onRemove} title={removeTitle} className="opacity-60 hover:opacity-100">
          ✕
        </button>
      ) : null}
    </span>
  );
}

const TOPIC_COLOR = 'border-teal-200 bg-teal-50 text-teal-800 dark:border-teal-900 dark:bg-teal-950/40 dark:text-teal-300';
const DOMAIN_COLOR = 'border-orange-200 bg-orange-50 text-orange-800 dark:border-orange-900 dark:bg-orange-950/40 dark:text-orange-300';

/** 会话页：所属主题（可移出），加入主题 */
export function SourceTopics({ sourceId, onSelect }: { sourceId: string; onSelect?: (sel: OrgSelection) => void }) {
  const org = useOrg();
  const run = useOrgRun();
  if (!org || !run) return null;
  const mine = org.topicsOf(sourceId);
  const others = org.s.topics.filter((t) => !mine.some((m) => m.id === t.id));
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
      <span className="text-zinc-500">{t('主题')}</span>
      {mine.map((tp) => (
        <Chip
          key={tp.id}
          name={tp.name}
          color={TOPIC_COLOR}
          onOpen={onSelect ? () => onSelect({ kind: 'topic', id: tp.id }) : undefined}
          onRemove={() => void run({ level: 'topic', op: 'exclude', id: tp.id, member: sourceId })}
          removeTitle={t('从这个主题移出（自动整理不会再加回）')}
        />
      ))}
      <OrgPicker
        label={t('加入主题')}
        options={others}
        createLabel={t('新建主题')}
        onPick={(id) => void run({ level: 'topic', op: 'add', id, member: sourceId })}
        onCreate={async (name) => {
          const id = await run({ level: 'topic', op: 'create', name });
          if (id) await run({ level: 'topic', op: 'add', id, member: sourceId });
        }}
      />
    </div>
  );
}

/** 可改名的标题 */
function EditableName({ name, onSave }: { name: string; onSave: (n: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(name);
  useEffect(() => setV(name), [name]);
  if (!editing)
    return (
      <button className="min-w-0 truncate text-left text-sm font-semibold hover:underline" title={t('点击改名')} onClick={() => setEditing(true)}>
        {name}
      </button>
    );
  const save = () => {
    setEditing(false);
    if (v.trim() && v.trim() !== name) onSave(v.trim());
    else setV(name);
  };
  return (
    <input
      autoFocus
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === 'Enter') save();
        if (e.key === 'Escape') {
          setV(name);
          setEditing(false);
        }
      }}
      className="min-w-0 flex-1 rounded border border-zinc-300 bg-transparent px-1.5 py-0.5 text-sm dark:border-zinc-700"
    />
  );
}

/** 左栏：领域 / 主题导航 */
export function OrgNav({ sel, onSelect, sourceIds }: { sel: OrgSelection; onSelect: (s: OrgSelection) => void; sourceIds: string[] }) {
  const org = useOrg();
  const run = useOrgRun();
  const [open, setOpen] = useState(true);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  if (!org || !run) return null;
  const known = new Set(sourceIds);
  const count = (topicId: string) => [...org.sourcesOf(topicId)].filter((id) => known.has(id)).length;
  const assigned = org.assigned();
  const unassigned = sourceIds.filter((id) => !assigned.has(id)).length;
  const inDomain = new Set(org.s.domainMembers.filter((m) => m.state === 'in').map((m) => m.topic_id));
  const looseTopics = org.s.topics.filter((t) => !inDomain.has(t.id));
  const item = (active: boolean) => `flex w-full items-center gap-1.5 rounded px-2 py-0.5 text-left text-xs ${active ? 'bg-zinc-200 font-medium dark:bg-zinc-800' : 'hover:bg-zinc-100 dark:hover:bg-zinc-900'}`;
  const isSel = (s: OrgSelection) => JSON.stringify(s) === JSON.stringify(sel);
  const topicRow = (t: { id: string; name: string }, indent: boolean) => (
    <button key={t.id} className={`${item(isSel({ kind: 'topic', id: t.id }))} ${indent ? 'pl-6' : ''}`} onClick={() => onSelect({ kind: 'topic', id: t.id })}>
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-teal-500" />
      <span className="truncate">{t.name}</span>
      <span className="ml-auto text-zinc-400">{count(t.id)}</span>
    </button>
  );
  return (
    <div className="shrink-0 border-b border-zinc-200 px-2 py-1.5 dark:border-zinc-800">
      <div className="flex items-center gap-2 px-1">
        <button className="text-xs font-medium text-zinc-600 dark:text-zinc-400" onClick={() => setOpen((v) => !v)}>
          {open ? '▾' : '▸'} {t('领域与主题')}
        </button>
        {open ? (
          <span className="ml-auto flex gap-2 text-xs">
            <button className="text-sky-700 hover:underline dark:text-sky-400" onClick={async () => {
              const id = await run({ level: 'topic', op: 'create', name: t('新主题') });
              if (id) onSelect({ kind: 'topic', id });
            }}>
              {t('＋主题')}
            </button>
            <button className="text-sky-700 hover:underline dark:text-sky-400" onClick={async () => {
              const id = await run({ level: 'domain', op: 'create', name: t('新领域') });
              if (id) onSelect({ kind: 'domain', id });
            }}>
              {t('＋领域')}
            </button>
          </span>
        ) : null}
      </div>
      {open ? (
        <div className="mt-1 max-h-[35vh] space-y-0.5 overflow-y-auto">
          <button className={item(sel.kind === 'all')} onClick={() => onSelect({ kind: 'all' })}>
            {t('全部会话')}<span className="ml-auto text-zinc-400">{sourceIds.length}</span>
          </button>
          <button className={item(sel.kind === 'unassigned')} onClick={() => onSelect({ kind: 'unassigned' })}>
            {t('未归类')}<span className="ml-auto text-zinc-400">{unassigned}</span>
          </button>
          {org.s.domains.map((d) => {
            const ts = org.topicsOfDomain(d.id);
            const ex = expanded.has(d.id);
            return (
              <div key={d.id}>
                <div className={item(isSel({ kind: 'domain', id: d.id }))}>
                  <button
                    className="w-3 text-zinc-400"
                    onClick={() =>
                      setExpanded((p) => {
                        const n = new Set(p);
                        if (n.has(d.id)) n.delete(d.id);
                        else n.add(d.id);
                        return n;
                      })
                    }
                  >
                    {ts.length ? (ex ? '▾' : '▸') : ''}
                  </button>
                  <button className="flex min-w-0 flex-1 items-center gap-1.5 text-left" onClick={() => onSelect({ kind: 'domain', id: d.id })}>
                    <span className="h-1.5 w-1.5 shrink-0 rounded-sm bg-orange-500" />
                    <span className="truncate">{d.name}</span>
                    <span className="ml-auto text-zinc-400">{ts.length} {t('个主题')}</span>
                  </button>
                </div>
                {ex ? ts.map((t) => topicRow(t, true)) : null}
              </div>
            );
          })}
          {looseTopics.map((t) => topicRow(t, false))}
        </div>
      ) : null}
    </div>
  );
}

/** 选中主题 / 领域时，列表上方的管理栏 */
export function OrgPanel({ sel, onSelect }: { sel: OrgSelection; onSelect: (s: OrgSelection) => void }) {
  const org = useOrg();
  const run = useOrgRun();
  if (!org || !run || (sel.kind !== 'topic' && sel.kind !== 'domain')) return null;
  const level = sel.kind;
  const g = level === 'topic' ? org.s.topics.find((t) => t.id === sel.id) : org.s.domains.find((d) => d.id === sel.id);
  if (!g) return null;
  return (
    <div className="shrink-0 space-y-1.5 border-b border-zinc-200 bg-zinc-50 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900/40">
      <div className="flex items-center gap-2">
        <span className={`${CHIP} ${level === 'topic' ? TOPIC_COLOR : DOMAIN_COLOR}`}>{level === 'topic' ? t('主题') : t('领域')}</span>
        <EditableName name={g.name} onSave={(name) => void run({ level, op: 'rename', id: g.id, name })} />
        <span className="ml-auto">
          <ConfirmButton
            label={t('删除')}
            className="text-xs text-zinc-400 hover:text-red-600"
            message={level === 'topic' ? t('删除这个主题？会话本身不受影响。') : t('删除这个领域？主题本身不受影响。')}
            onConfirm={async () => {
              await run({ level, op: 'remove', id: g.id });
              onSelect({ kind: 'all' });
            }}
          />
        </span>
      </div>
      {g.name_source === 'auto' && g.keywords.length ? <div className="text-xs text-zinc-400">{t('自动整理生成，可点击名称改名')}</div> : null}
      {level === 'topic' ? (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-zinc-500">{t('领域')}</span>
          {org.domainsOf(g.id).map((d) => (
            <Chip
              key={d.id}
              name={d.name}
              color={DOMAIN_COLOR}
              onOpen={() => onSelect({ kind: 'domain', id: d.id })}
              onRemove={() => void run({ level: 'domain', op: 'exclude', id: d.id, member: g.id })}
              removeTitle={t('把这个主题从该领域移出')}
            />
          ))}
          <OrgPicker
            label={t('加入领域')}
            options={org.s.domains.filter((d) => !org.domainsOf(g.id).some((x) => x.id === d.id))}
            createLabel={t('新建领域')}
            onPick={(id) => void run({ level: 'domain', op: 'add', id, member: g.id })}
            onCreate={async (name) => {
              const id = await run({ level: 'domain', op: 'create', name });
              if (id) await run({ level: 'domain', op: 'add', id, member: g.id });
            }}
          />
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-zinc-500">{t('主题')}</span>
          {org.topicsOfDomain(g.id).map((tp) => (
            <Chip
              key={tp.id}
              name={tp.name}
              color={TOPIC_COLOR}
              onOpen={() => onSelect({ kind: 'topic', id: tp.id })}
              onRemove={() => void run({ level: 'domain', op: 'exclude', id: g.id, member: tp.id })}
              removeTitle={t('把这个主题从领域中移出')}
            />
          ))}
          <OrgPicker
            label={t('加入主题')}
            options={org.s.topics.filter((t) => !org.topicsOfDomain(g.id).some((x) => x.id === t.id))}
            createLabel={t('新建主题')}
            onPick={(id) => void run({ level: 'domain', op: 'add', id: g.id, member: id })}
            onCreate={async (name) => {
              const id = await run({ level: 'topic', op: 'create', name });
              if (id) await run({ level: 'domain', op: 'add', id: g.id, member: id });
            }}
          />
        </div>
      )}
    </div>
  );
}
