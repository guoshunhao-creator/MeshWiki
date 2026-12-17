import type { AttemptOutcome, UnitRole } from '@meshwiki/schema';
import { t } from './i18n';
import { contentToMarkdown } from './genui/to-text';

/**
 * “继续追问”的文本整理与复制（知识库与分享页共用）。“复制为 Markdown”与 PDF 见 export-doc.ts。
 */

/** “继续追问”的目标 AI；url 为新对话页 */
export const FOLLOW_UP_TARGETS = [
  { key: 'chatgpt', name: 'ChatGPT', url: 'https://chatgpt.com/' },
  { key: 'claude', name: 'Claude', url: 'https://claude.ai/new' },
  { key: 'gemini', name: 'Gemini', url: 'https://gemini.google.com/app' },
  { key: 'deepseek', name: 'DeepSeek', url: 'https://chat.deepseek.com/' },
] as const;
export type FollowUpTarget = (typeof FOLLOW_UP_TARGETS)[number];

export interface PromptItem {
  role: UnitRole;
  content_md: string;
  /** 是否含 ChatGPT 生成式 UI 组件（需转为可读 Markdown） */
  genui: boolean;
  /** 回答的结果标记（已排除的尝试 / 有效方案） */
  outcome?: AttemptOutcome;
}

const OUTCOME_LABEL: Partial<Record<AttemptOutcome, string>> = {
  get excluded_attempt() {
    return t('（已排除：这个回答没有解决问题或不符合需要）');
  },
  get effective_solution() {
    return t('（有效方案：已确认可行）');
  },
};

/** 结果标记的说明：“记录中有 N 个回答标为已排除……” */
function outcomeNote(ex: number, ok: number, topic: boolean): string {
  const a = ex ? t`有 ${ex} 个回答标为“已排除”（没有解决问题，请不要再给出相同的方案）` : '';
  const b = ok ? (topic ? t`有 ${ok} 个回答标为“有效方案”（已确认可行）` : t`有 ${ok} 个回答标为“有效方案”（已确认可行，可在此基础上继续）`) : '';
  return t`说明：记录中${[a, b].filter(Boolean).join(t('，'))}。`;
}

/** 把一段对话整理成可直接粘贴给 AI 的上下文：说明来由、按“问 / 答”排列，最后留出提问位置 */
export function composeFollowUpPrompt(o: { title: string; from?: string | null; note?: string; items: PromptItem[] }): string {
  const title = o.title || t('未命名');
  const parts = [o.from ? t`下面是一段关于「${title}」的对话记录（来自 ${o.from}），请先阅读，然后回答我接下来的问题。` : t`下面是一段关于「${title}」的对话记录，请先阅读，然后回答我接下来的问题。`];
  if (o.note?.trim()) parts.push(t`分享者说明：${o.note.trim()}`);
  const ex = o.items.filter((i) => i.outcome === 'excluded_attempt').length;
  const ok = o.items.filter((i) => i.outcome === 'effective_solution').length;
  if (ex || ok)
    parts.push(
      outcomeNote(ex, ok, false),
    );
  parts.push(t('<对话记录>'));
  for (const it of o.items) {
    const label = it.role === 'user' ? t('【问】') : it.role === 'web_excerpt' ? t('【摘录】') : t`【答】${(it.outcome && OUTCOME_LABEL[it.outcome]) ?? ''}`;
    parts.push(`${label}\n${contentToMarkdown(it.content_md, it.genui).trim()}`);
  }
  parts.push(t('</对话记录>'), t('我的问题：'));
  return parts.join('\n\n');
}

/** 同步复制（在点击事件内执行；随后打开新标签页也不会丢失剪贴板） */
export function copyTextSync(text: string): boolean {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return copyTextSync(text);
  }
}

/**
 * 主题上下文（ContextPackage，无 LLM 版）：把一个主题下多个会话整理成给 AI 的上下文。
 * 为控制长度：提问全文保留；“有效方案”回答保留较长，“已排除”回答只保留开头，其余回答适度截断；超出总长度时后面的会话只列提问。
 */
export function composeTopicPrompt(o: { topic: string; conversations: Array<{ title: string; from: string; items: PromptItem[] }>; maxChars?: number }): string {
  const max = o.maxChars ?? 24_000;
  const cut = (s: string, n: number) => (s.length > n ? t`${s.slice(0, n)}…（已截断）` : s);
  const all = o.conversations.flatMap((c) => c.items);
  const ex = all.filter((i) => i.outcome === 'excluded_attempt').length;
  const ok = all.filter((i) => i.outcome === 'effective_solution').length;
  const head = [
    t`下面是我在主题「${o.topic}」下的 ${o.conversations.length} 段历史对话（来自不同时间和平台），请先阅读，了解我已经知道什么、试过什么，然后回答我接下来的问题。`,
    ex || ok ? outcomeNote(ex, ok, true) : '',
  ].filter(Boolean);
  const parts = [...head];
  let used = head.join('\n').length;
  let brief = false;
  for (const [ci, c] of o.conversations.entries()) {
    const ctitle = c.title || t('未命名');
    const block: string[] = [t`## 对话 ${ci + 1}：${ctitle}（${c.from}）`];
    for (const it of c.items) {
      const text = contentToMarkdown(it.content_md, it.genui).trim();
      if (it.role === 'user') block.push(t`【问】${cut(text, 800)}`);
      else if (brief) continue;
      else if (it.outcome === 'excluded_attempt') block.push(t`【答】${OUTCOME_LABEL.excluded_attempt}\n${cut(text, 300)}`);
      else if (it.outcome === 'effective_solution') block.push(t`【答】${OUTCOME_LABEL.effective_solution}\n${cut(text, 3000)}`);
      else block.push(t`【答】\n${cut(text, 1200)}`);
    }
    const s = block.join('\n\n');
    if (!brief && used + s.length > max) {
      brief = true;
      parts.push(t('（以下对话较多，只列出提问）'));
      const qs = [block[0]!, ...c.items.filter((i) => i.role === 'user').map((i) => t`【问】${cut(contentToMarkdown(i.content_md, false).trim(), 200)}`)];
      parts.push(qs.join('\n'));
      used += qs.join('\n').length;
      continue;
    }
    parts.push(s);
    used += s.length;
  }
  parts.push(t('我的问题：'));
  return parts.join('\n\n');
}
