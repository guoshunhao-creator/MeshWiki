import type { CalendarEventDraft } from '@meshwiki/schema';

/**
 * iCalendar（RFC 5545）：下载用 PUBLISH，邀请用 REQUEST，撤销用 CANCEL。
 * 时间一律写 UTC（…Z），全天日程按发起人时区取日期（VALUE=DATE）。
 */

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const utc = (ms: number) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
};

/** 某时刻在时区 tz 里的年月日时分 */
export function partsIn(ms: number, tz: string) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const o = Object.fromEntries(f.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return { y: Number(o.year), m: Number(o.month), d: Number(o.day), h: Number(o.hour), min: Number(o.minute) };
}
const ymd = (ms: number, tz: string) => {
  const p = partsIn(ms, tz);
  return `${p.y}${pad(p.m)}${pad(p.d)}`;
};

export const isTimeZone = (tz: unknown): tz is string => {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const quoted = (s: string) => `"${s.replace(/["\r\n]/g, ' ')}"`;

/** 按 75 字节折行（续行以空格开头；不切断 UTF-8 字符） */
function fold(line: string): string {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out: string[] = [];
  let cur = '';
  let len = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (len + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = '';
      len = 0;
    }
    cur += ch;
    len += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

export interface IcsOptions {
  uid: string;
  /** null：写进 CalDAV 日历的对象（不带 METHOD） */
  method: 'PUBLISH' | 'REQUEST' | 'CANCEL' | null;
  stamp: number;
  sequence?: number;
  organizer?: { name: string; email: string };
  attendees?: { name: string; email: string }[];
}

export function buildIcs(ev: CalendarEventDraft, o: IcsOptions): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Mesh//MeshOperat//ZH', 'CALSCALE:GREGORIAN', ...(o.method ? [`METHOD:${o.method}`] : []), 'BEGIN:VEVENT', `UID:${o.uid}`, `DTSTAMP:${utc(o.stamp)}`, `SEQUENCE:${o.sequence ?? 0}`];
  if (ev.all_day) {
    lines.push(`DTSTART;VALUE=DATE:${ymd(ev.start, ev.tz)}`, `DTEND;VALUE=DATE:${ymd(ev.end, ev.tz)}`);
  } else {
    lines.push(`DTSTART:${utc(ev.start)}`, `DTEND:${utc(ev.end)}`);
  }
  lines.push(`SUMMARY:${esc(ev.title)}`);
  if (ev.location) lines.push(`LOCATION:${esc(ev.location)}`);
  if (ev.description) lines.push(`DESCRIPTION:${esc(ev.description)}`);
  if (o.organizer) lines.push(`ORGANIZER;CN=${quoted(o.organizer.name)}:mailto:${o.organizer.email}`);
  for (const a of o.attendees ?? []) lines.push(`ATTENDEE;CN=${quoted(a.name)};ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${a.email}`);
  lines.push(`STATUS:${o.method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED'}`, 'END:VEVENT', 'END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

/** “添加到 Google 日历”模板链接（用户点开后自己保存） */
export function googleLink(ev: CalendarEventDraft): string {
  const dates = ev.all_day ? `${ymd(ev.start, ev.tz)}/${ymd(ev.end, ev.tz)}` : `${utc(ev.start)}/${utc(ev.end)}`;
  const q = new URLSearchParams({ action: 'TEMPLATE', text: ev.title, dates, ctz: ev.tz });
  if (ev.description) q.set('details', ev.description.slice(0, 1500));
  if (ev.location) q.set('location', ev.location);
  return `https://calendar.google.com/calendar/render?${q}`;
}

/** “添加到 Outlook 日历”链接 */
export function outlookLink(ev: CalendarEventDraft): string {
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const day = (ms: number) => {
    const p = partsIn(ms, ev.tz);
    return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
  };
  const q = new URLSearchParams({ path: '/calendar/action/compose', rru: 'addevent', subject: ev.title, startdt: ev.all_day ? day(ev.start) : iso(ev.start), enddt: ev.all_day ? day(ev.end) : iso(ev.end) });
  if (ev.all_day) q.set('allday', 'true');
  if (ev.description) q.set('body', ev.description.slice(0, 1500));
  if (ev.location) q.set('location', ev.location);
  return `https://outlook.live.com/calendar/0/deeplink/compose?${q}`;
}

/** 给人看的时间：2026-12-16 周三 14:00–15:00（Asia/Shanghai） */
export function whenText(ev: Pick<CalendarEventDraft, 'start' | 'end' | 'tz' | 'all_day'>, lang: 'zh' | 'en'): string {
  const f = (ms: number, opt: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'zh-CN', { timeZone: ev.tz, ...opt }).format(new Date(ms));
  const date: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric', weekday: 'short' };
  const time: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  if (ev.all_day) {
    const last = ev.end - 86_400_000;
    const a = f(ev.start, date);
    const b = f(last, date);
    const d = a === b ? a : `${a} – ${b}`;
    return lang === 'en' ? `${d} (${ev.tz})` : `${d}（${ev.tz}）`;
  }
  const sameDay = ymd(ev.start, ev.tz) === ymd(ev.end, ev.tz);
  const s = `${f(ev.start, date)} ${f(ev.start, time)}–${sameDay ? f(ev.end, time) : `${f(ev.end, date)} ${f(ev.end, time)}`}`;
  return lang === 'en' ? `${s} (${ev.tz})` : `${s}（${ev.tz}）`;
}

/**
 * 时区里的本地时间 → 毫秒时间戳：“2026-12-16T14:00”或“2026-12-16”（当天 0 点）。格式不对返回 null。
 * 夏令时跳过的时刻按向后顺延处理。
 */
export function zonedToEpoch(local: string, tz: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2})?)?$/.exec(local.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0)];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const want = Date.UTC(y, mo - 1, d, h, mi);
  let guess = want;
  for (let i = 0; i < 3; i++) {
    const p = partsIn(guess, tz);
    const diff = want - Date.UTC(p.y, p.m - 1, p.d, p.h, p.min);
    if (!diff) return guess;
    guess += diff;
  }
  return guess;
}
