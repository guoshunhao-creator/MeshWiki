import { Fragment, useEffect, useMemo, useState } from 'react';
import { t } from '../lib/i18n';
import type { QAUnit, ShareSnapshot, SourceRecord } from '@meshwiki/schema';
import { applyMasks, buildSnapshot, findingKey, maskFinding, scanSensitive, snapshotToMarkdown, type Finding } from '@meshwiki/share';
import { PdfButton, PLATFORM_LABEL, pathToLeaf, shareItemDomId, ShareView, snapshotDoc, useLive, useStore } from '@meshwiki/ui';
import { createShare, listMyShares, updateShare } from '../lib/share-client';
import { getSourceShares, removeShareRecords, saveShareRecord, type ShareRecord } from '../lib/share-history';
import { contributionsOf, deleteContribution, getMe, putContribution, useSession, type Workspace, openCloud } from '../lib/account';

/** 有效期：天数；null 为永久；'keep' 为更新时保持不变 */
type Expiry = number | null | 'keep';
/** 当前发布目标（已发布的分享）；fingerprint 为发布时的内容指纹，空串表示尚未在本次编辑中发布 */
interface Target {
  id: string;
  url: string;
  fingerprint: string;
  hasPassword: boolean;
}

/**
 * 分享编辑器（设计文档 §8.2）：勾选 / 排除内容 → 标题与说明 → 敏感信息打码 → 预览 → 发布。
 * 右侧预览使用与分享页相同的组件，所见即所得。
 */
export function ShareEditor({ sourceId }: { sourceId: string | null }) {
  const data = useLive(
    async (s) => {
      if (!sourceId) return null;
      const source = await s.getSource(sourceId);
      return source ? { source, units: await s.getUnits(sourceId) } : null;
    },
    [sourceId],
  );
  if (data === undefined) return <p className="p-8 text-sm text-zinc-500">{t('加载中…')}</p>;
  if (!data) return <p className="p-8 text-sm text-zinc-500">{t('没有找到要分享的内容。请从知识库或侧边栏的会话中点击“分享”。')}</p>;
  const knowledge = `${browser.runtime.getURL('/knowledge.html')}#/source/${encodeURIComponent(data.source.id)}`;
  return (
    <Editor
      parts={[data]}
      defaultTitle={data.source.title}
      heading={t`分享：${data.source.title || t('未命名会话')}`}
      recordKey={data.source.id}
      backHref={knowledge}
    />
  );
}

/** 从主题分享：主题下的多个会话，按采集时间排列，可跨会话勾选内容 */
export function TopicShareEditor({ topicId }: { topicId: string }) {
  const store = useStore();
  const data = useLive(
    async (s) => {
      const org = s.orgSnapshot ? await s.orgSnapshot() : null;
      const topic = org?.topics.find((t) => t.id === topicId);
      if (!org || !topic) return null;
      const ids = org.topicMembers.filter((m) => m.topic_id === topicId && m.state === 'in').map((m) => m.source_id);
      const parts: Part[] = [];
      for (const id of ids) {
        const source = await s.getSource(id);
        if (source && source.deleted_at === null) parts.push({ source, units: await s.getUnits(id) });
      }
      parts.sort((a, b) => a.source.last_captured_at - b.source.last_captured_at);
      return { topic, parts };
    },
    [topicId, store],
  );
  if (data === undefined) return <p className="p-8 text-sm text-zinc-500">{t('加载中…')}</p>;
  if (!data) return <p className="p-8 text-sm text-zinc-500">{t('没有找到这个主题。请从知识库的主题页点击“分享”。')}</p>;
  if (!data.parts.length) return <p className="p-8 text-sm text-zinc-500">{t('这个主题还没有会话。')}</p>;
  return (
    <Editor
      key={data.parts.map((p) => p.source.id).join(',')}
      parts={data.parts}
      defaultTitle={data.topic.name}
      heading={t`分享主题：${data.topic.name}（${data.parts.length} 个会话）`}
      recordKey={`topic:${topicId}`}
      backHref={browser.runtime.getURL('/knowledge.html')}
    />
  );
}

/** 一个来源（会话 / 网页）及其单元 */
interface Part {
  source: SourceRecord;
  units: QAUnit[];
}

interface Turn {
  units: QAUnit[];
  /** 所属来源（parts 下标） */
  part: number;
}

/** 当前分支按“问—答”分组；网页摘录每段一组 */
function toTurns(source: SourceRecord, units: QAUnit[], part: number): Turn[] {
  if (source.source_type === 'web_clip') return [...units].sort((a, b) => a.created_at - b.created_at).map((u) => ({ units: [u], part }));
  const turns: Turn[] = [];
  for (const u of pathToLeaf(units, source.current_leaf_unit_id)) {
    const last = turns.at(-1);
    if (u.role === 'user' || !last) turns.push({ units: [u], part });
    else last.units.push(u);
  }
  return turns;
}

