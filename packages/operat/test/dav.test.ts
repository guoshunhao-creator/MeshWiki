import { createHmac } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, describe, expect, it } from 'vitest';
import type { ActionRequest, KnowledgeBridge } from '@meshwiki/schema';
import { checkUrl, createOperat, isPrivateIp, type OpDb } from '../src';

const pgs: PGlite[] = [];
afterAll(async () => {
  for (const p of pgs) await p.close();
});

const AUTH = `Basic ${Buffer.from('u1:pw').toString('base64')}`;
const ms = (inner: string) => `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">${inner}</d:multistatus>`;

/** 模拟的 CalDAV / WebDAV / Webhook 服务器 */
function fakeServer() {
  const files = new Map<string, string>();
  const hooks: { body: string; sig: string | null; event: string | null }[] = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const u = new URL(url);
    const h = new Headers(init.headers);
    const m = init.method ?? 'GET';
    if (u.host === 'hook.test') {
      hooks.push({ body: String(init.body), sig: h.get('x-meshop-signature'), event: h.get('x-meshop-event') });
      return new Response('ok', { status: 200 });
    }
    if (u.host === 'api.github.com') {
      if (h.get('authorization') !== 'Bearer tok') return new Response('{}', { status: 401 });
      if (m === 'GET' && u.pathname === '/repos/me/notes') return Response.json({ default_branch: 'main', permissions: { push: true } });
      const path = decodeURIComponent(u.pathname.replace('/repos/me/notes/contents/', ''));
      if (m === 'GET') return files.has(`git:${path}`) ? Response.json({ sha: 'sha1' }) : new Response('{}', { status: 404 });
      if (m === 'PUT') {
        const b = JSON.parse(String(init.body)) as { content: string; branch: string; sha?: string };
        if (files.has(`git:${path}`) && b.sha !== 'sha1') return new Response('{}', { status: 409 });
        files.set(`git:${path}`, Buffer.from(b.content, 'base64').toString());
        return Response.json({}, { status: 201 });
      }
      if (m === 'DELETE') return files.delete(`git:${path}`), Response.json({});
    }
    // 模拟中国大陆的 iCloud 账号：国际服务器拒绝（403），中国区服务器可以登录
    if (u.host === 'caldav.icloud.com') return new Response(null, { status: 403 });
    if (h.get('authorization') !== AUTH) return new Response('', { status: 401 });
    const p = u.pathname;
    if (u.host === 'cal.test' || u.host === 'caldav.icloud.com.cn') {
      if (m === 'PROPFIND' && p === '/') return new Response(ms('<d:response><d:href>/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/principals/u1/</d:href></d:current-user-principal></d:prop></d:propstat></d:response>'), { status: 207 });
      if (m === 'PROPFIND' && p === '/principals/u1/') return new Response(ms('<d:response><d:href>/principals/u1/</d:href><d:propstat><d:prop><cal:calendar-home-set><d:href>/cal/u1/</d:href></cal:calendar-home-set></d:prop></d:propstat></d:response>'), { status: 207 });
      if (m === 'PROPFIND' && p === '/cal/u1/')
        return new Response(
          ms(
            '<d:response><d:href>/cal/u1/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>' +
              '<d:response><d:href>/cal/u1/work/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><cal:calendar/></d:resourcetype><d:displayname>工作</d:displayname><cal:supported-calendar-component-set><cal:comp name="VEVENT"/></cal:supported-calendar-component-set></d:prop></d:propstat></d:response>' +
              // iCloud 的写法：默认命名空间、单引号属性
              `<response xmlns="DAV:"><href>/cal/u1/home/</href><propstat><prop><resourcetype xmlns="DAV:"><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype><displayname xmlns="DAV:">Study</displayname><supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav"><comp name='VEVENT' xmlns='urn:ietf:params:xml:ns:caldav'/></supported-calendar-component-set></prop></propstat></response>` +
              `<response xmlns="DAV:"><href>/cal/u1/inbox/</href><propstat><prop><resourcetype xmlns="DAV:"><collection/><schedule-inbox xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype><supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav"><comp name='VEVENT'/></supported-calendar-component-set></prop></propstat></response>` +
              '<d:response><d:href>/cal/u1/tasks/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><cal:calendar/></d:resourcetype><d:displayname>任务</d:displayname><cal:supported-calendar-component-set><cal:comp name="VTODO"/></cal:supported-calendar-component-set></d:prop></d:propstat></d:response>',
          ),
          { status: 207 },
        );
      if (m === 'PROPFIND' && p === '/cal/u1/work/') return new Response(ms('<d:response><d:href>/cal/u1/work/</d:href></d:response>'), { status: 207 });
    }
    if (u.host === 'dav.test' && m === 'PROPFIND' && p === '/dav/') return new Response(ms('<d:response><d:href>/dav/</d:href></d:response>'), { status: 207 });
    if (m === 'MKCOL') return new Response('', { status: files.has(p) ? 405 : (files.set(p, '<dir>'), 201) });
    if (m === 'PUT') return files.set(p, String(init.body)), new Response('', { status: 201 });
    if (m === 'DELETE') return new Response(null, { status: files.delete(p) ? 204 : 404 });
    return new Response('', { status: 404 });
  };
  const lookup = async (host: string) => (host === 'evil.test' ? ['10.0.0.5'] : ['93.184.216.34']);
  return { files, hooks, net: { fetch, lookup } };
}

