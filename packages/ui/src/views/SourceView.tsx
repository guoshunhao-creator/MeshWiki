import { useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../i18n';
import { originOf, type QAUnit, type SourceRecord } from '@meshwiki/schema';
import { Markdown } from '../markdown/Markdown';
import { METHOD_LABEL, PLATFORM_LABEL, timeAgo } from '../labels';
import { useLive, useStore } from '../store';
import { useTermHighlight } from '../highlight';
import { branchPoints, chatTimeRange, chatTimes, childrenOf, deepestLeaf, pathToLeaf, siblingsOf } from '../thread';
import { docToMarkdown, type ExportDoc } from '../export-doc';
import { composeFollowUpPrompt, type PromptItem } from '../followup';
import { OriginBadge, PlatformBadge, QUESTION_GAP, QuestionBlock, RoleTag } from './common';
import { ConfirmButton } from './ConfirmButton';
import { EditableTitle } from './EditableTitle';
import { PdfButton } from './PdfButton';
import { SourceTopics, type OrgSelection } from './Org';
import { CopyButton, FollowUpMenu, StickyToolbar, TOOL_BTN, useToast } from './Toolbar';

/** 回答是否按 ChatGPT 生成式 UI 渲染（旧数据的格式标记可能缺失，所以按平台判断） */
const isGenUi = (u: QAUnit, source: SourceRecord) => u.role !== 'user' && (u.content_format !== 'markdown' || source.platform === 'chatgpt');

const alive = (u: QAUnit) => u.deleted_at === null;
/** 每一问在页面中的元素 id（搜索定位用） */
const unitDomId = (id: string) => `mw-unit-${id}`;
const FLASH = 'rounded-lg ring-2 ring-amber-400 ring-offset-4 ring-offset-white transition-shadow dark:ring-offset-zinc-950';

/** 工具栏摘要：按“问”计数；只有确实存在分支（编辑过提问 / 重新生成过回答）时才提分支 */
function turnSummary(shown: QAUnit[], units: QAUnit[]): string {
  const q = shown.filter((u) => u.role === 'user').length;
  const b = branchPoints(units);
  return b ? t`${q} 问 · 有 ${b} 处分支` : t`${q} 问`;
}
const DELETE_LINK = 'text-xs text-zinc-400 hover:text-red-600 dark:hover:text-red-400';

/**
 * 来源页：一个 AI 会话的完整原文，或一个网页的全部摘录。
 * onDeleted：整个来源被删除后调用（stoppedCapture 表示同时设为了不再采集）。
 * focusUnitId：定位到某一问（搜索结果跳转）：必要时切换到包含它的分支，滚动过去并短暂高亮。
 * highlight：在正文中高亮的搜索词。
 */
export function SourceView({
  source,
  onShare,
  onDeleted,
  focusUnitId,
  highlight,
  onOrgSelect,
}: {
  source: SourceRecord;
  onShare?: (sourceId: string) => void;
  onDeleted?: (r: { stoppedCapture: boolean }) => void;
  focusUnitId?: string | null;
  highlight?: string[];
  /** 点击主题标签时在左栏选中该主题 */
  onOrgSelect?: (sel: OrgSelection) => void;
}) {
  const articleRef = useRef<HTMLElement>(null);
  useTermHighlight(articleRef, highlight);
  const store = useStore();
  const units = useLive((s) => s.getUnits(source.id), [source.id, source.version]);
  const isClip = source.source_type === 'web_clip';
  // 用户可以切换分支查看；换了会话或平台当前分支变化时，回到平台当前分支
  const [leafId, setLeafId] = useState<string | null>(source.current_leaf_unit_id);
  useEffect(() => setLeafId(source.current_leaf_unit_id), [source.id, source.current_leaf_unit_id]);
  // 当前显示的内容（工具栏的“继续追问 / 复制”按显示的分支整理）
  const shown = useMemo(
    () => (!units ? [] : isClip ? units.filter(alive).sort((a, b) => a.created_at - b.created_at) : pathToLeaf(units, leafId).filter(alive)),
    [units, leafId, isClip],
  );
  const { say, node } = useToast();
  // 批量选择：会话按“问”（提问单元 ID），网页按摘录
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const togglePick = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const pickable = isClip ? shown : shown.filter((u) => u.role === 'user');
  const pickedUnits = () =>
    isClip ? shown.filter((u) => picked.has(u.id)) : shown.flatMap((u, i) => (u.role === 'user' && picked.has(u.id) ? turnOf(shown, i) : []));
  const endSelect = () => {
    setSelecting(false);
    setPicked(new Set());
  };

  // 定位：每个 focusUnitId 只处理一次（之后用户切换分支不会被拉回）
  const [flash, setFlash] = useState<string | null>(null);
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (!focusUnitId || !units || handled.current === focusUnitId) return;
    const target = units.find((u) => u.id === focusUnitId && alive(u));
    if (!target) return;
    if (!isClip && !pathToLeaf(units, leafId).some((u) => u.id === focusUnitId)) {
      setLeafId(deepestLeaf(units, focusUnitId));
      return; // 分支切换后再滚动
    }
    handled.current = focusUnitId;
    const raf = requestAnimationFrame(() => document.getElementById(unitDomId(focusUnitId))?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    setFlash(focusUnitId);
    const t = setTimeout(() => setFlash(null), 2500);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t);
    };
  }, [focusUnitId, units, leafId, isClip]);
  // 原始对话时间（网页摘录没有对话时间，只有保存时间）
  const times = useMemo(() => (isClip ? new Map<string, string>() : chatTimes(shown)), [shown, isClip]);
  const range = useMemo(() => (isClip ? null : chatTimeRange(shown)), [shown, isClip]);
  const items = (): PromptItem[] =>
    shown.filter((u) => u.content_md.trim()).map((u) => ({ role: u.role, content_md: u.content_md, genui: isGenUi(u, source), outcome: u.attempt_outcome }));
  const title = source.title || t('未命名会话');
  const origin = originOf(source);
  const from = isClip ? t('网页摘录') : PLATFORM_LABEL[source.platform];
  /** 导出（Markdown / PDF）：当前显示的分支 */
  const exportDoc = (): ExportDoc => ({
    title,
    meta: [
      {
        label: t('来源'),
        text: origin.kind === 'share' ? t`${from}（他人分享）` : from,
        link: origin.kind === 'share' ? { text: t('打开分享页'), url: origin.share_url } : { text: t('原文'), url: source.source_url },
      },
      ...(range ? [{ label: t('对话时间'), text: range }] : []),
    ],
    sections: [
      {
        items: shown
          .filter((u) => u.content_md.trim())
          .map((u) => ({ role: u.role, content_md: u.content_md, genui: isGenUi(u, source), detail: u.role === 'user' ? null : isClip ? u.author : u.model_name, time: times.get(u.id) })),
      },
    ],
  });

  return (
    <article ref={articleRef} className="mx-auto max-w-3xl px-6 py-6">
      <header className="mb-3">
        {store.renameSource ? (
          <div className="flex items-start gap-1.5">
            <EditableTitle key={source.id} title={source.title} onSave={(v) => store.renameSource!(source.id, v)} className="text-xl font-semibold">
              <h1 className="min-w-0 text-xl leading-snug font-semibold">{title}</h1>
            </EditableTitle>
          </div>
        ) : (
          <h1 className="text-xl leading-snug font-semibold">{title}</h1>
        )}
        {store.renameSource && source.title_source === 'user' && source.captured_title && source.captured_title !== source.title ? (
          <p className="mt-1 text-xs text-zinc-400">
            {t`原标题：${source.captured_title}`}{' '}
            <button className="underline hover:text-zinc-700 dark:hover:text-zinc-200" onClick={() => void store.renameSource!(source.id, null)}>
              {t('恢复')}
            </button>
          </p>
        ) : null}
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500">
          <PlatformBadge p={source.platform} />
          <OriginBadge source={source} />
          {range ? <span>{t('对话时间')} {range}</span> : null}
          {origin.kind === 'share' ? (
            <>
              <span>{t('保存于')} {timeAgo(origin.received_at)}</span>
              <span>{t('分享内容更新于')} {new Date(origin.shared_at).toLocaleDateString()}</span>
              {origin.original_url ? (
                <a className="underline hover:text-zinc-900 dark:hover:text-zinc-100" href={origin.original_url} target="_blank" rel="noreferrer" title={origin.original_title}>
                  {isClip ? t('原网页') : t('分享者的原对话')}
                </a>
              ) : null}
              <a className="ml-auto underline hover:text-zinc-900 dark:hover:text-zinc-100" href={origin.share_url} target="_blank" rel="noreferrer">
                {t('打开分享页')}
              </a>
            </>
          ) : (
            <>
              <span>
                {isClip ? t('保存于') : t('最近采集')} {timeAgo(source.last_captured_at)}
              </span>
              <span>{METHOD_LABEL[source.last_capture_method]}</span>
              <a className="ml-auto underline hover:text-zinc-900 dark:hover:text-zinc-100" href={source.source_url} target="_blank" rel="noreferrer">
                {isClip ? t('打开原网页') : t('打开原对话')}
              </a>
            </>
          )}
        </div>
        <SourceTopics sourceId={source.id} onSelect={onOrgSelect} />
      </header>
      {units ? (
        <StickyToolbar note={node}>
          <FollowUpMenu getPrompt={() => composeFollowUpPrompt({ title, from, items: items() })} say={say} />
          <CopyButton label={t('复制为 Markdown')} okText={t('已复制为 Markdown')} say={say} getText={() => docToMarkdown(exportDoc())} />
          <PdfButton getDoc={exportDoc} />
          {onShare ? (
            <button onClick={() => onShare(source.id)} className={TOOL_BTN}>
              {t('分享…')}
            </button>
          ) : null}
          <span className="ml-auto hidden truncate text-xs text-zinc-400 sm:inline">{isClip ? t`${shown.length} 段摘录` : turnSummary(shown, units ?? [])}</span>
          {store.deleteUnits && pickable.length ? (
            selecting ? (
              <>
                <span className="text-xs text-zinc-500">{t('已选')} {picked.size}</span>
                <button className={TOOL_BTN} onClick={() => setPicked(picked.size === pickable.length ? new Set() : new Set(pickable.map((u) => u.id)))}>
                  {picked.size === pickable.length ? t('全不选') : t('全选')}
                </button>
                {picked.size ? (
                  <ConfirmButton
                    label={t('删除所选')}
                    className={`${TOOL_BTN} text-red-700 dark:text-red-400`}
                    message={t`删除所选 ${picked.size} ${isClip ? t('段摘录') : t('问（含回答）')}？重新采集时不会恢复。`}
                    onConfirm={async () => {
                      await store.deleteUnits!(pickedUnits().map((u) => u.id));
                      endSelect();
                    }}
                  />
                ) : null}
                <button className={TOOL_BTN} onClick={endSelect}>
                  {t('取消')}
                </button>
              </>
            ) : (
              <button className={TOOL_BTN} onClick={() => setSelecting(true)} title={isClip ? t('勾选多段摘录批量删除') : t('勾选多问批量删除')}>
                {t('选择')}
              </button>
            )
          ) : null}
          {store.deleteSource ? (
            <ConfirmButton
              label={t('删除')}
              className={`${TOOL_BTN} text-red-700 dark:text-red-400`}
              message={
                isClip
                  ? t`删除这个网页的全部 ${shown.length} 段摘录？`
                  : origin.kind === 'share'
                    ? t('从知识库删除这条收到的分享？')
                    : t('删除整个会话（包括所有分支）？以后也不再自动采集这个对话。')
              }
              onConfirm={async () => onDeleted?.(await store.deleteSource!(source.id))}
            />
          ) : null}
        </StickyToolbar>
      ) : null}
      {!units ? (
        <p className="text-sm text-zinc-500">{t('加载中…')}</p>
      ) : isClip ? (
        <WebClips units={units} flash={flash} selecting={selecting} picked={picked} onPick={togglePick} />
      ) : (
        <Conversation source={source} units={units} leafId={leafId} setLeafId={setLeafId} path={shown} times={times} flash={flash} selecting={selecting} picked={picked} onPick={togglePick} />
      )}
    </article>
  );
}

