import chatConfig from './chat.config.json' with { type: 'json' };
import type { BeanPrice } from './beans';
import type { ChatMeetingInfo } from './meeting';
import type { ChatMediaInfo } from './media';
import type { PlanTier } from './plans';
/**
 * MeshChat 数据类型（服务器与前端共用）。
 *
 * 同步模型：
 * - 每个群的消息有两个递增计数：seq 决定显示顺序（新消息才分配）；rev 是“最后一次变化”的序号
 *   （新增、AI 回复完成、撤回都会分配新 rev）。客户端断线重连时带上收到的最大 rev，服务器补发之后有变化的消息。
 * - AI 回复生成中的文字通过临时的 stream 事件推送（不入库），完成后以 message 事件更新为最终内容。
 */

import type { ChatAiModel } from './ai';
import type { Lang } from './i18n';
import type { ChatAiRole } from './roles';

export type ChatRole = 'owner' | 'member' | 'guest';
export type ChatSender = 'user' | 'ai' | 'system';
/** text：文字；voice：语音转写后发出的文字；ai：AI 回复；system：系统提示；notes：纪要卡片；meeting：会议听写卡片；knowledge：从 MeshWiki 投递的知识卡片（预留） */
/** action：MeshOperat 的动作卡片（写日程 / 发邮件 / 存纪要，meta.action 为 ActionCard，meta.actor_member 为发起人） */
export type ChatMessageKind = 'text' | 'voice' | 'ai' | 'system' | 'notes' | 'meeting' | 'knowledge' | 'image' | 'media' | 'action';
export type ChatMessageStatus = 'streaming' | 'done' | 'error';

/** 群里 AI 的显示名与 @ 名 */
export const CHAT_AI_NAME = 'AI';
/** 匿名发言的显示名（服务器存的 sender_name；界面按 anon 字段显示翻译后的文字） */
export const CHAT_ANON_NAME = '匿名';
/** 消息最大长度（字符） */
export const CHAT_MESSAGE_MAX = 2000;
/** 群名、昵称最大长度 */
export const CHAT_NAME_MAX = 30;
export const CHAT_NICK_MAX = 20;
/** 撤回时限（本人，分钟），在 chat.config.json 里设定；群主随时可撤回 */
export const CHAT_RECALL_MINUTES: number = (() => {
  const v = chatConfig.recallMinutes;
  if (!(typeof v === 'number' && v > 0)) throw new Error('chat.config.json 中 recallMinutes 应为正数');
  return v;
})();
export const CHAT_RECALL_MS = CHAT_RECALL_MINUTES * 60_000;
/** 新人“对齐群信息”的时限（入群后分钟数），在 chat.config.json 里设定；发言后也不能再生成 */
export const CHAT_BRIEF_MINUTES: number = (() => {
  const v = (chatConfig as { briefMinutes?: unknown }).briefMinutes ?? 10;
  if (!(typeof v === 'number' && v > 0)) throw new Error('chat.config.json 中 briefMinutes 应为正数');
  return v;
})();
export const CHAT_BRIEF_MS = CHAT_BRIEF_MINUTES * 60_000;

/** 文字里是否 @ 了 AI（支持全角 ＠，不区分大小写；@AIM 之类不算） */
export function mentionsAi(text: string): boolean {
  return /[@＠]AI(?![A-Za-z0-9_])/i.test(text);
}

export interface ChatMember {
  id: string;
  display_name: string;
  role: ChatRole;
  /** 访客（未登录，凭昵称入群） */
  guest: boolean;
  /** 账号 ID（访客为 null；用于头像配色） */
  account_id: string | null;
  /** 账号的 Mesh ID（访客、尚未分配为 null；在用户信息卡上显示） */
  mesh_id: number | null;
  /** 账号的个人套餐档位（已过期的按 free；访客为 null）：聊天界面头像右下角显示 */
  plan: PlanTier | null;
  /** 账号头像编号（没设置、访客为 null；图片地址 avatarUrl）；匿名消息不显示 */
  avatar: string | null;
  joined_at: number;
}

