import { PGlite } from '@electric-sql/pglite';
import { afterAll, describe, expect, it } from 'vitest';
import { OP_SEND_DELAY_MS, type ActionRequest, type ActionUpdate, type KnowledgeBridge, type KnowledgeItem, type MailDraft } from '@meshwiki/schema';
import { buildIcs, createOperat, memoryMailer, OpError, type OpDb } from '../src';

const pgs: PGlite[] = [];
afterAll(async () => {
  for (const p of pgs) await p.close();
});

async function setup(opts: { mailer?: boolean; quota?: string | null } = {}) {
  const pg = new PGlite();
  pgs.push(pg);
  const db: OpDb = { query: async <T,>(sql: string, params?: unknown[]) => ({ rows: (await pg.query<T>(sql, params)).rows }) };
  let t = Date.UTC(2026, 11, 9, 2, 0);
  const mailer = memoryMailer();
  const saved = new Map<string, KnowledgeItem & { scope: string }>();
  const knowledge = {
    async create(_a, scope, item) {
      const id = `k${saved.size + 1}`;
      saved.set(id, { ...item, scope: scope.kind });
      return { system: 'meshwiki', scope, id, version: 1 };
    },
    async remove(_a, ref) {
      saved.delete(ref.id);
    },
  } as KnowledgeBridge;
  const updates: ActionUpdate[] = [];
  const op = createOperat({
    db,
    now: () => t,
    mailer: opts.mailer === false ? null : mailer,
    knowledge,
    timers: false,
    // 成员 b 没有开放；其他成员按 <id>@member.test
    directory: { emails: async (_a, _s, ids) => Object.fromEntries(ids.map((id) => [id, id === 'b' ? null : `${id}@member.test`])), self: async (id) => `${id}@self.test` },
    workspaces: async () => [{ id: 'ws1', name: '研发' }],
    quota: async () => opts.quota ?? null,
    onUpdate: (u) => void updates.push(u),
  });
  return { op, mailer, saved, updates, tick: (ms: number) => (t += ms), at: () => t };
}

const actor = { account_id: 'me', tz: 'Asia/Shanghai', lang: 'zh' as const, name: '小明' };
const event = (o: Partial<ActionRequest> = {}): ActionRequest => ({
  kind: 'calendar.create_event',
  actor,
  source: { app: 'meshchat', group_id: 'g1' },
  idempotency_key: 'k1',
  params: { title: '周会', start: Date.UTC(2026, 11, 16, 6, 0), end: 0, tz: 'Asia/Shanghai', attendees: [{ name: '甲', account_id: 'a' }, { name: '乙', account_id: 'b' }, { name: 'Bob', email: 'Bob@Example.com' }] },
  ...o,
});

