import { PGlite } from '@electric-sql/pglite';
import { afterAll, describe, expect, it } from 'vitest';
import { OP_SEND_DELAY_MS, type ActionRequest } from '@meshwiki/schema';
import { createOperat, discoverMail, memoryMailer, parseIspdb, type OpDb, type SmtpConfig } from '../src';

const pgs: PGlite[] = [];
afterAll(async () => {
  for (const p of pgs) await p.close();
});

const actor = { account_id: 'me', tz: 'Asia/Shanghai', lang: 'zh' as const, name: '小明' };

async function setup() {
  const pg = new PGlite();
  pgs.push(pg);
  const db: OpDb = { query: async <T,>(sql: string, params?: unknown[]) => ({ rows: (await pg.query<T>(sql, params)).rows }) };
  let t = Date.UTC(2026, 11, 9, 2, 0);
  const platform = memoryMailer();
  const own = memoryMailer();
  const configs: SmtpConfig[] = [];
  const op = createOperat({
    db,
    now: () => t,
    mailer: platform,
    timers: false,
    seal: { seal: (s) => `sealed:${Buffer.from(s).toString('base64')}`, open: (s) => Buffer.from(s.slice(7), 'base64').toString() },
    // 授权码为 bad 时登录失败
    makeMailer: (cfg) => {
      configs.push(cfg);
      return {
        send: own.send,
        verify: async () => {
          if (cfg.pass === 'bad') throw Object.assign(new Error('535 auth failed'), { code: 'EAUTH' });
        },
      };
    },
    directory: { emails: async (_a, _s, ids) => Object.fromEntries(ids.map((id) => [id, `${id}@member.test`])), self: async (id) => `${id}@self.test` },
  });
  return { op, platform, own, configs, tick: (ms: number) => (t += ms) };
}

describe('用户自己的邮箱（SMTP 连接）', () => {
  it('添加前实际登录测试，授权码加密保存；之后可选“用我的邮箱发”，发件地址是本人邮箱、不带 via；删除后不可选', async () => {
    const { op, platform, own, configs, tick } = await setup();
    await expect(op.connections.addSmtp('me', { email: 'me@qq.com', host: 'smtp.qq.com', port: 465, secure: true, pass: 'bad' })).rejects.toThrow('授权码不对');
    const c = await op.connections.addSmtp('me', { email: 'Me@QQ.com', host: 'smtp.qq.com', port: 465, secure: true, pass: 'code123' });
    expect(c).toMatchObject({ provider: 'smtp', label: 'me@qq.com', target: `conn:${c.id}`, kinds: ['mail.send', 'calendar.create_event'], config: { host: 'smtp.qq.com', port: 465, email: 'me@qq.com' } });
    expect(JSON.stringify(await op.connections.list('me'))).not.toContain('code123');
    // 同一个邮箱再添加是更新
    await op.connections.addSmtp('me', { email: 'me@qq.com', host: 'smtp.qq.com', port: 465, secure: true, pass: 'code456' });
    expect(await op.connections.list('me')).toHaveLength(1);
    expect(await op.connections.list('other')).toEqual([]);

    const req: ActionRequest = { kind: 'mail.send', actor, source: { app: 'meshchat', group_id: 'g' }, idempotency_key: 'm1', params: { to: [{ name: '甲', account_id: 'a' }], subject: '周报', body: '内容' } };
    const d = await op.plan(req);
    // 自己的邮箱排在平台发信前面，缺省就用它
    expect(d.targets.map((x) => x.id)).toEqual([c.target, 'platform_mail', 'mailto']);
    expect(d.target).toBe(c.target);
    await op.execute(d.id, 'me');
    tick(OP_SEND_DELAY_MS);
    await op.tick();
    const done = await op.get(d.id, 'me');
    expect(done.status).toBe('done');
    expect(done.result).toMatchObject({ provider: 'smtp', level: 'L2', sent: 1, label: 'me@qq.com' });
    expect(own.sent.map((m) => m.to.email)).toEqual(['a@member.test']);
    expect(own.sent[0]!.replyTo).toBeUndefined();
    expect(own.sent[0]!.text).toBe('内容');
    expect(platform.sent).toHaveLength(0);
    const used = configs.at(-1)!;
    expect(used).toMatchObject({ host: 'smtp.qq.com', from: 'me@qq.com', user: 'me@qq.com', pass: 'code456', via: '' });

    await op.connections.remove('me', c.id);
    const d2 = await op.plan({ ...req, idempotency_key: 'm2' });
    expect(d2.targets.map((x) => x.id)).toEqual(['platform_mail', 'mailto']);
    expect(d2.target).toBe('platform_mail');
  });
});

describe('按邮箱自动检测发信设置', () => {
  const noNet = { fetch: async () => ({ ok: false, text: async () => '' }), resolveMx: async () => [], resolveSrv: async () => [] };

  it('常见邮箱：内置表；企业邮箱：按 MX 认出', async () => {
    expect(await discoverMail('Someone@QQ.com', noNet)).toMatchObject({ email: 'someone@qq.com', host: 'smtp.qq.com', port: 465, secure: true, user: 'someone@qq.com', source: 'builtin', name: 'QQ 邮箱' });
    expect((await discoverMail('a@gmail.com', noNet))!.oauth).toBe('google');
    expect(await discoverMail('a@icloud.com', noNet)).toMatchObject({ host: 'smtp.mail.me.com', port: 587, secure: false });
    expect(await discoverMail('wang@acme.cn', { ...noNet, resolveMx: async () => [{ exchange: 'mxbiz2.qq.com', priority: 10 }, { exchange: 'mxbiz1.qq.com.', priority: 5 }] })).toMatchObject({ host: 'smtp.exmail.qq.com', source: 'mx', name: '腾讯企业邮箱' });
    expect(await discoverMail('li@corp.com', { ...noNet, resolveMx: async () => [{ exchange: 'corp-com.mail.protection.outlook.com', priority: 0 }] })).toMatchObject({ host: 'smtp.office365.com', port: 587, oauth: 'microsoft' });
    expect(await discoverMail('not-an-email', noNet)).toBeNull();
  });

  it('Thunderbird 配置库、SRV 记录、最后猜测', async () => {
    const xml = `<clientConfig><emailProvider id="ex.org"><displayShortName>Example</displayShortName>
      <outgoingServer type="smtp"><hostname>mail.ex.org</hostname><port>587</port><socketType>STARTTLS</socketType><username>%EMAILLOCALPART%</username></outgoingServer></emailProvider></clientConfig>`;
    const urls: string[] = [];
    const r = await discoverMail('bob@ex.org', { ...noNet, fetch: async (u) => (urls.push(u), { ok: true, text: async () => xml }) });
    expect(r).toMatchObject({ host: 'mail.ex.org', port: 587, secure: false, user: 'bob', source: 'ispdb', name: 'Example' });
    // 只发域名，不发邮箱地址
    expect(urls).toEqual(['https://autoconfig.thunderbird.net/v1.1/ex.org']);
    expect(parseIspdb('<x/>', 'a@b.c')).toBeNull();

    expect(await discoverMail('c@srv.org', { ...noNet, resolveSrv: async (n) => (n.startsWith('_submissions') ? [{ name: 'out.srv.org.', port: 465, priority: 1 }] : []) })).toMatchObject({ host: 'out.srv.org', port: 465, secure: true, source: 'srv' });
    expect(await discoverMail('d@unknown.io', noNet)).toMatchObject({ host: 'smtp.unknown.io', port: 465, source: 'guess' });
  });
});