export interface ChatMessage {
  id: string;
  group_id: string;
  seq: number;
  rev: number;
  sender: ChatSender;
  /** 发送者成员 ID（AI、系统消息为 null） */
  member_id: string | null;
  /** 发送时的显示名 */
  sender_name: string;
  kind: ChatMessageKind;
  /** 撤回后为空字符串 */
  content: string;
  /** 附加信息：client_id（发送方去重）、AI 的模型与用量、错误原因、纪要 ID 等 */
  meta: Record<string, unknown>;
  status: ChatMessageStatus;
  reply_to: string | null;
  created_at: number;
  recalled: boolean;
  /**
   * 匿名发言：发送者在本群的匿名编号（同一个人固定，从 1 起；实名为 null / 缺省）。
   * 匿名消息对外不带 member_id、sender_name 为“匿名”；界面目前统一显示“匿名”，不区分编号
   */
  anon?: number | null;
}

export interface ChatGroup {
  id: string;
  name: string;
  /** 讨论主题（可空；作为 AI 的背景） */
  topic: string;
  ai_enabled: boolean;
  /** 联网搜索开关（群主开关，开启后 AI 按需联网搜索，由群主付MESH豆） */
  web_search: boolean;
  /** 允许匿名发言（群主开关，缺省允许） */
  allow_anon: boolean;
  org_id: string | null;
  created_at: number;
  member_count: number;
  last_seq: number;
  last_rev: number;
}

/** 群列表项 */
export interface ChatGroupSummary extends ChatGroup {
  my_member_id: string;
  my_role: ChatRole;
  /** 本人在这个群的匿名编号（还没匿名发过言为 null）：认出自己的匿名消息 */
  my_anon: number | null;
  last_message: ChatMessage | null;
  unread: number;
}

/** 群详情（含本人身份） */
export interface ChatGroupDetail extends ChatGroup {
  me: ChatMember;
  members: ChatMember[];
  /** AI 用量（记在群创建者或组织名下）：本月已用 / 上限（null 为不限）；byok：群主自备模型，不占套餐次数 */
  ai_quota: { used: number; max: number | null; byok: boolean };
  /** 本群的对话模型 */
  ai_model: ChatAiModel;
  /** 生成纪要使用的模型（群主没有单独选择时与对话模型一致） */
  notes_model: ChatAiModel;
  /** AI 回复与纪要的语言（群主账号的设置） */
  ai_lang: Lang;
  /** 服务器是否提供联网搜索，及其价格（群主付）；不提供时不显示“联网”开关 */
  search: { available: boolean; price: BeanPrice | null };
  /** 会议听写（开启听写的人付：每天先用免费分钟，超出按每分钟单价扣豆） */
  meeting: ChatMeetingInfo;
  /** 多模态：服务器提供的生成功能与价格、群主的开关、能否上传图片 */
  media: ChatMediaInfo;
  /** 本群开启的 AI 角色（@角色名 请它回答）与 @AI 时回答的角色 */
  ai_roles: ChatAiRole[];
  ai_default_role: string;
  /** 此刻在线（打开着这个群）的成员 ID */
  online: string[];
  /** 本人在这个群的匿名编号（还没匿名发过言为 null） */
  my_anon: number | null;
  /** 新人“对齐群信息”：刚入群的人才有（入群时群里已有讨论）；已生成的简报一直保留，仅本人可见 */
  brief: ChatBriefState | null;
  /** 读取详情这一刻本人的未读情况（打开群时定位“以下为新消息”与“有人@我”） */
  unread: ChatUnread;
}

/** 未读：不算系统消息和自己发的 */
export interface ChatUnread {
  /** 已读到的消息序号 */
  since: number;
  count: number;
  /** 第一条未读消息的序号（没有未读为 null） */
  first_seq: number | null;
  /** 第一条 @我（或 @所有人）的未读消息序号 */
  mention_seq: number | null;
}