describe('MeshOperat', () => {
  it('写日程：查成员邮箱（不发给前端）、外部地址与未开放提醒、幂等；平台发信逐封发邀请，撤回窗口后执行，可撤销', async () => {
    const { op, mailer, tick, updates } = await setup();
    const d = await op.plan(event());
    expect(d.status).toBe('draft');
    expect(d.target).toBe('platform_mail');
    expect(d.targets.map((x) => x.id)).toEqual(['platform_mail', 'ics']);
    const people = (d.params as { attendees: { name: string; email?: string; closed?: boolean }[] }).attendees;
    expect(people[0]).toEqual({ name: '甲', account_id: 'a' });
    expect(people[1]!.closed).toBe(true);
    expect(people[2]!.email).toBe('bob@example.com');
    expect(d.warnings.map((w) => w.code).sort()).toEqual(['closed', 'external']);
    expect((d.params as { end: number }).end - (d.params as { start: number }).start).toBe(3_600_000);
    // 同一个键再 plan 返回同一个动作
    expect((await op.plan(event())).id).toBe(d.id);
    // 只有本人能确认
    await expect(op.execute(d.id, 'other')).rejects.toThrow(OpError);

    const q = await op.execute(d.id, 'me');
    expect(q.status).toBe('queued');
    expect(q.run_at).toBe(q.updated_at + OP_SEND_DELAY_MS);
    expect(await op.tick()).toBe(0);
    tick(OP_SEND_DELAY_MS);
    expect(await op.tick()).toBe(1);
    const done = await op.get(d.id, 'me');
    expect(done.status).toBe('done');
    // 甲、Bob、自己各一封；乙没开放
    expect(mailer.sent.map((m) => m.to.email).sort()).toEqual(['a@member.test', 'bob@example.com', 'me@self.test']);
    expect(mailer.sent[0]!.fromName).toBe('小明');
    expect(mailer.sent[0]!.replyTo).toBe('me@self.test');
    expect(mailer.sent[0]!.ics!.method).toBe('REQUEST');
    expect(mailer.sent[0]!.ics!.content).toContain('ORGANIZER;CN="小明":mailto:me@self.test');
    // 每封只有一个参会人
    expect(mailer.sent[0]!.ics!.content.match(/ATTENDEE/g)).toHaveLength(1);
    expect(done.undoable).toBe(true);
    expect(updates.map((u) => u.status)).toEqual(['queued', 'running', 'done']);

    await op.undo(d.id, 'me');
    expect(mailer.sent.slice(3).every((m) => m.ics?.method === 'CANCEL')).toBe(true);
    expect((await op.get(d.id, 'me')).status).toBe('undone');
  });

  it('零授权：.ics 下载不带参会人，日历链接；mailto 只带本人填的外部地址', async () => {
    const { op } = await setup({ mailer: false });
    const d = await op.plan(event());
    expect(d.targets.map((x) => x.id)).toEqual(['ics']);
    expect(d.warnings.some((w) => w.code === 'invite_manually')).toBe(true);
    const r = await op.execute(d.id, 'me');
    expect(r.status).toBe('done');
    const ics = r.result!.files![0]!;
    expect(ics.name).toBe('周会.ics');
    expect(ics.content).toContain('DTSTART:20261216T060000Z');
    expect(ics.content).not.toContain('ATTENDEE');
    expect(r.result!.links!.map((l) => l.kind)).toEqual(['google', 'outlook']);
    expect(r.undoable).toBe(false);

    const m = await op.plan({ kind: 'mail.send', actor, source: { app: 'meshchat' }, idempotency_key: 'm1', params: { to: [{ name: '甲', account_id: 'a' }, { name: 'Bob', email: 'bob@example.com' }], subject: '纪要', body: '正文' } });
    expect(m.target).toBe('mailto');
    expect(m.warnings.some((w) => w.code === 'members_hidden')).toBe(true);
    const mr = await op.execute(m.id, 'me');
    expect(mr.result!.links![0]!.url).toBe('mailto:bob%40example.com?subject=%E7%BA%AA%E8%A6%81&body=%E6%AD%A3%E6%96%87');
  });

  it('发邮件：缺字段不能确认；撤回发送；邮件不能撤销；超出用量', async () => {
    const { op, mailer, tick } = await setup();
    const m = await op.plan({ kind: 'mail.send', actor, source: { app: 'meshchat' }, idempotency_key: 'm1', params: { to: [{ name: '甲', account_id: 'a' }], subject: '', body: '内容' } });
    expect(m.missing).toContain('subject');
    await expect(op.execute(m.id, 'me')).rejects.toThrow('还有必填内容没有填写');
    const q = await op.execute(m.id, 'me', { params: { subject: '会议纪要' } as Partial<MailDraft> });
    expect(q.status).toBe('queued');
    expect((await op.cancel(m.id, 'me')).status).toBe('cancelled');
    tick(OP_SEND_DELAY_MS);
    await op.tick();
    expect(mailer.sent).toHaveLength(0);

    const m2 = await op.plan({ kind: 'mail.send', actor, source: { app: 'meshchat' }, idempotency_key: 'm2', params: { to: [{ name: '甲', account_id: 'a' }], subject: 's', body: 'b' } });
    await op.execute(m2.id, 'me');
    tick(OP_SEND_DELAY_MS);
    await op.tick();
    expect(mailer.sent.map((x) => x.to.email)).toEqual(['a@member.test']);
    expect(mailer.sent[0]!.text).toContain('由 小明 通过 MeshChat 发送');
    expect((await op.get(m2.id, 'me')).undoable).toBe(false);
    await expect(op.undo(m2.id, 'me')).rejects.toThrow();
    expect(await op.countSince('me', 0)).toBe(1);

    const limited = await setup({ quota: '本月次数已用完' });
    const m3 = await limited.op.plan({ kind: 'mail.send', actor, source: { app: 'meshchat' }, idempotency_key: 'm3', params: { to: [{ name: 'x', email: 'x@y.com' }], subject: 's', body: 'b' } });
    await expect(limited.op.execute(m3.id, 'me')).rejects.toThrow('本月次数已用完');
  });

  it('写纪要：缺省存入个人 MeshWiki（MeshChat 标签），可改到工作区或下载；撤销删除；记住上次的方式', async () => {
    const { op, saved } = await setup();
    const req = (key: string): ActionRequest => ({ kind: 'notes.write', actor, source: { app: 'meshchat', group_id: 'g1' }, idempotency_key: key, params: { ref: 'chat-notes:n1', title: '周会纪要', markdown: '# 周会\n- 决定 A', origin: '群聊“研发群”' } });
    const d = await op.plan(req('n1'));
    expect(d.targets.map((x) => x.id)).toEqual(['meshwiki', 'meshwiki_ws:ws1', 'markdown']);
    expect(d.target).toBe('meshwiki');
    const r = await op.execute(d.id, 'me');
    expect(r.status).toBe('done');
    const item = saved.get(r.result!.external_id!)!;
    expect(item.scope).toBe('personal');
    expect(item.tags).toEqual(['MeshChat']);
    expect(item.local_key).toBe('chat-notes:n1');
    expect(item.snapshot.items[0]!.content_md).toContain('决定 A');
    await op.undo(d.id, 'me');
    expect(saved.size).toBe(0);

    const d2 = await op.plan(req('n2'));
    const r2 = await op.execute(d2.id, 'me', { target: 'markdown' });
    expect(r2.result!.files![0]).toMatchObject({ name: '周会纪要.md', mime: 'text/markdown' });
    // 下次缺省用上次确认的方式
    expect((await op.plan(req('n3'))).target).toBe('markdown');
  });

  it('.ics 转义与折行', () => {
    const ics = buildIcs({ title: '讨论, 方案; 一'.repeat(6), start: Date.UTC(2026, 0, 1), end: Date.UTC(2026, 0, 2), all_day: true, tz: 'Asia/Shanghai', attendees: [] }, { uid: 'x', method: 'PUBLISH', stamp: 0 });
    expect(ics).toContain('DTSTART;VALUE=DATE:20260101');
    expect(ics).toContain('讨论\\, 方案\\; 一');
    for (const line of ics.split('\r\n')) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
  });
});
