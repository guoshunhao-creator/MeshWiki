import {
  OP_NOTES_TAG,
  SHARE_SCHEMA,
  type ActionKind,
  type ActionLevel,
  type ActionProvider,
  type ActionResult,
  type CalendarEventDraft,
  type KnowledgeBridge,
  type MailDraft,
  type NotesWriteDraft,
  type OpActor,
  type OpPerson,
  type ShareSnapshot,
} from '@meshwiki/schema';
import { OpError } from './actions';
import { buildIcs, googleLink, outlookLink, whenText } from './ics';
import { createHmac } from 'node:crypto';
import type { Mailer } from './mailer';
import { davDelete, putEvent, putFile } from './dav';
import { deleteRepoFile, putRepoFile, type GitConfig } from './git';
import { safeFetch, type NetDeps } from './net';

/**
 * 内置连接器（P1：零授权 L0 + 平台内置 L1）。每个连接器声明能做哪些动作；
 * 执行时拿到的参数里有收件人邮箱（只在服务器内用）。以后的 SMTP、CalDAV、Google 等按同样的接口加在这里。
 */
export interface RunCtx {
  id: string;
  kind: ActionKind;
  params: CalendarEventDraft | MailDraft | NotesWriteDraft;
  actor: OpActor;
  /** 发起人自己的邮箱（平台发信的回复地址、日程组织者） */
  selfEmail: string | null;
  /** 落点参数（如工作区 ID） */
  arg: string | null;
  label?: string;
  now: number;
  /** 撤销时：执行结果 */
  result?: ActionResult;
  /** 落点是用户的外部连接（conn:<ID>）时：设置、已解密的凭据；邮箱连接另有建好的发信器 */
  conn?: { config: Record<string, unknown>; secret: Record<string, string>; mailer?: Mailer; email?: string };
}

export interface ConnectorEnv {
  mailer: Mailer | null;
  knowledge: KnowledgeBridge | null;
  /** 访问用户填写的外部地址（CalDAV / WebDAV / Webhook） */
  net: NetDeps;
}

export interface Connector {
  provider: ActionProvider;
  level: ActionLevel;
  kinds: ActionKind[];
  /** 确认后先等一个“撤回发送”窗口再执行（发信类） */
  delayed?: boolean;
  /** 不可用的原因代码；可用时为 null */
  unavailable(env: ConnectorEnv): string | null;
  run(env: ConnectorEnv, x: RunCtx): Promise<ActionResult>;
  undo?(env: ConnectorEnv, x: RunCtx): Promise<void>;
}

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').trim().slice(0, 80) || 'meshop';
const en = (x: RunCtx) => x.actor.lang === 'en';

/** 收件人：开放了的群成员和群外地址（有邮箱）；copy 时加上自己 */
function recipients(list: OpPerson[], x: RunCtx, copy: boolean): { name: string; email: string }[] {
  const out = list.filter((p) => p.email && !p.closed).map((p) => ({ name: p.name, email: p.email! }));
  if (copy && x.selfEmail && !out.some((p) => p.email === x.selfEmail)) out.push({ name: x.actor.name ?? x.selfEmail, email: x.selfEmail });
  return out;
}

/** 逐封发送（每封只有一个收件人，互相看不到地址）；网络错误重试 2 次 */
async function sendEach<T>(list: T[], send: (r: T) => Promise<unknown>): Promise<{ sent: number; failed: number; lastError: string | null }> {
  let sent = 0;
  let failed = 0;
  let lastError: string | null = null;
  for (const r of list) {
    let ok = false;
    for (let i = 0; i < 3 && !ok; i++) {
      try {
        await send(r);
        ok = true;
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e);
      }
    }
    if (ok) sent++;
    else failed++;
  }
  return { sent, failed, lastError };
}

const footer = (x: RunCtx) =>
  en(x) ? `\n\n—\nSent by ${x.actor.name ?? 'a MeshChat user'} via MeshChat. Reply to this email to reach them directly.` : `\n\n—\n由 ${x.actor.name ?? 'MeshChat 用户'} 通过 MeshChat 发送，直接回复即可联系对方。`;