async function setup() {
  const pg = new PGlite();
  pgs.push(pg);
  const db: OpDb = { query: async <T,>(sql: string, params?: unknown[]) => ({ rows: (await pg.query<T>(sql, params)).rows }) };
  const srv = fakeServer();
  const saved: { actor: string; scope: string }[] = [];
  const knowledge = {
    async create(a: { account_id: string }, scope: { kind: 'workspace'; id: string } | { kind: 'personal' }) {
      saved.push({ actor: a.account_id, scope: scope.kind === 'workspace' ? scope.id : 'personal' });
      return { system: 'meshwiki', scope, id: `k${saved.length}`, version: 1 };
    },
    async remove() {},
  } as unknown as KnowledgeBridge;
  const op = createOperat({
    db,
    timers: false,
    knowledge,
    net: srv.net,
    seal: { seal: (s) => `s:${s}`, open: (s) => s.slice(2) },
    workspaces: async (id) => (id === 'owner' ? [{ id: 'ws1', name: '研发' }] : []),
  });
  return { op, srv, saved };
}
const actor = (id: string) => ({ account_id: id, tz: 'Asia/Shanghai', lang: 'zh' as const, name: id });

describe('CalDAV 日历', () => {
  it('从服务器地址找到日历（只列能放日程的），选一个保存；日程直接写进日历，撤销时删除', async () => {
    const { op, srv } = await setup();
    await expect(op.connections.caldavCalendars({ url: 'https://cal.test/', username: 'u1', pass: 'wrong' })).rejects.toThrow('用户名或应用密码不对');
    const cals = await op.connections.caldavCalendars({ url: 'https://cal.test/', username: 'u1', pass: 'pw' });
    expect(cals).toEqual([
      { url: 'https://cal.test/cal/u1/work/', name: '工作' },
      { url: 'https://cal.test/cal/u1/home/', name: 'Study' },
    ]);
    // iCloud：国际服务器登录失败时自动改用中国区服务器；密码前后的空格去掉
    expect(await op.connections.caldavCalendars({ url: 'https://caldav.icloud.com/', username: 'u1', pass: ' pw ' })).toEqual([
      { url: 'https://caldav.icloud.com.cn/cal/u1/work/', name: '工作' },
      { url: 'https://caldav.icloud.com.cn/cal/u1/home/', name: 'Study' },
    ]);
    const c = await op.connections.addCaldav('me', { url: 'https://cal.test/', username: 'u1', pass: 'pw', calendar_url: cals[0]!.url, calendar_name: '工作' });
    expect(c).toMatchObject({ provider: 'caldav', label: '工作 · u1', kinds: ['calendar.create_event'] });
    expect(JSON.stringify(c)).not.toContain('pw');

    const req: ActionRequest = { kind: 'calendar.create_event', actor: actor('me'), source: { app: 'meshchat' }, idempotency_key: 'e1', params: { title: '周会', start: Date.UTC(2026, 11, 16, 6), end: 0, tz: 'Asia/Shanghai', attendees: [{ name: 'Bob', email: 'bob@x.com' }] } };
    const d = await op.plan(req);
    expect(d.targets.map((t) => t.provider)).toEqual(['caldav', 'ics']);
    expect(d.warnings.some((w) => w.code === 'invite_manually')).toBe(true);
    const r = await op.execute(d.id, 'me');
    expect(r.status).toBe('done');
    const path = `/cal/u1/work/${d.id}.ics`;
    expect(srv.files.get(path)).toContain('SUMMARY:周会');
    expect(srv.files.get(path)).not.toContain('METHOD:');
    expect(r.undoable).toBe(true);
    await op.undo(d.id, 'me');
    expect(srv.files.has(path)).toBe(false);
  });
});