function snippet(md: string, n = 90) {
  const text = md
    .replace(/```[\s\S]*?```/g, t(' [代码] '))
    .replace(/<[^>]+>/g, ' ')
    .replace(/[#*`>|_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > n ? `${text.slice(0, n)}…` : text;
}

const roleName = (u: QAUnit) => (u.role === 'user' ? t('提问') : u.role === 'web_excerpt' ? t('摘录') : t('回答'));

/**
 * 编辑器：parts 为一个或多个来源（从会话分享时一个，从主题分享时多个）。
 * recordKey：本机分享记录的键（会话 ID，或 topic:<主题 ID>），用于“更新以前的分享”。
 */
function Editor({ parts, defaultTitle, heading, recordKey, backHref }: { parts: Part[]; defaultTitle: string; heading: string; recordKey: string; backHref: string }) {
  const multi = parts.length > 1;
  const first = parts[0]!.source;
  const store = useStore();
  // 空内容、已删除的单元不参与分享（与 buildSnapshot 的过滤一致，保证预览键与内容一一对应）
  const turns = useMemo(
    () => parts.flatMap((p, i) => toTurns(p.source, p.units.filter((u) => u.deleted_at === null && u.content_md.trim()), i)),
    [parts],
  );
  const ordered = useMemo(() => turns.flatMap((t) => t.units), [turns]);
  const partOf = useMemo(() => new Map(turns.flatMap((t) => t.units.map((u) => [u.id, t.part] as const))), [turns]);

  const [title, setTitle] = useState(defaultTitle);
  const [note, setNote] = useState('');
  const [showUrl, setShowUrl] = useState(!multi && first.source_type === 'web_clip');
  const [selected, setSelected] = useState<Set<string>>(() => new Set(ordered.map((u) => u.id)));
  /** 用户选择“不打码”的敏感信息：`单元ID|findingKey` */
  const [unmasked, setUnmasked] = useState<Set<string>>(new Set());
  const [copied, setCopied] = useState(false);
  /** 预览中显示未选中的内容（淡化），便于确认是否选择 */
  const [showExcluded, setShowExcluded] = useState(true);
  // 发布设置与状态
  const [expiresInDays, setExpiresInDays] = useState<Expiry>(null);
  const [password, setPassword] = useState('');
  /** 更新带密码的分享时，勾选后取消密码 */
  const [removePassword, setRemovePassword] = useState(false);
  /** 本会话以前发布过的分享（本机记录），可选择更新其中之一 */
  const [records, setRecords] = useState<Array<ShareRecord & { expired?: boolean }>>([]);
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState('');
  /** 发布目标：null 表示新建分享；否则“更新分享”会更新它 */
  const [published, setPublished] = useState<Target | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  /** 发布方式：公开链接 / 共享到工作区（登录后可用） */
  const session = useSession();
  const [mode, setMode] = useState<'link' | 'workspace'>('link');
  useEffect(() => {
    if (!session) setMode('link');
  }, [session]);
  /** 左侧点击的条目：预览滚动到该处并高亮 */
  const [focused, setFocused] = useState<{ id: string; at: number } | null>(null);

  // 读取本会话的分享记录；服务器可用时去掉已撤销 / 已不存在的
  useEffect(() => {
    let off = false;
    void (async () => {
      const list = await getSourceShares(recordKey);
      if (off || !list.length) return;
      setRecords(list);
      try {
        const { shares } = await listMyShares();
        const status = new Map(shares.map((x) => [x.id, x.status]));
        // 标题可能在“我的分享”或云端网页里改过，以服务器为准
        const titles = new Map(shares.map((x) => [x.id, x.title]));
        const gone = new Set(list.filter((r) => !status.has(r.id) || status.get(r.id) === 'revoked').map((r) => r.id));
        await removeShareRecords(gone);
        if (!off) setRecords(list.filter((r) => !gone.has(r.id)).map((r) => ({ ...r, title: titles.get(r.id) ?? r.title, expired: status.get(r.id) === 'expired' })));
      } catch {
        /* 服务器未启动时保留本地记录 */
      }
    })();
    return () => {
      off = true;
    };
  }, [recordKey]);

  const findings = useMemo(() => new Map(ordered.map((u) => [u.id, scanSensitive(u.content_md)])), [ordered]);
  const chosen = ordered.filter((u) => selected.has(u.id));
  const chosenFindings = chosen.flatMap((u) => (findings.get(u.id) ?? []).map((f) => ({ unit: u, f, key: `${u.id}|${findingKey(f)}` })));
  const maskedCount = chosenFindings.filter((x) => !unmasked.has(x.key)).length;

  const build = (list: QAUnit[]): ShareSnapshot | null => {
    try {
      return buildSnapshot({
        title,
        note,
        sources: parts.map(({ source }) => ({
          platform: source.platform,
          source_type: source.source_type,
          // 单段 AI 对话：来源标题跟随分享标题，不把自动生成的旧标题一起发出去
          title: !multi && source.source_type === 'ai_chat' ? title.trim() || source.title : source.title,
          url: showUrl ? source.source_url : null,
          captured_at: source.last_captured_at,
        })),
        items: list.map((u) => ({
          source_index: partOf.get(u.id) ?? 0,
          role: u.role,
          content_md: applyMasks(
            u.content_md,
            (findings.get(u.id) ?? []).filter((f) => !unmasked.has(`${u.id}|${findingKey(f)}`)),
          ),
          content_format: u.content_format,
          model_name: u.model_name,
          author: u.author,
        })),
      });
    } catch {
      return null;
    }
  };
  // 实际分享的快照（只含选中内容）与预览用快照（可含未选中内容）
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const snapshot = useMemo(() => build(chosen), [title, note, showUrl, selected, unmasked, findings, parts, ordered]);
  const previewUnits = showExcluded ? ordered : chosen;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const preview = useMemo(() => (showExcluded ? build(ordered) : snapshot), [showExcluded, snapshot, title, note, showUrl, unmasked, findings, parts, ordered]);
  const excludedIds = useMemo(() => new Set(ordered.filter((u) => !selected.has(u.id)).map((u) => u.id)), [ordered, selected]);

  function focus(id: string) {
    if (!selected.has(id)) setShowExcluded(true);
    setFocused({ id, at: Date.now() });
  }
  // 滚动到定位的条目；高亮 2.5 秒后消失
  useEffect(() => {
    if (!focused) return;
    const raf = requestAnimationFrame(() => document.getElementById(shareItemDomId(focused.id))?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    const t = setTimeout(() => setFocused((f) => (f?.at === focused.at ? null : f)), 2500);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t);
    };
  }, [focused]);

  const toggle = (ids: string[], on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) on ? next.add(id) : next.delete(id);
      return next;
    });
  const setMask = (keys: string[], mask: boolean) =>
    setUnmasked((prev) => {
      const next = new Set(prev);
      for (const k of keys) mask ? next.delete(k) : next.add(k);
      return next;
    });

  /** 用于判断发布后是否又有修改（忽略生成时间） */
  const fp = (exp: Expiry, rm: boolean) => (snapshot ? JSON.stringify({ ...snapshot, created_at: 0, exp, password, rm }) : '');
  const fingerprint = fp(expiresInDays, removePassword);
  const dirty = !!published && fingerprint !== published.fingerprint;

  /** 选择发布目标：新建，或更新以前的某个分享（恢复当时的选择） */
  function chooseTarget(id: string) {
    setPublishError('');
    if (id === 'new') {
      setPublished(null);
      if (expiresInDays === 'keep') setExpiresInDays(null);
      setRemovePassword(false);
      return;
    }
    const r = records.find((x) => x.id === id);
    if (!r) return;
    const valid = new Set(ordered.map((u) => u.id));
    const sel = r.unit_ids.filter((x) => valid.has(x));
    setSelected(new Set(sel.length ? sel : ordered.map((u) => u.id)));
    setTitle(r.title);
    setNote(r.note);
    setShowUrl(r.show_url);
    setExpiresInDays('keep');
    setPassword('');
    setRemovePassword(false);
    setPublished({ id: r.id, url: r.url, fingerprint: '', hasPassword: r.has_password });
  }

  /** asNew：即使已有发布目标，也新建分享（新链接） */
  async function publish(asNew = false) {
    if (!snapshot) return;
    setPublishing(true);
    setPublishError('');
    try {
      const pw = password.trim() || null;
      if (pw && pw.length < 4) throw new Error(t('访问密码至少 4 位'));
      const now = Date.now();
      const base = { title: snapshot.title, note, show_url: showUrl, unit_ids: chosen.map((u) => u.id), updated_at: now };
      let rec: ShareRecord;
      if (published && !asNew) {
        const patch: { snapshot: ShareSnapshot; expires_in_days?: number | null; password?: string | null } = { snapshot };
        if (expiresInDays !== 'keep') patch.expires_in_days = expiresInDays;
        if (pw) patch.password = pw;
        else if (removePassword) patch.password = null;
        await updateShare(published.id, patch);
        const hasPassword = pw ? true : removePassword ? false : published.hasPassword;
        setRemovePassword(false);
        setPublished({ ...published, hasPassword, fingerprint: fp(expiresInDays, false) });
        const old = records.find((x) => x.id === published.id);
        rec = { ...base, id: published.id, url: published.url, has_password: hasPassword, created_at: old?.created_at ?? now };
      } else {
        const exp = expiresInDays === 'keep' ? null : expiresInDays;
        const r = await createShare(snapshot, { expiresInDays: exp, password: pw });
        setExpiresInDays(exp);
        setRemovePassword(false);
        setPublished({ id: r.id, url: r.url, hasPassword: !!pw, fingerprint: fp(exp, false) });
        rec = { ...base, id: r.id, url: r.url, has_password: !!pw, created_at: now };
        await copyLink(r.url);
      }
      await saveShareRecord(recordKey, rec);
      setRecords((prev) => [rec, ...prev.filter((x) => x.id !== rec.id)]);
    } catch (e) {
      setPublishError(e instanceof Error ? e.message : String(e));
    } finally {
      setPublishing(false);
    }
  }

  async function copyLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2000);
    } catch {
      /* 剪贴板不可用 */
    }
  }

  async function copyMarkdown() {
    if (!snapshot) return;
    await navigator.clipboard.writeText(snapshotToMarkdown(snapshot));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  const btn = 'rounded-md px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40';
  const isLink = mode === 'link';
  return (
    <div className="flex h-screen flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-zinc-200 px-4 py-2.5 dark:border-zinc-800">
        <a href={backHref} className="text-sm text-sky-700 hover:underline dark:text-sky-400">
          {t('← 知识库')}
        </a>
        <h1 className="min-w-0 flex-1 truncate text-[15px] font-semibold">{heading}</h1>
        <button onClick={() => void copyMarkdown()} disabled={!snapshot} className={`${btn} border border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900`}>
          {copied ? t('已复制 ✓') : t('复制为 Markdown')}
        </button>
        <PdfButton getDoc={() => snapshot && snapshotDoc(snapshot)} disabled={!snapshot} className={`${btn} border border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900`} />
        <PublishModeSwitch mode={mode} onChange={setMode} loggedIn={!!session} />
        {!isLink && snapshot !== undefined ? <WorkspacePublish snapshot={snapshot} localKey={recordKey} onTitle={setTitle} /> : null}
        {isLink && records.length ? (
          <label className="flex items-center gap-1.5 text-sm">
            <span className="text-zinc-500">{t('发布到')}</span>
            <select
              value={published?.id ?? 'new'}
              onChange={(e) => chooseTarget(e.target.value)}
              disabled={publishing}
              className="max-w-72 rounded-md border border-zinc-300 bg-white px-2 py-1.5 dark:border-zinc-700 dark:bg-zinc-900"
            >
              <option value="new">{t('新建分享链接')}</option>
              {records.map((r) => (
                <option key={r.id} value={r.id}>
                  {t`更新：${r.title || t('未命名')} ·`} {new Date(r.updated_at).toLocaleDateString()}
                  {r.expired ? t('（已过期）') : ''}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {isLink && published ? (
          <button
            onClick={() => void publish(true)}
            disabled={!snapshot || publishing}
            title={t('用当前内容生成一个新链接，原分享保持不变')}
            className={`${btn} border border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900`}
          >
            {t('新建分享')}
          </button>
        ) : null}
        {isLink ? (
        <button
          onClick={() => void publish()}
          disabled={!snapshot || publishing || (!!published && !dirty)}
          title={published && !dirty ? t('内容没有变化') : undefined}
          className={`${btn} bg-emerald-600 text-white hover:bg-emerald-700`}
        >
          {publishing ? t('正在发布…') : published ? (dirty ? t('更新分享') : t('已发布 ✓')) : t('生成分享链接')}
        </button>
        ) : null}
      </header>
      {publishError ? <p className="shrink-0 border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">{t('发布失败：')}{publishError}</p> : null}
      {isLink && published ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-emerald-200 bg-emerald-50 px-4 py-2 text-sm dark:border-emerald-900 dark:bg-emerald-950/30">
          <span className="font-medium text-emerald-800 dark:text-emerald-300">{t('分享链接')}{linkCopied ? t('（已复制）') : ''}</span>
          <input readOnly value={published.url} onFocus={(e) => e.target.select()} className="min-w-0 flex-1 rounded border border-emerald-200 bg-white px-2 py-1 font-mono text-xs dark:border-emerald-900 dark:bg-zinc-950" />
          <button onClick={() => void copyLink(published.url)} className="rounded border border-emerald-300 px-2 py-1 text-xs hover:bg-emerald-100 dark:border-emerald-800 dark:hover:bg-emerald-900/40">
            {t('复制链接')}
          </button>
          <a href={published.url} target="_blank" rel="noreferrer" className="rounded border border-emerald-300 px-2 py-1 text-xs hover:bg-emerald-100 dark:border-emerald-800 dark:hover:bg-emerald-900/40">
            {t('打开')}
          </a>
          <a href={`${browser.runtime.getURL('/share.html')}#/mine`} className="text-xs text-emerald-800 underline dark:text-emerald-300">
            {t('我的分享')}
          </a>
          <span className="w-full text-xs text-emerald-700 dark:text-emerald-400">{dirty
              ? t('内容有修改：点“更新分享”后此链接内容随之更新；或点“新建分享”生成新链接，此链接保持不变。')
              : t('之后修改内容可“更新分享”（链接不变）或“新建分享”（新链接）；可在“我的分享”中撤销。')}</span>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* 左：编辑 */}
        <section className="min-h-0 shrink-0 space-y-5 overflow-y-auto border-zinc-200 p-4 text-sm lg:w-[460px] lg:border-r dark:border-zinc-800">
          <div className="space-y-2">
            <label className="block">
              <span className="text-xs text-zinc-500">{t('分享标题（对方看到的题目，可修改）')}</span>
              <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-3 py-1.5 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900" />
            </label>
            {!multi && store.renameSource && recordKey === first.id && title.trim() && title.trim() !== first.title ? (
              <button type="button" onClick={() => void store.renameSource!(first.id, title)} className="text-xs text-sky-700 hover:underline dark:text-sky-400">
                {first.source_type === 'web_clip' ? t('知识库里的标题也改成这个') : t('知识库里的会话标题也改成这个')}
              </button>
            ) : null}
            <label className="block">
              <span className="text-xs text-zinc-500">{t('分享者说明（可选）')}</span>
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={3}
                maxLength={5000}
                placeholder={t('为什么值得看？写一两句话，对方更愿意读下去')}
                className="mt-1 w-full resize-y rounded-md border border-zinc-300 bg-white px-3 py-1.5 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900"
              />
            </label>
            <label className="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-400">
              <input type="checkbox" checked={showUrl} onChange={(e) => setShowUrl(e.target.checked)} />
              {multi ? t('显示各原对话 / 网页链接') : (first.source_type === 'web_clip' ? t('显示原网页链接') : t`显示原${PLATFORM_LABEL[first.platform]}对话链接`)}
              {multi || first.source_type === 'ai_chat' ? <span className="text-zinc-400">{t('（对方通常无权打开 AI 对话原链接）')}</span> : null}
            </label>
          </div>

          {isLink ? (
          <div className="flex flex-wrap items-end gap-3">
            <label className="block">
              <span className="text-xs text-zinc-500">{t('有效期')}</span>
              <select
                value={expiresInDays ?? ''}
                onChange={(e) => setExpiresInDays(e.target.value === 'keep' ? 'keep' : e.target.value ? Number(e.target.value) : null)}
                className="mt-1 block rounded-md border border-zinc-300 bg-white px-2 py-1.5 dark:border-zinc-700 dark:bg-zinc-900"
              >
                {published ? <option value="keep">{t('保持不变')}</option> : null}
                <option value="">{t('永久（可随时撤销）')}</option>
                <option value="7">{t('7 天')}</option>
                <option value="30">{t('30 天')}</option>
                <option value="90">{t('90 天')}</option>
              </select>
            </label>
            <label className="block min-w-0 flex-1">
              <span className="text-xs text-zinc-500">{t('访问密码（可选，至少 4 位）')}</span>
              <input
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                maxLength={100}
                disabled={removePassword}
                placeholder={published?.hasPassword ? t('留空则保持原密码') : t('不填则知道链接即可查看')}
                className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-3 py-1.5 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900"
              />
            </label>
            {published?.hasPassword ? (
              <label className="flex w-full items-center gap-2 text-xs text-zinc-600 dark:text-zinc-400">
                <input type="checkbox" checked={removePassword} onChange={(e) => setRemovePassword(e.target.checked)} />
                {t('取消访问密码（更新后知道链接即可查看）')}
              </label>
            ) : null}
          </div>
          ) : (
            <p className="rounded-md bg-sky-50 px-3 py-2 text-xs text-sky-800 dark:bg-sky-950/30 dark:text-sky-300">
              {t('团队工作区：只有该工作区的成员登录后可以看到；以后修改内容再次共享即为更新，也可以随时撤回。敏感信息打码同样生效。')}
            </p>
          )}

          <div>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <span className="font-medium">{t('选择内容')}</span>
              <span className="text-xs text-zinc-500">
                {t`已选 ${chosen.length} / ${ordered.length} 条`}
              </span>
              <span className="ml-auto flex gap-1 text-xs">
                <button className="rounded px-1.5 py-0.5 hover:bg-zinc-100 dark:hover:bg-zinc-900" onClick={() => toggle(ordered.map((u) => u.id), true)}>
                  {t('全选')}
                </button>
                {multi ? null : (
                  <button
                    className="rounded px-1.5 py-0.5 hover:bg-zinc-100 dark:hover:bg-zinc-900"
                    onClick={() => setSelected(new Set((turns.at(-1)?.units ?? []).map((u) => u.id)))}
                  >
                    {t('只保留最后一轮')}
                  </button>
                )}
                <button className="rounded px-1.5 py-0.5 hover:bg-zinc-100 dark:hover:bg-zinc-900" onClick={() => setSelected(new Set())}>
                  {t('全不选')}
                </button>
              </span>
            </div>
            <ol className="space-y-2">
              {turns.map((turn, i) => {
                const ids = turn.units.map((u) => u.id);
                const n = ids.filter((id) => selected.has(id)).length;
                // 多个会话：每个会话开始处显示会话标题，可整段勾选
                const head = multi && (i === 0 || turns[i - 1]!.part !== turn.part) ? parts[turn.part]!.source : null;
                const partIds = head ? turns.filter((x) => x.part === turn.part).flatMap((x) => x.units.map((u) => u.id)) : [];
                const pn = partIds.filter((id) => selected.has(id)).length;
                return (
                  <Fragment key={ids[0]}>
                  {head ? (
                    <li className="mt-3 flex items-center gap-2 border-b border-zinc-200 pb-1 text-xs font-medium dark:border-zinc-800">
                      <input
                        type="checkbox"
                        checked={pn === partIds.length}
                        ref={(el) => {
                          if (el) el.indeterminate = pn > 0 && pn < partIds.length;
                        }}
                        onChange={(e) => toggle(partIds, e.target.checked)}
                        aria-label={t('选择整个会话')}
                      />
                      <span className="text-zinc-500">{t('会话')} {turn.part + 1}</span>
                      <span className="min-w-0 flex-1 truncate">{head.title || t('未命名会话')}</span>
                      <span className="shrink-0 text-zinc-400">
                        {pn}/{partIds.length}
                      </span>
                    </li>
                  ) : null}
                  <li className={`rounded-lg border px-3 py-2 ${n ? 'border-zinc-300 dark:border-zinc-700' : 'border-dashed border-zinc-200 opacity-60 dark:border-zinc-800'}`}>
                    {turn.units.length > 1 ? (
                      <label className="mb-1 flex items-center gap-2 text-xs font-medium text-zinc-500">
                        <input
                          type="checkbox"
                          checked={n === ids.length}
                          ref={(el) => {
                            if (el) el.indeterminate = n > 0 && n < ids.length;
                          }}
                          onChange={(e) => toggle(ids, e.target.checked)}
                        />
                        {t`第 ${i + 1} 轮`}
                      </label>
                    ) : null}
                    {turn.units.map((u) => (
                      <div key={u.id} className={`flex items-start gap-2 py-0.5 ${turn.units.length > 1 ? 'pl-5' : ''}`}>
                        <input type="checkbox" className="mt-1" checked={selected.has(u.id)} onChange={(e) => toggle([u.id], e.target.checked)} aria-label={t`选择${roleName(u)}`} />
                        <button
                          onClick={() => focus(u.id)}
                          title={t('在右侧预览中定位')}
                          className={`min-w-0 flex-1 rounded px-1 text-left hover:bg-zinc-100 dark:hover:bg-zinc-900 ${focused?.id === u.id ? 'bg-sky-50 dark:bg-sky-950/40' : ''}`}
                        >
                          <span className="mr-1 text-xs text-zinc-500">{roleName(u)}</span>
                          <span className="break-words text-zinc-800 dark:text-zinc-200">{snippet(u.content_md)}</span>
                          {(findings.get(u.id)?.length ?? 0) > 0 ? <span className="ml-1 text-xs text-amber-600">⚠ {findings.get(u.id)!.length}</span> : null}
                        </button>
                      </div>
                    ))}
                  </li>
                  </Fragment>
                );
              })}
            </ol>
          </div>

          <div>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <span className="font-medium">{t('敏感信息')}</span>
              {chosenFindings.length ? (
                <>
                  <span className="text-xs text-zinc-500">
                    {t`发现 ${chosenFindings.length} 处，已打码 ${maskedCount} 处`}
                  </span>
                  <span className="ml-auto flex gap-1 text-xs">
                    <button className="rounded px-1.5 py-0.5 hover:bg-zinc-100 dark:hover:bg-zinc-900" onClick={() => setMask(chosenFindings.map((x) => x.key), true)}>
                      {t('全部打码')}
                    </button>
                    <button className="rounded px-1.5 py-0.5 hover:bg-zinc-100 dark:hover:bg-zinc-900" onClick={() => setMask(chosenFindings.map((x) => x.key), false)}>
                      {t('全部不打码')}
                    </button>
                  </span>
                </>
              ) : null}
            </div>
            {chosenFindings.length ? (
              <ul className="space-y-1">
                {chosenFindings.map(({ f, key }) => (
                  <FindingRow key={key} f={f} masked={!unmasked.has(key)} onChange={(m) => setMask([key], m)} />
                ))}
              </ul>
            ) : (
              <p className="text-xs text-zinc-500">{t('未发现 API Key、密码、内网 IP、邮箱、手机号等敏感信息。发布前请在右侧预览中再检查一遍。')}</p>
            )}
          </div>
        </section>

        {/* 右：预览（与分享页相同） */}
        <section className="min-h-0 flex-1 overflow-y-auto bg-zinc-50 dark:bg-zinc-900/40">
          <div className="sticky top-0 z-10 flex items-center gap-3 border-b border-zinc-200 bg-zinc-50/90 px-4 py-1.5 text-xs text-zinc-500 backdrop-blur dark:border-zinc-800 dark:bg-zinc-900/90">
            <span className="flex-1">{t('预览：对方打开链接后看到的内容')}{showExcluded && excludedIds.size ? t('（虚线框为未选中内容，不会分享）') : ''}</span>
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={!showExcluded} onChange={(e) => setShowExcluded(!e.target.checked)} />
              {t('隐藏未选内容')}
            </label>
          </div>
          {snapshot && preview ? (
            <div className="m-4 rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
              <ShareView
                snapshot={preview}
                editing={{ keys: previewUnits.map((u) => u.id), excluded: excludedIds, focused: focused?.id ?? null, onInclude: (id) => toggle([id], true), onTitle: setTitle }}
                footer={<span>{t('由 MeshWiki 整理 · 保存和分享你的 AI 对话')}</span>}
              />
            </div>
          ) : (
            <p className="p-8 text-sm text-zinc-500">{t('请在左侧至少选择一条内容。')}</p>
          )}
        </section>
      </div>
    </div>
  );
}

function FindingRow({ f, masked, onChange }: { f: Finding; masked: boolean; onChange: (mask: boolean) => void }) {
  const shown = f.value.length > 40 ? `${f.value.slice(0, 40)}…` : f.value;
  return (
    <li>
      <label className="flex items-start gap-2 rounded px-1 py-0.5 text-xs hover:bg-zinc-50 dark:hover:bg-zinc-900">
        <input type="checkbox" className="mt-0.5" checked={masked} onChange={(e) => onChange(e.target.checked)} />
        <span className={`shrink-0 rounded px-1 ${f.severity === 'high' ? 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'}`}>{f.label}</span>
        <span className="min-w-0 font-mono break-all">
          {masked ? (
            <>
              <span className="text-zinc-400 line-through">{shown}</span> → {maskFinding(f).slice(0, 60)}
            </>
          ) : (
            <span className="text-red-700 dark:text-red-400">{shown}{t('（不打码，将原样公开）')}</span>
          )}
        </span>
      </label>
    </li>
  );
}

/**
 * 发布方式（不是操作按钮）：公开链接 = 任何拿到链接的人都能看（可设密码、有效期）；
 * 团队工作区 = 只有工作区成员登录后能看。两种方式用不同颜色区分，对应的发布按钮同色。
 */
function PublishModeSwitch({ mode, onChange, loggedIn }: { mode: 'link' | 'workspace'; onChange: (m: 'link' | 'workspace') => void; loggedIn: boolean }) {
  const items = [
    { m: 'link' as const, label: t('🔗 公开链接'), tip: t('任何拿到链接的人都能查看，无需登录；可设访问密码和有效期'), on: 'border-emerald-600 bg-emerald-600 text-white', off: 'text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/40' },
    {
      m: 'workspace' as const,
      label: t('👥 团队工作区'),
      tip: loggedIn ? t('只有所选工作区的成员登录后能看到') : t('登录后可用：点击侧边栏或知识库右上角的头像登录'),
      on: 'border-sky-600 bg-sky-600 text-white',
      off: 'text-sky-700 hover:bg-sky-50 dark:text-sky-400 dark:hover:bg-sky-950/40',
    },
  ];
  return (
    <span className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 p-1 text-sm dark:bg-zinc-900">
      <span className="px-1 text-xs text-zinc-500">{t('发布方式')}</span>
      {items.map((it) => (
        <button
          key={it.m}
          onClick={() => onChange(it.m)}
          disabled={it.m === 'workspace' && !loggedIn}
          title={it.tip}
          className={`rounded-md border px-2.5 py-0.5 disabled:cursor-not-allowed disabled:opacity-40 ${mode === it.m ? it.on : `border-transparent ${it.off}`}`}
        >
          {it.label}
        </button>
      ))}
    </span>
  );
}

/**
 * 共享到工作区：选择工作区（可写的），共享或更新；显示已共享到哪些工作区，可撤回。
 * localKey 为本地内容的标识（会话 ID 或 topic:<主题 ID>），同一内容再次共享即为更新。
 */
function WorkspacePublish({ snapshot, localKey, onTitle }: { snapshot: ShareSnapshot | null; localKey: string; onTitle: (title: string) => void }) {
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null);
  const [shared, setShared] = useState<Array<{ workspace_id: string; workspace_name: string; title?: string; version: number; updated_at: number }>>([]);
  const [ws, setWs] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const refresh = async () => {
    try {
      const [me, c] = await Promise.all([getMe(), contributionsOf(localKey)]);
      const writable = me.workspaces.filter((w) => w.role !== 'viewer');
      setWorkspaces(writable);
      setShared(c.contributions);
      setWs((cur) => cur || writable[0]?.id || '');
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : String(e), error: true });
    }
  };
  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localKey]);
  const already = shared.find((x) => x.workspace_id === ws);
  const btn = 'rounded-md px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40';

  if (workspaces === null) return <span className="text-sm text-zinc-500">{msg ? <span className="text-red-600">{msg.text}</span> : t('加载工作区…')}</span>;
  if (!workspaces.length)
    return (
      <span className="text-sm text-zinc-500">
        {t('没有可共享的工作区：')}
        <button className="text-sky-700 hover:underline dark:text-sky-400" onClick={() => void openCloud('#/')}>
          {t('到云端新建 ↗')}
        </button>
        {t('，或让所有者把你设为编辑者')}
      </span>
    );
  return (
    <>
      <select value={ws} onChange={(e) => setWs(e.target.value)} className="max-w-56 rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-900">
        {workspaces.map((w) => (
          <option key={w.id} value={w.id}>
            {w.name}
            {shared.some((x) => x.workspace_id === w.id) ? t('（已共享）') : ''}
          </option>
        ))}
      </select>
      <button
        disabled={!snapshot || busy || !ws}
        className={`${btn} bg-sky-600 text-white hover:bg-sky-700`}
        onClick={async () => {
          if (!snapshot) return;
          setBusy(true);
          setMsg(null);
          try {
            const r = await putContribution(ws, localKey, snapshot);
            setMsg({ text: r.version > 1 ? t`已更新（第 ${r.version} 版）` : t('已共享') });
            await refresh();
          } catch (e) {
            setMsg({ text: e instanceof Error ? e.message : String(e), error: true });
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? t('正在共享…') : already ? t('更新共享') : t('共享')}
      </button>
      {already ? (
        <button
          disabled={busy}
          className={`${btn} border border-zinc-300 text-red-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-red-400 dark:hover:bg-zinc-900`}
          onClick={async () => {
            setBusy(true);
            try {
              await deleteContribution(ws, localKey);
              setMsg({ text: t('已从该工作区撤回') });
              await refresh();
            } catch (e) {
              setMsg({ text: e instanceof Error ? e.message : String(e), error: true });
            } finally {
              setBusy(false);
            }
          }}
        >
          {t('撤回')}
        </button>
      ) : null}
      {already?.title && snapshot && already.title !== snapshot.title ? (
        <span className="w-full text-xs text-zinc-500">
          {t`工作区里现在的标题是「${already.title}」，更新后会改成当前标题。`}{' '}
          <button className="text-sky-700 hover:underline dark:text-sky-400" onClick={() => onTitle(already.title!)}>
            {t('沿用工作区的标题')}
          </button>
        </span>
      ) : null}
      {msg ? <span className={`w-full text-xs ${msg.error ? 'text-red-600' : 'text-emerald-700 dark:text-emerald-400'}`}>{msg.text}</span> : null}
    </>
  );
}
