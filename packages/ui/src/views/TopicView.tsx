import type { QAUnit, SourceRecord } from '@meshwiki/schema';
import { t } from '../i18n';
import { composeTopicPrompt, type PromptItem } from '../followup';
import { PLATFORM_LABEL, timeAgo } from '../labels';
import { useLive } from '../store';
import { pathToLeaf } from '../thread';
import { PlatformBadge } from './common';
import { useOrg, type OrgSelection } from './Org';
import { FollowUpMenu, StickyToolbar, TOOL_BTN, useToast } from './Toolbar';

const alive = (u: QAUnit) => u.deleted_at === null && u.content_md.trim() !== '';
const isGenUi = (u: QAUnit, s: SourceRecord) => u.role !== 'user' && (u.content_format !== 'markdown' || s.platform === 'chatgpt');

/**
 * 主题页 / 领域页：主题下的会话一览，可带上整个主题的上下文继续追问；领域页列出其主题。
 */
export function GroupView({
  sel,
  sources,
  onOpen,
  onSelect,
  onShareTopic,
}: {
  sel: OrgSelection;
  sources: SourceRecord[];
  onOpen: (sourceId: string) => void;
  onSelect: (s: OrgSelection) => void;
  onShareTopic?: (topicId: string) => void;
}) {
  const org = useOrg();
  if (!org || (sel.kind !== 'topic' && sel.kind !== 'domain')) return null;
  if (sel.kind === 'domain') {
    const d = org.s.domains.find((x) => x.id === sel.id);
    if (!d) return null;
    const topics = org.topicsOfDomain(d.id);
    return (
      <article className="mx-auto max-w-3xl px-6 py-6">
        <div className="text-xs text-orange-700 dark:text-orange-300">{t('领域')}</div>
        <h1 className="text-xl font-semibold">{d.name}</h1>
        <p className="mt-1 text-xs text-zinc-500">{topics.length} {t('个主题')}</p>
        <ul className="mt-5 space-y-2">
          {topics.map((tp) => (
            <li key={tp.id}>
              <button onClick={() => onSelect({ kind: 'topic', id: tp.id })} className="w-full rounded-lg border border-zinc-200 px-4 py-3 text-left hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900">
                <div className="font-medium">{tp.name}</div>
                <div className="mt-0.5 text-xs text-zinc-500">{org.sourcesOf(tp.id).size} {t('个会话')}</div>
              </button>
            </li>
          ))}
        </ul>
        {!topics.length ? <p className="mt-6 text-sm text-zinc-500">{t('这个领域还没有主题。在左栏选中某个主题，点“＋ 加入领域”。')}</p> : null}
      </article>
    );
  }
  const topic = org.s.topics.find((t) => t.id === sel.id);
  if (!topic) return null;
  const ids = org.sourcesOf(topic.id);
  const members = sources.filter((s) => ids.has(s.id));
  return <TopicBody key={topic.id} name={topic.name} keywords={topic.keywords} members={members} onOpen={onOpen} onShare={onShareTopic ? () => onShareTopic(topic.id) : undefined} />;
}

function TopicBody({ name, keywords, members, onOpen, onShare }: { name: string; keywords: string[]; members: SourceRecord[]; onOpen: (id: string) => void; onShare?: () => void }) {
  const { say, node } = useToast();
  // 各会话当前分支上的内容
  const paths = useLive(
    async (s) => {
      const out = new Map<string, QAUnit[]>();
      for (const m of members) out.set(m.id, pathToLeaf(await s.getUnits(m.id), m.current_leaf_unit_id).filter(alive));
      return out;
    },
    [members.map((m) => `${m.id}:${m.version}`).join(',')],
  );
  const all = [...(paths?.values() ?? [])].flat();
  const questions = all.filter((u) => u.role === 'user').length;
  const ex = all.filter((u) => u.attempt_outcome === 'excluded_attempt').length;
  const ok = all.filter((u) => u.attempt_outcome === 'effective_solution').length;
  const prompt = () =>
    composeTopicPrompt({
      topic: name,
      conversations: [...members]
        .sort((a, b) => a.last_captured_at - b.last_captured_at)
        .map((m) => ({
          title: m.title,
          from: m.source_type === 'web_clip' ? t('网页摘录') : PLATFORM_LABEL[m.platform],
          items: (paths?.get(m.id) ?? []).map((u): PromptItem => ({ role: u.role, content_md: u.content_md, genui: isGenUi(u, m), outcome: u.attempt_outcome })),
        })),
    });
  return (
    <article className="mx-auto max-w-3xl px-6 py-6">
      <header className="mb-3">
        <div className="text-xs text-teal-700 dark:text-teal-300">{t('主题')}</div>
        <h1 className="text-xl font-semibold">{name}</h1>
        <p className="mt-1 text-xs text-zinc-500">
          {t`${members.length} 个会话 · ${questions} 问`}
          {ex ? t` · ${ex} 个已排除的尝试` : ''}
          {ok ? t` · ${ok} 个有效方案` : ''}
          {keywords.length ? t` · 特征词：${keywords.join(t('、'))}` : ''}
        </p>
      </header>
      {members.length ? (
        <StickyToolbar note={node}>
          <FollowUpMenu getPrompt={prompt} say={say} />
          {onShare ? (
            <button className={TOOL_BTN} onClick={onShare} title={t('从这个主题的多个会话中挑选内容，生成一个分享链接')}>
              {t('分享…')}
            </button>
          ) : null}
          <span className="hidden text-xs text-zinc-400 sm:inline">{t('继续追问会带上整个主题的上下文（含已排除 / 有效方案标记）')}</span>
        </StickyToolbar>
      ) : null}
      <ul className="space-y-2">
        {members.map((m) => {
          const p = paths?.get(m.id) ?? [];
          const first = p.find((u) => u.role === 'user' || u.role === 'web_excerpt');
          return (
            <li key={m.id}>
              <button onClick={() => onOpen(m.id)} className="w-full rounded-lg border border-zinc-200 px-4 py-3 text-left hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900">
                <div className="flex items-center gap-2">
                  <PlatformBadge p={m.platform} />
                  <span className="truncate font-medium">{m.title || t('未命名会话')}</span>
                  <span className="ml-auto shrink-0 text-xs text-zinc-400">{timeAgo(m.last_captured_at)}</span>
                </div>
                {first ? <div className="mt-1 line-clamp-2 text-sm text-indigo-800 dark:text-indigo-300">{first.content_md.replace(/\s+/g, ' ').slice(0, 160)}</div> : null}
                <div className="mt-0.5 text-xs text-zinc-500">
                  {p.filter((u) => u.role === 'user').length} {t('问')}
                  {p.some((u) => u.attempt_outcome === 'effective_solution') ? t(' · 含有效方案') : ''}
                </div>
              </button>
            </li>
          );
        })}
      </ul>
      {!members.length ? <p className="text-sm text-zinc-500">{t('这个主题还没有会话。打开某个会话，在标题下方点“＋ 加入主题”。')}</p> : null}
    </article>
  );
}