describe('WebDAV 网盘与 Webhook', () => {
  const notes = (key: string, src: ActionRequest['source'] = { app: 'meshchat', group_id: 'g1' }, who = 'me'): ActionRequest => ({ kind: 'notes.write', actor: actor(who), source: src, idempotency_key: key, params: { ref: 'chat-notes:n1', title: '周会纪要', markdown: '# 周会纪要\n- 上线' } });

  it('纪要存成 .md（文件夹 / 年份 / 标题.md），撤销删除；Webhook 带签名推送，撤销推 notes.delete', async () => {
    const { op, srv } = await setup();
    const w = await op.connections.addWebdav('me', { url: 'https://dav.test/dav/', username: 'u1', pass: 'pw', folder: 'Notes/../MeshChat' });
    expect(w.config.folder).toBe('Notes/MeshChat');
    const d = await op.plan(notes('n1'));
    expect(d.targets.map((t) => t.provider)).toEqual(['meshwiki', 'webdav', 'markdown']);
    const r = await op.execute(d.id, 'me', { target: w.target });
    expect(r.status).toBe('done');
    const year = new Date().getFullYear();
    expect(srv.files.get(`/dav/Notes/MeshChat/${year}/${encodeURIComponent('周会纪要.md')}`)).toContain('上线');
    await op.undo(d.id, 'me');
    expect(srv.files.has(`/dav/Notes/MeshChat/${year}/${encodeURIComponent('周会纪要.md')}`)).toBe(false);

    const { connection, secret } = await op.connections.addWebhook('me', { url: 'https://hook.test/in' });
    expect(srv.hooks[0]!.event).toBe('ping');
    const d2 = await op.plan(notes('n2'));
    await op.execute(d2.id, 'me', { target: connection.target });
    const sent = srv.hooks.at(-1)!;
    expect(JSON.parse(sent.body)).toMatchObject({ event: 'notes.write', ref: 'chat-notes:n1', title: '周会纪要' });
    expect(sent.sig).toBe(`sha256=${createHmac('sha256', secret).update(sent.body).digest('hex')}`);
    await op.undo(d2.id, 'me');
    expect(JSON.parse(srv.hooks.at(-1)!.body).event).toBe('notes.delete');
  });

  it('Git 仓库（GitHub）：检查令牌后保存；纪要写成 文件夹/年份/标题.md，再存覆盖，撤销删除', async () => {
    const { op, srv } = await setup();
    await expect(op.connections.addGit('me', { host_kind: 'github', repo: 'me/notes', token: 'bad' })).rejects.toThrow('令牌无效');
    const c = await op.connections.addGit('me', { host_kind: 'github', repo: 'https://github.com/me/notes.git', token: 'tok', folder: '会议' });
    expect(c.config).toMatchObject({ host_kind: 'github', repo: 'me/notes', branch: 'main', folder: '会议' });
    expect(JSON.stringify(c)).not.toContain('tok');
    const year = new Date().getFullYear();
    const key = `git:会议/${year}/周会纪要.md`;
    const d = await op.plan(notes('g1'));
    await op.execute(d.id, 'me', { target: c.target });
    expect(srv.files.get(key)).toContain('上线');
    const d2 = await op.plan(notes('g2'));
    expect((await op.execute(d2.id, 'me', { target: c.target })).status).toBe('done');
    await op.undo(d2.id, 'me');
    expect(srv.files.has(key)).toBe(false);
  });

  it('本群的纪要位置：群主选自己的工作区 / 网盘；成员保存时缺省用它，用群主的身份写入，不能撤销', async () => {
    const { op, srv, saved } = await setup();
    const w = await op.connections.addWebdav('owner', { url: 'https://dav.test/dav/', username: 'u1', pass: 'pw' });
    expect((await op.groupNotes.options('owner')).map((o) => o.id)).toEqual([w.target, 'meshwiki_ws:ws1']);
    await expect(op.groupNotes.set('g1', 'owner', 'markdown')).rejects.toThrow('这个位置不可用');
    expect(await op.groupNotes.set('g1', 'owner', 'meshwiki_ws:ws1')).toEqual({ target: 'meshwiki_ws:ws1', provider: 'meshwiki_ws', label: '研发' });

    const d = await op.plan(notes('m1', { app: 'meshchat', group_id: 'g1' }, 'amy'));
    expect(d.targets[0]).toMatchObject({ id: 'group:g1', provider: 'group', label: '研发' });
    expect(d.target).toBe('group:g1');
    // 别的群没有这个选项，也不能硬选
    const other = await op.plan(notes('m2', { app: 'meshchat', group_id: 'g2' }, 'amy'));
    expect(other.targets.some((t) => t.provider === 'group')).toBe(false);
    await expect(op.execute(other.id, 'amy', { target: 'group:g1' })).rejects.toThrow('这个执行方式不可用');

    const r = await op.execute(d.id, 'amy');
    expect(r.status).toBe('done');
    expect(saved).toEqual([{ actor: 'owner', scope: 'ws1' }]);
    expect(r.result!.label).toBe('研发');
    expect(r.undoable).toBe(false);

    // 换成群主的网盘
    await op.groupNotes.set('g1', 'owner', w.target);
    const d3 = await op.plan(notes('m3', { app: 'meshchat', group_id: 'g1' }, 'amy'));
    await op.execute(d3.id, 'amy');
    expect([...srv.files.keys()].some((k) => k.endsWith('.md'))).toBe(true);
    await op.groupNotes.set('g1', 'owner', null);
    expect(await op.groupNotes.get('g1')).toBeNull();
  });
});

describe('外部地址的安全检查', () => {
  it('只允许 https，拒绝内网 / 本机地址', async () => {
    const lookup = async (h: string) => (h === 'evil.test' ? ['10.0.0.5'] : ['93.184.216.34']);
    await expect(checkUrl('http://dav.test/', { lookup })).rejects.toThrow('https://');
    await expect(checkUrl('https://localhost/x', { lookup })).rejects.toThrow('内网');
    await expect(checkUrl('https://127.0.0.1/x', { lookup })).rejects.toThrow('内网');
    await expect(checkUrl('https://evil.test/x', { lookup })).rejects.toThrow('内网');
    await expect(checkUrl('https://u:p@dav.test/', { lookup })).rejects.toThrow('用户名');
    expect((await checkUrl('https://dav.test/a', { lookup })).host).toBe('dav.test');
    expect([isPrivateIp('192.168.1.2'), isPrivateIp('::1'), isPrivateIp('fd00::1'), isPrivateIp('8.8.8.8'), isPrivateIp('100.100.1.1')]).toEqual([true, true, true, false, true]);
    const { op } = await setup();
    await expect(op.connections.addWebhook('me', { url: 'https://evil.test/hook' })).rejects.toThrow('内网');
  });
});