function Conversation({
  source,
  units,
  leafId,
  setLeafId,
  path,
  times,
  flash,
  selecting,
  picked,
  onPick,
}: {
  source: SourceRecord;
  units: QAUnit[];
  leafId: string | null;
  setLeafId: (id: string | null) => void;
  path: QAUnit[];
  times: Map<string, string>;
  flash: string | null;
} & PickProps) {
  const store = useStore();
  const kids = useMemo(() => childrenOf(units), [units]);
  const visible = path; // 调用方已去掉删除的单元
  const replaced = units.filter((u) => u.platform_status === 'replaced').length;
  const onPlatformBranch = leafId === source.current_leaf_unit_id;

  if (!visible.length) return <p className="text-sm text-zinc-500">{t('这个会话没有内容了。')}</p>;
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2 text-xs text-zinc-500 empty:hidden">
        {replaced ? <span>{t`· 本地留存 ${replaced} 条平台已替换的旧版本`}</span> : null}
        {!onPlatformBranch ? (
          <button className="ml-auto text-sky-700 hover:underline dark:text-sky-400" onClick={() => setLeafId(source.current_leaf_unit_id)}>
            {t('↩ 回到平台当前分支')}
          </button>
        ) : null}
      </div>
      <ol className="space-y-5">
        {visible.map((u, idx) => {
          const sib = siblingsOf(units, u, kids).filter(alive);
          const i = sib.findIndex((x) => x.id === u.id);
          const go = (d: number) => {
            const next = sib[i + d];
            if (next) setLeafId(deepestLeaf(units, next.id));
          };
          return (
            <li key={u.id} id={unitDomId(u.id)} className={`group scroll-mt-16 ${u.role === 'user' && idx > 0 ? QUESTION_GAP : ''} ${flash === u.id ? FLASH : ''}`}>
              <div className="mb-2 flex items-center gap-2 text-xs text-zinc-500">
                {selecting && u.role === 'user' ? <PickBox checked={picked.has(u.id)} onChange={() => onPick(u.id)} /> : null}
                <RoleTag role={u.role} detail={u.role === 'user' ? null : u.model_name} />
                {times.has(u.id) ? <span className="text-zinc-400" title={t('原始对话时间')}>{times.get(u.id)}</span> : null}
                {sib.length > 1 ? (
                  <span className="flex items-center gap-1 rounded bg-zinc-100 px-1 dark:bg-zinc-800">
                    <button disabled={i <= 0} onClick={() => go(-1)} className="px-1 disabled:opacity-30" title={t('上一个分支')}>
                      ‹
                    </button>
                    {t`分支 ${i + 1}/${sib.length}`}
                    <button disabled={i >= sib.length - 1} onClick={() => go(1)} className="px-1 disabled:opacity-30" title={t('下一个分支')}>
                      ›
                    </button>
                  </span>
                ) : null}
                {u.platform_status === 'replaced' ? (
                  <span className="rounded bg-zinc-100 px-1 dark:bg-zinc-800" title={t('平台上已被替换，MeshWiki 本地保留了这个版本')}>
                    {t('平台已替换 · 本地留存')}
                  </span>
                ) : null}
                {u.role === 'assistant' ? <OutcomeControl unit={u} /> : null}
                {store.deleteUnits && u.role === 'user' && !selecting ? (
                  <span className="ml-auto">
                    <ConfirmButton
                      label={t('删除')}
                      className={DELETE_LINK}
                      message={t('删除这个提问及其回答？重新采集时不会恢复。')}
                      onConfirm={() => store.deleteUnits!(turnOf(visible, idx).map((x) => x.id))}
                    />
                  </span>
                ) : null}
              </div>
              {u.role === 'user' ? (
                <QuestionBlock text={u.content_md} />
              ) : (
                <div className={u.attempt_outcome === 'excluded_attempt' ? 'border-l-2 border-red-300 pl-3 opacity-80 dark:border-red-800' : u.attempt_outcome === 'effective_solution' ? 'border-l-2 border-emerald-400 pl-3 dark:border-emerald-700' : 'px-1'}>
                  <Markdown source={u.content_md} genui={isGenUi(u, source)} />
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** 一“问”：从该提问起，到下一个提问之前的所有回答 */
function turnOf(path: QAUnit[], start: number): QAUnit[] {
  const out = [path[start]!];
  for (let i = start + 1; i < path.length && path[i]!.role !== 'user'; i++) out.push(path[i]!);
  return out;
}

/**
 * 回答结果标记：已排除的尝试 / 有效方案。
 * 自动判断的标记显示“自动”，用户可改为其他标记或取消；用户标记后自动判断不再覆盖。
 */
function OutcomeControl({ unit }: { unit: QAUnit }) {
  const store = useStore();
  if (!store.setOutcome) return null;
  const o = unit.attempt_outcome;
  const set = (v: QAUnit['attempt_outcome']) => void store.setOutcome!([unit.id], v);
  const auto = unit.outcome_source !== 'user';
  const btn = 'rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200';
  return (
    <span className="flex items-center gap-1">
      {o === 'excluded_attempt' ? (
        <span className="rounded bg-red-50 px-1.5 py-0.5 text-[11px] font-medium text-red-700 dark:bg-red-950/40 dark:text-red-300" title={auto ? t('根据下一个追问自动判断（如“不是这种”“还是不行”）') : undefined}>
          {t('✗ 已排除')}{auto ? t(' · 自动') : ''}
        </span>
      ) : o === 'effective_solution' ? (
        <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300" title={auto ? t('根据下一个追问自动判断（如“可以了”“解决了”）') : undefined}>
          {t('★ 有效方案')}{auto ? t(' · 自动') : ''}
        </span>
      ) : null}
      {o !== 'effective_solution' ? (
        <button className={btn} onClick={() => set('effective_solution')} title={t('这个回答解决了问题')}>
          {t('标为有效')}
        </button>
      ) : null}
      {o !== 'excluded_attempt' ? (
        <button className={btn} onClick={() => set('excluded_attempt')} title={t('这个回答没有解决问题或不符合需要；继续追问时会告诉 AI 不要再给出相同方案')}>
          {t('标为已排除')}
        </button>
      ) : null}
      {o !== 'unknown' ? (
        <button className={btn} onClick={() => set('unknown')}>
          {t('取消标记')}
        </button>
      ) : null}
    </span>
  );
}

/** 批量选择的勾选框 */
interface PickProps {
  selecting: boolean;
  picked: ReadonlySet<string>;
  onPick: (id: string) => void;
}
function PickBox({ checked, onChange }: { checked: boolean; onChange: () => void }) {
  return <input type="checkbox" checked={checked} onChange={onChange} className="h-4 w-4 accent-red-600" aria-label={t('选择')} />;
}

function WebClips({ units, flash, selecting, picked, onPick }: { units: QAUnit[]; flash: string | null } & PickProps) {
  const store = useStore();
  const clips = units.filter(alive).sort((a, b) => a.created_at - b.created_at);
  if (!clips.length) return <p className="text-sm text-zinc-500">{t('还没有摘录。')}</p>;
  return (
    <ol className="space-y-6">
      {clips.map((u, i) => (
        <li key={u.id} id={unitDomId(u.id)} className={`group scroll-mt-16 ${flash === u.id ? FLASH : ''}`}>
          <div className="mb-1.5 flex items-center gap-2 text-xs text-zinc-500">
            {selecting ? <PickBox checked={picked.has(u.id)} onChange={() => onPick(u.id)} /> : null}
            <span className="font-medium text-zinc-700 dark:text-zinc-300">
              {t`摘录 ${i + 1}`}
              {u.author ? ` · ${u.author}` : ''}
            </span>
            <span className="ml-auto">{new Date(u.created_at).toLocaleString()}</span>
            {store.deleteUnits && !selecting ? <ConfirmButton label={t('删除')} className={DELETE_LINK} message={t('删除这段摘录？')} onConfirm={() => store.deleteUnits!([u.id])} /> : null}
          </div>
          <div className="border-l-2 border-zinc-200 pl-4 dark:border-zinc-800">
            <Markdown source={u.content_md} />
          </div>
        </li>
      ))}
    </ol>
  );
}
