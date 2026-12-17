import {
  isEmail,
  OP_MAX_RECIPIENTS,
  OP_NOTES_TAG,
  type ActionKind,
  type ActionParams,
  type CalendarEventDraft,
  type MailDraft,
  type NotesWriteDraft,
  type OpActor,
  type OpPerson,
} from '@meshwiki/schema';
import { isTimeZone } from './ics';

/** Operat 的错误：message 为中文（前端经 i18n-server 翻译），status 为建议的 HTTP 状态 */
export class OpError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 402 | 403 | 404 | 409 | 429 | 503 = 400,
  ) {
    super(message);
  }
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim().slice(0, max) : '');

export interface Normalized<P extends ActionParams = ActionParams> {
  params: P;
  /** 缺少的字段（title、start、subject、body、recipients、email:<名字>） */
  missing: string[];
  /** 收件人超过上限，多出的已去掉 */
  truncated: boolean;
}

/** 参会人 / 收件人：去重（账号或邮箱），没有账号也没有有效邮箱的记入 missing */
function people(raw: unknown, missing: string[]): { list: OpPerson[]; truncated: boolean } {
  const list: OpPerson[] = [];
  const seen = new Set<string>();
  for (const r of Array.isArray(raw) ? raw : []) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const email = str(o.email, 254).toLowerCase();
    const account = typeof o.account_id === 'string' && /^[\w-]{1,64}$/.test(o.account_id) ? o.account_id : undefined;
    const name = str(o.name, 60) || (email ? email.split('@')[0]! : '');
    // 只有名字（不是群成员、也没有邮箱）：留在名单里等用户补邮箱，不会发给他
    if (!account && !isEmail(email)) {
      if (!name || seen.has(`n:${name}`)) continue;
      seen.add(`n:${name}`);
      missing.push(`email:${name}`);
      list.push({ name });
      continue;
    }
    const key = account ? `a:${account}` : `e:${email}`;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(account ? { name: name || '?', account_id: account, ...(isEmail(email) ? { email } : {}), ...(o.closed === true ? { closed: true } : {}) } : { name, email });
  }
  return { list: list.slice(0, OP_MAX_RECIPIENTS), truncated: list.length > OP_MAX_RECIPIENTS };
}

function calendar(raw: Record<string, unknown>, actor: OpActor): Normalized<CalendarEventDraft> {
  const missing: string[] = [];
  const title = str(raw.title, 200);
  if (!title) missing.push('title');
  const tz = isTimeZone(raw.tz) ? raw.tz : actor.tz;
  let start = Number(raw.start);
  if (!Number.isFinite(start) || start <= 0) {
    missing.push('start');
    start = 0;
  }
  const allDay = raw.all_day === true;
  let end = Number(raw.end);
  if (!Number.isFinite(end) || end <= start) end = start + (allDay ? DAY : HOUR);
  // 全天日程至少一天（.ics 的结束日期不含当天）
  if (allDay && end - start < DAY) end = start + DAY;
  const p = people(raw.attendees, missing);
  return {
    params: {
      title,
      start,
      end,
      ...(allDay ? { all_day: true } : {}),
      tz,
      ...(str(raw.location, 200) ? { location: str(raw.location, 200) } : {}),
      ...(str(raw.description, 4000) ? { description: str(raw.description, 4000) } : {}),
      attendees: p.list,
      copy_me: raw.copy_me !== false,
    },
    missing,
    truncated: p.truncated,
  };
}

function mail(raw: Record<string, unknown>): Normalized<MailDraft> {
  const missing: string[] = [];
  const subject = str(raw.subject, 200).replace(/\n/g, ' ');
  const body = str(raw.body, 20_000);
  if (!subject) missing.push('subject');
  if (!body) missing.push('body');
  const p = people(raw.to, missing);
  if (!p.list.some((x) => x.account_id || x.email)) missing.push('recipients');
  return { params: { to: p.list, subject, body, copy_me: raw.copy_me === true }, missing, truncated: p.truncated };
}

function notes(raw: Record<string, unknown>): Normalized<NotesWriteDraft> {
  const ref = typeof raw.ref === 'string' && /^[\w:.-]{1,100}$/.test(raw.ref) ? raw.ref : '';
  if (!ref) throw new OpError('纪要标识无效');
  const missing: string[] = [];
  const title = str(raw.title, 200);
  const markdown = str(raw.markdown, 200_000);
  if (!title) missing.push('title');
  if (!markdown) missing.push('body');
  const tags = (Array.isArray(raw.tags) ? raw.tags : [OP_NOTES_TAG]).map((t) => str(t, 40)).filter(Boolean).slice(0, 5);
  return { params: { ref, title, markdown, tags: tags.length ? tags : [OP_NOTES_TAG], ...(str(raw.origin, 200) ? { origin: str(raw.origin, 200) } : {}) }, missing, truncated: false };
}

/** 校验与规范化（plan 与确认前修改都走这里） */
export function normalize(kind: ActionKind, raw: unknown, actor: OpActor): Normalized {
  if (!raw || typeof raw !== 'object') throw new OpError('参数无效');
  const o = raw as Record<string, unknown>;
  if (kind === 'calendar.create_event') return calendar(o, actor);
  if (kind === 'mail.send') return mail(o);
  if (kind === 'notes.write') return notes(o);
  throw new OpError('不支持的动作');
}

/** 动作里的人（参会人 / 收件人） */
export const peopleOf = (kind: ActionKind, p: ActionParams): OpPerson[] => (kind === 'calendar.create_event' ? (p as CalendarEventDraft).attendees : kind === 'mail.send' ? (p as MailDraft).to : []);
export const withPeople = (kind: ActionKind, p: ActionParams, list: OpPerson[]): ActionParams =>
  kind === 'calendar.create_event' ? { ...(p as CalendarEventDraft), attendees: list } : kind === 'mail.send' ? { ...(p as MailDraft), to: list } : p;

export const LONG_EVENT_MS = 14 * DAY;