function eventText(ev: CalendarEventDraft, x: RunCtx): string {
  const lines = [ev.title, whenText(ev, x.actor.lang)];
  if (ev.location) lines.push(en(x) ? `Location: ${ev.location}` : `地点：${ev.location}`);
  if (ev.description) lines.push('', ev.description);
  return lines.join('\n');
}

const uidOf = (id: string) => `${id}@meshoperat`;


const connMailer = (x: RunCtx) => {
  if (!x.conn?.mailer) throw new OpError('邮箱连接不可用，请在连接管理里重新添加');
  return x.conn.mailer;
};
const connOf = (x: RunCtx) => {
  if (!x.conn) throw new OpError('连接不可用，请在连接管理里重新添加');
  return x.conn;
};
const davAuth = (x: RunCtx) => {
  const c = connOf(x);
  return { user: String(c.config.username ?? ''), pass: c.secret.pass ?? '' };
};

const gitOf = (x: RunCtx) => {
  const c = connOf(x);
  const cfg: GitConfig = { host: c.config.host_kind === 'gitee' ? 'gitee' : 'github', repo: String(c.config.repo ?? ''), branch: String(c.config.branch ?? 'main') };
  return { cfg, token: c.secret.token ?? '', folder: String(c.config.folder ?? 'MeshChat').split('/').filter(Boolean) };
};

/** Webhook：POST JSON，带 HMAC-SHA256 签名（x-meshop-signature: sha256=<hex>，密钥在添加连接时给用户） */
async function webhook(x: RunCtx, env: ConnectorEnv, payload: Record<string, unknown>) {
  const c = connOf(x);
  const body = JSON.stringify({ ...payload, action_id: x.id, at: x.now });
  const sig = createHmac('sha256', c.secret.key ?? '').update(body).digest('hex');
  const r = await safeFetch(String(c.config.url), { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'MeshOperat-Webhook/1', 'x-meshop-event': String(payload.event), 'x-meshop-signature': `sha256=${sig}` }, body }, env.net);
  if (r.status < 200 || r.status >= 300) throw new OpError(`Webhook 返回错误（${r.status}）`);
}

/** 发邮件或日程邀请（平台发信 / 用户邮箱共用）；platform 时发件人是“某某 via MeshChat”、回复到本人，并加一行说明 */
async function sendVia(mailer: Mailer, x: RunCtx, provider: 'platform_mail' | 'smtp', level: ActionLevel, platform: boolean): Promise<ActionResult> {
  const self = platform ? x.selfEmail : (x.conn?.email ?? x.selfEmail);
  const tail = platform ? footer(x) : '';
  const fromName = x.actor.name ?? 'MeshChat';
  if (x.kind === 'mail.send') {
    const p = x.params as MailDraft;
    const to = recipients(p.to, { ...x, selfEmail: self }, !!p.copy_me);
    if (!to.length) throw new OpError('没有可以发送的收件人');
    const r = await sendEach(to, (t) => mailer.send({ fromName, replyTo: platform ? (x.selfEmail ?? undefined) : undefined, to: t, subject: p.subject, text: p.body + tail }));
    if (!r.sent) throw new OpError(`发信失败：${r.lastError ?? ''}`);
    return { provider, level, sent: r.sent, ...(r.failed ? { failed: r.failed } : {}), ...(x.label ? { label: x.label } : {}) };
  }
  const ev = x.params as CalendarEventDraft;
  const to = recipients(ev.attendees, { ...x, selfEmail: self }, ev.copy_me !== false);
  if (!to.length) throw new OpError('没有可以发送的收件人');
  const organizer = { name: fromName, email: self ?? 'noreply@meshchat.invalid' };
  const subject = en(x) ? `Invitation: ${ev.title} (${whenText(ev, 'en')})` : `邀请：${ev.title}（${whenText(ev, 'zh')}）`;
  const r = await sendEach(to, (t) =>
    mailer.send({
      fromName,
      replyTo: platform ? (x.selfEmail ?? undefined) : undefined,
      to: t,
      subject,
      text: eventText(ev, x) + tail,
      ics: { method: 'REQUEST', content: buildIcs(ev, { uid: uidOf(x.id), method: 'REQUEST', stamp: x.now, organizer, attendees: [t] }) },
    }),
  );
  if (!r.sent) throw new OpError(`发信失败：${r.lastError ?? ''}`);
  return { provider, level, sent: r.sent, ...(r.failed ? { failed: r.failed } : {}), external_id: uidOf(x.id), ...(x.label ? { label: x.label } : {}) };
}