/** 消息是否 @ 了某人（@名字、@所有人 / 全体 / all） */
export function mentionsMe(content: string, name: string): boolean {
  if (name && (content.includes(`@${name}`) || content.includes(`＠${name}`))) return true;
  return /[@＠](所有人|全体成员|全体|all\b|everyone\b)/i.test(content);
}

/** 邀请预览（无需登录） */
export interface ChatInvitePreview {
  group: { id: string; name: string; member_count: number };
  inviter: string;
  /** 当前访问者是否已在群里 */
  joined: boolean;
}

/** SSE 事件（event 名即 type） */
export type ChatEvent =
  | { type: 'message'; message: ChatMessage }
  | { type: 'stream'; id: string; text: string }
  | { type: 'group'; group: ChatGroup }
  | { type: 'members' }
  /** 群的 AI 角色有变化（重新读取群详情） */
  | { type: 'roles' }
  /** 在线成员有变化（参会人列表） */
  | { type: 'presence'; online: string[] }
  /** 讨论要点有变化（开始刷新、刷新完成或失败；全群共享一份） */
  | { type: 'keypoints'; state: ChatKeyPointsState }
  | { type: 'gone'; reason: 'dissolved' | 'removed' | 'left' };

// ---------------- 纪要 ----------------

/** 纪要内容（由 AI 生成，成员可修改） */
export interface ChatNotesContent {
  title: string;
  summary: string;
  /** 达成一致的结论 */
  conclusions: string[];
  /** 分歧：争议点及各方观点 */
  disagreements: { point: string; positions: { who: string; view: string }[] }[];
  todos: { task: string; owner?: string; due?: string }[];
  /** 尚未解决、需要继续探讨的问题 */
  open_questions: string[];
}