/** 撤销：只有日程能撤销，给收到邀请的人发取消通知（邮件发出后无法撤回） */
async function cancelVia(mailer: Mailer, x: RunCtx, platform: boolean) {
  if (x.kind !== 'calendar.create_event') throw new OpError('邮件已发出，无法撤回');
  const self = platform ? x.selfEmail : (x.conn?.email ?? x.selfEmail);
  const ev = x.params as CalendarEventDraft;
  const to = recipients(ev.attendees, { ...x, selfEmail: self }, ev.copy_me !== false);
  const organizer = { name: x.actor.name ?? 'MeshChat', email: self ?? 'noreply@meshchat.invalid' };
  const subject = en(x) ? `Canceled: ${ev.title} (${whenText(ev, 'en')})` : `已取消：${ev.title}（${whenText(ev, 'zh')}）`;
  const r = await sendEach(to, (t) =>
    mailer.send({ fromName: organizer.name, replyTo: platform ? (x.selfEmail ?? undefined) : undefined, to: t, subject, text: eventText(ev, x) + (platform ? footer(x) : ''), ics: { method: 'CANCEL', content: buildIcs(ev, { uid: uidOf(x.id), method: 'CANCEL', stamp: x.now, sequence: 1, organizer, attendees: [t] }) } }),
  );
  if (!r.sent && to.length) throw new OpError(`发信失败：${r.lastError ?? ''}`);
}

export const CONNECTORS: Connector[] = [
  // 用户自己的邮箱（SMTP + 授权码，连接管理里添加）：发件人就是本人的地址，日程邀请同样以 .ics 发出
  {
    provider: 'smtp',
    level: 'L2',
    kinds: ['mail.send', 'calendar.create_event'],
    delayed: true,
    unavailable: () => null,
    run: (_env, x) => sendVia(connMailer(x), x, 'smtp', 'L2', false),
    undo: (_env, x) => cancelVia(connMailer(x), x, false),
  },
  // 平台发信：邮件逐封发出；日程以 .ics 邀请发到参会人邮箱（任何日历都能直接接受），撤销时发取消通知
  {
    provider: 'platform_mail',
    level: 'L1',
    kinds: ['mail.send', 'calendar.create_event'],
    delayed: true,
    unavailable: (env) => (env.mailer ? null : 'no_mailer'),
    run: (env, x) => sendVia(env.mailer!, x, 'platform_mail', 'L1', true),
    undo: (env, x) => cancelVia(env.mailer!, x, true),
  },
  // 零授权日程：.ics 文件（不带参会人，导入自己的日历）+ “添加到 Google / Outlook 日历”链接
  {
    provider: 'ics',
    level: 'L0',
    kinds: ['calendar.create_event'],
    unavailable: () => null,
    async run(_env, x) {
      const ev = x.params as CalendarEventDraft;
      const content = buildIcs(ev, { uid: uidOf(x.id), method: 'PUBLISH', stamp: x.now });
      return {
        provider: 'ics',
        level: 'L0',
        files: [{ name: `${safeName(ev.title)}.ics`, mime: 'text/calendar', content }],
        links: [
          { kind: 'google', url: googleLink(ev) },
          { kind: 'outlook', url: outlookLink(ev) },
        ],
      };
    },
  },
  // 零授权邮件：打开写信（只带本人填的群外地址；群成员的邮箱不会出现在这里）+ 全文复制
  {
    provider: 'mailto',
    level: 'L0',
    kinds: ['mail.send'],
    unavailable: () => null,
    async run(_env, x) {
      const p = x.params as MailDraft;
      const to = p.to.filter((t) => !t.account_id && t.email).map((t) => t.email!);
      const MAX_BODY = 1500;
      const body = p.body.length > MAX_BODY ? `${p.body.slice(0, MAX_BODY)}\n…` : p.body;
      const url = `mailto:${to.map(encodeURIComponent).join(',')}?subject=${encodeURIComponent(p.subject)}&body=${encodeURIComponent(body)}`;
      const head = en(x) ? `Subject: ${p.subject}` : `主题：${p.subject}`;
      return { provider: 'mailto', level: 'L0', links: [{ kind: 'mailto', url }], files: [{ name: `${safeName(p.subject)}.txt`, mime: 'text/plain', content: `${head}\n\n${p.body}` }] };
    },
  },
  // 存入本人的 MeshWiki：服务器收件箱，扩展同步到本地知识库，放在 MeshChat 标签下；同一份纪要再存为更新；撤销即删除
  {
    provider: 'meshwiki',
    level: 'L1',
    kinds: ['notes.write'],
    unavailable: (env) => (env.knowledge ? null : 'no_meshwiki'),
    async run(env, x) {
      const p = x.params as NotesWriteDraft;
      const ref = await env.knowledge!.create({ account_id: x.actor.account_id }, { kind: 'personal' }, knowledgeItem(p, x));
      return { provider: 'meshwiki', level: 'L1', external_id: ref.id };
    },
    async undo(env, x) {
      if (x.result?.external_id) await env.knowledge!.remove({ account_id: x.actor.account_id }, { scope: { kind: 'personal' }, id: x.result.external_id });
    },
  },
  // 存入 MeshWiki 团队工作区（本人是可写成员的工作区）
  {
    provider: 'meshwiki_ws',
    level: 'L1',
    kinds: ['notes.write'],
    unavailable: (env) => (env.knowledge ? null : 'no_meshwiki'),
    async run(env, x) {
      const p = x.params as NotesWriteDraft;
      const ref = await env.knowledge!.create({ account_id: x.actor.account_id }, { kind: 'workspace', id: x.arg! }, knowledgeItem(p, x));
      return { provider: 'meshwiki_ws', level: 'L1', external_id: ref.id, label: x.label };
    },
    async undo(env, x) {
      if (x.result?.external_id) await env.knowledge!.remove({ account_id: x.actor.account_id }, { scope: { kind: 'workspace', id: x.arg! }, id: x.result.external_id });
    },
  },
  // 零授权纪要：下载 / 复制 Markdown
  {
    provider: 'markdown',
    level: 'L0',
    kinds: ['notes.write'],
    unavailable: () => null,
    async run(_env, x) {
      const p = x.params as NotesWriteDraft;
      return { provider: 'markdown', level: 'L0', files: [{ name: `${safeName(p.title)}.md`, mime: 'text/markdown', content: p.markdown }] };
    },
  },
  // 本群的纪要位置（群主设置）：执行时换成群主的落点、用群主的连接写入（见 api.ts）；只能写入，不能撤销
  {
    provider: 'group',
    level: 'L1',
    kinds: ['notes.write'],
    unavailable: () => null,
    async run() {
      throw new OpError('本群的纪要位置已不可用，请换一种方式');
    },
  },
  // 用户的日历（CalDAV：iCloud、飞书、钉钉、Fastmail、Nextcloud…）：直接写进自己的日历，撤销时删除；不通知参会人
  {
    provider: 'caldav',
    level: 'L2',
    kinds: ['calendar.create_event'],
    unavailable: () => null,
    async run(env, x) {
      const ev = x.params as CalendarEventDraft;
      const c = connOf(x);
      const ics = buildIcs(ev, { uid: uidOf(x.id), method: null, stamp: x.now });
      const url = await putEvent(String(c.config.calendar_url), x.id, ics, davAuth(x), env.net);
      return { provider: 'caldav', level: 'L2', external_id: url, ...(x.label ? { label: x.label } : {}) };
    },
    async undo(env, x) {
      if (x.result?.external_id) await davDelete(x.result.external_id, davAuth(x), env.net);
    },
  },
  // 用户的网盘（WebDAV：坚果云、Nextcloud、群晖…）：纪要存成 .md 文件（文件夹 / 年份 / 标题.md），撤销时删除
  {
    provider: 'webdav',
    level: 'L2',
    kinds: ['notes.write'],
    unavailable: () => null,
    async run(env, x) {
      const p = x.params as NotesWriteDraft;
      const c = connOf(x);
      const folder = String(c.config.folder ?? 'MeshChat').split('/').map((s) => s.trim()).filter(Boolean);
      const year = String(new Date(x.now).getFullYear());
      const url = await putFile(String(c.config.url), [...folder, year], `${safeName(p.title)}.md`, p.markdown, 'text/markdown', davAuth(x), env.net);
      return { provider: 'webdav', level: 'L2', external_id: url, ...(x.label ? { label: x.label } : {}) };
    },
    async undo(env, x) {
      if (x.result?.external_id) await davDelete(x.result.external_id, davAuth(x), env.net);
    },
  },
  // Git 仓库（GitHub / Gitee）：纪要存成 文件夹/年份/标题.md（同名覆盖即更新），撤销删除文件
  {
    provider: 'git',
    level: 'L2',
    kinds: ['notes.write'],
    unavailable: () => null,
    async run(env, x) {
      const p = x.params as NotesWriteDraft;
      const { cfg, token, folder } = gitOf(x);
      const path = [...folder, String(new Date(x.now).getFullYear()), `${safeName(p.title)}.md`].join('/');
      await putRepoFile(cfg, token, path, p.markdown, `MeshChat: ${p.title}`.slice(0, 200), env.net);
      return { provider: 'git', level: 'L2', external_id: path, ...(x.label ? { label: x.label } : {}) };
    },
    async undo(env, x) {
      const { cfg, token } = gitOf(x);
      if (x.result?.external_id) await deleteRepoFile(cfg, token, x.result.external_id, `MeshChat: remove ${(x.params as NotesWriteDraft).title}`.slice(0, 200), env.net);
    },
  },
  // Webhook：纪要推到用户自己的地址（JSON + Markdown，带签名）；撤销时推一条 notes.delete
  {
    provider: 'webhook',
    level: 'L2',
    kinds: ['notes.write'],
    unavailable: () => null,
    async run(env, x) {
      const p = x.params as NotesWriteDraft;
      await webhook(x, env, { event: 'notes.write', ref: p.ref, title: p.title, markdown: p.markdown, tags: p.tags ?? [OP_NOTES_TAG], origin: p.origin ?? null });
      return { provider: 'webhook', level: 'L2', external_id: p.ref, ...(x.label ? { label: x.label } : {}) };
    },
    async undo(env, x) {
      await webhook(x, env, { event: 'notes.delete', ref: (x.params as NotesWriteDraft).ref });
    },
  },
];

export const connectorOf = (provider: ActionProvider) => CONNECTORS.find((c) => c.provider === provider)!;

/** 纪要 → MeshWiki 知识条目（分享快照格式，扩展与网页都能直接显示） */
function knowledgeItem(p: NotesWriteDraft, x: RunCtx) {
  const snapshot: ShareSnapshot = {
    schema: SHARE_SCHEMA,
    title: p.title,
    note_md: p.origin ?? '',
    created_at: x.now,
    sources: [{ platform: 'meshchat', source_type: 'ai_chat', title: p.origin ?? p.title, url: null, captured_at: x.now }],
    items: [{ role: 'assistant', content_md: p.markdown, content_format: 'markdown', model_name: null, author: en(x) ? 'MeshChat notes' : 'MeshChat 纪要', source_index: 0 }],
  };
  return { kind: 'chat-notes' as const, title: p.title, snapshot, local_key: p.ref.replace(/[^A-Za-z0-9:_-]/g, '_'), tags: p.tags?.length ? p.tags : [OP_NOTES_TAG], provenance: { system: 'meshchat' as const, group_name: p.origin, authors: [] } };
}