export interface ChatNotes {
  id: string;
  group_id: string;
  group_name: string;
  from_seq: number;
  to_seq: number;
  content: ChatNotesContent;
  created_by: string;
  created_at: number;
  updated_at: number;
  /** 已生成的分享链接 */
  share_url: string | null;
  /** 已保存到的 MeshWiki 工作区 */
  wiki: { workspace_id: string; workspace_name: string; contribution_id: string } | null;
  /** 纪要语言（群主账号的 AI 语言设置） */
  lang: Lang;
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const strList = (v: unknown, max = 30) => (Array.isArray(v) ? v.map((x) => str(x, 500)).filter(Boolean).slice(0, max) : []);

/** 整理（AI 输出或用户编辑的）纪要：只保留已知字段、截断过长内容 */
export function normalizeNotes(x: unknown, lang: Lang = 'zh'): ChatNotesContent {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const arr = (v: unknown) => (Array.isArray(v) ? (v as unknown[]) : []);
  return {
    title: str(o.title, 100) || NOTES_TEXT[lang].title,
    summary: str(o.summary, 2000),
    conclusions: strList(o.conclusions),
    disagreements: arr(o.disagreements)
      .map((d) => {
        const r = (d && typeof d === 'object' ? d : {}) as Record<string, unknown>;
        return {
          point: str(r.point, 300),
          positions: arr(r.positions)
            .map((p) => {
              const q = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>;
              return { who: str(q.who, 50), view: str(q.view, 500) };
            })
            .filter((p) => p.view)
            .slice(0, 10),
        };
      })
      .filter((d) => d.point)
      .slice(0, 20),
    todos: arr(o.todos)
      .map((t) => {
        const r = (t && typeof t === 'object' ? t : {}) as Record<string, unknown>;
        const owner = str(r.owner, 50);
        const due = str(r.due, 50);
        return { task: str(r.task, 300), ...(owner ? { owner } : {}), ...(due ? { due } : {}) };
      })
      .filter((t) => t.task)
      .slice(0, 30),
    open_questions: strList(o.open_questions),
  };
}

/** 纪要固定文字（按纪要语言） */
const NOTES_TEXT = {
  zh: { title: '讨论纪要', conclusions: '结论', disagreements: '分歧', todos: '待办', open: '待继续讨论', owner: '负责人：', due: '截止：', sep: '，', paren: ['（', '）'], colon: '：', empty: '（本次讨论没有形成明确的结论）' },
  en: { title: 'Discussion notes', conclusions: 'Conclusions', disagreements: 'Disagreements', todos: 'To-dos', open: 'Open questions', owner: 'Owner: ', due: 'Due: ', sep: '; ', paren: [' (', ')'], colon: ': ', empty: '(No clear conclusions from this discussion)' },
} as const;

/** 纪要 → Markdown（分享页、MeshWiki 工作区、复制）；lang 为纪要语言 */
export function notesToMarkdown(n: ChatNotesContent, lang: Lang = 'zh'): string {
  const L = NOTES_TEXT[lang];
  const out: string[] = [];
  if (n.summary) out.push(n.summary, '');
  if (n.conclusions.length) out.push(`### ${L.conclusions}`, ...n.conclusions.map((c) => `- ${c}`), '');
  if (n.disagreements.length) {
    out.push(`### ${L.disagreements}`);
    for (const d of n.disagreements) {
      out.push(`- **${d.point}**`);
      for (const p of d.positions) out.push(`  - ${p.who ? `${p.who}${L.colon}` : ''}${p.view}`);
    }
    out.push('');
  }
  if (n.todos.length) {
    out.push(`### ${L.todos}`);
    for (const t of n.todos) {
      const extra = [t.owner ? `${L.owner}${t.owner}` : '', t.due ? `${L.due}${t.due}` : ''].filter(Boolean).join(L.sep);
      out.push(`- [ ] ${t.task}${extra ? `${L.paren[0]}${extra}${L.paren[1]}` : ''}`);
    }
    out.push('');
  }
  if (n.open_questions.length) out.push(`### ${L.open}`, ...n.open_questions.map((q) => `- ${q}`), '');
  return out.join('\n').trim() || L.empty;
}

// ---------------- 讨论要点（实时提炼，全群共享一份） ----------------

/** 思维导图节点（最多 3 层） */
export interface ChatMindNode {
  label: string;
  children?: ChatMindNode[];
}

/** 讨论要点：AI 从最近的讨论提炼，每条带来源发言者 */
export interface ChatKeyPointsContent {
  title: string;
  /** 讨论到哪一步了（1–2 句） */
  summary: string;
  /** 已达成的共识；who 为提出或明确同意的发言者 */
  consensus: { point: string; who: string[] }[];
  /** 核心分歧：争议点及各方观点 */
  disagreements: { point: string; positions: { who: string; view: string }[] }[];
  /** 待办；who 为提出的人 */
  todos: { task: string; owner?: string; due?: string; who: string[] }[];
  mindmap: ChatMindNode;
}

export interface ChatKeyPoints {
  content: ChatKeyPointsContent;
  /** 取材的消息范围 */
  from_seq: number;
  to_seq: number;
  /** 最近一次刷新的人（显示名） */
  by: string;
  updated_at: number;
  /** 生成用的模型 */
  model: string;
  lang: Lang;
  /** 这一版已存为纪要（纪要 ID） */
  notes_id: string | null;
}

/** 面板状态（GET 接口与实时事件） */
export interface ChatKeyPointsState {
  keypoints: ChatKeyPoints | null;
  generating: boolean;
  /** 正在刷新的人（显示名） */
  generating_by?: string;
  /** 上一次刷新失败的原因 */
  error?: string;
}

const whoList = (v: unknown) => (Array.isArray(v) ? [...new Set(v.map((x) => str(x, 50)).filter(Boolean))].slice(0, 10) : typeof v === 'string' && v.trim() ? [str(v, 50)] : []);

function mindNode(x: unknown, depth: number): ChatMindNode | null {
  const o = (x && typeof x === 'object' ? x : typeof x === 'string' ? { label: x } : {}) as Record<string, unknown>;
  const label = str(o.label ?? o.name ?? o.title, 80);
  if (!label) return null;
  const children = depth < 3 && Array.isArray(o.children) ? o.children.map((c) => mindNode(c, depth + 1)).filter((c): c is ChatMindNode => !!c).slice(0, 8) : [];
  return children.length ? { label, children } : { label };
}

/** 整理 AI 输出的讨论要点：只保留已知字段、截断过长内容 */
export function normalizeKeyPoints(x: unknown, lang: Lang = 'zh'): ChatKeyPointsContent {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const arr = (v: unknown) => (Array.isArray(v) ? (v as unknown[]) : []);
  const rec = (v: unknown) => (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const notes = normalizeNotes({ disagreements: o.disagreements }, lang);
  const title = str(o.title, 100) || (lang === 'en' ? 'Discussion' : '讨论要点');
  return {
    title,
    summary: str(o.summary, 1000),
    consensus: arr(o.consensus)
      .map((c) => (typeof c === 'string' ? { point: str(c, 300), who: [] } : { point: str(rec(c).point ?? rec(c).text, 300), who: whoList(rec(c).who) }))
      .filter((c) => c.point)
      .slice(0, 20),
    disagreements: notes.disagreements,
    todos: arr(o.todos)
      .map((t) => {
        const r = rec(t);
        const owner = str(r.owner, 50);
        const due = str(r.due, 50);
        return { task: str(r.task, 300), ...(owner ? { owner } : {}), ...(due ? { due } : {}), who: whoList(r.who) };
      })
      .filter((t) => t.task)
      .slice(0, 20),
    mindmap: mindNode(o.mindmap, 1) ?? { label: title },
  };
}

/** 讨论要点 → 纪要（“存为纪要”：每条后面注明来源发言者） */
export function keyPointsToNotes(k: ChatKeyPointsContent, lang: Lang = 'zh'): ChatNotesContent {
  const en = lang === 'en';
  const by = (who: string[]) => (who.length ? (en ? ` (${who.join(', ')})` : `（${who.join('、')}）`) : '');
  return normalizeNotes(
    {
      title: k.title,
      summary: k.summary,
      conclusions: k.consensus.map((c) => `${c.point}${by(c.who)}`),
      disagreements: k.disagreements,
      todos: k.todos.map((t) => ({ task: `${t.task}${by(t.who)}`, owner: t.owner, due: t.due })),
      open_questions: [],
    },
    lang,
  );
}


// ---------------- 新人对齐群信息 ----------------

/** 给新人的私密简报（仅本人可见） */
export interface ChatBriefContent {
  /** 前因后果，3 句话 */
  background: string[];
  /** 当前讨论的焦点 */
  focus: string;
  /** 最需要新人回答的问题（1–3 个） */
  questions: string[];
}

export interface ChatBrief {
  content: ChatBriefContent;
  /** 生成时群里最新消息的 seq：私密气泡显示在这条消息之后 */
  after_seq: number;
  created_at: number;
  model: string;
}

export interface ChatBriefState {
  brief: ChatBrief | null;
  /** 截止时间（入群时间 + CHAT_BRIEF_MS），过了不能再生成 */
  until: number;
  /** 入群后已经发过言（发言后不能再生成） */
  spoke: boolean;
}

/** 整理 AI 输出的新人简报 */
export function normalizeBrief(x: unknown): ChatBriefContent {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const list = (v: unknown, n: number, max: number) => (Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? [v] : []).map((s) => str(s, max)).filter(Boolean).slice(0, n);
  return { background: list(o.background, 3, 200), focus: str(o.focus, 300), questions: list(o.questions, 3, 200) };
}
