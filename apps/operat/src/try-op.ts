import { buildIcs, smtpMailer, zonedToEpoch, type SmtpConfig } from '@meshwiki/operat';
import { loadConfig } from '../../../scripts/config.mjs';

/**
 * 命令行直接试外部平台（目前是平台发信 SMTP）：
 *   pnpm --filter @meshwiki/operat-console try-op mail --to 你@example.com [--subject 主题] [--body 正文]
 *   pnpm --filter @meshwiki/operat-console try-op invite --to 你@example.com --start 2026-12-16T14:00 [--title 周会] [--tz Asia/Shanghai]
 *   pnpm --filter @meshwiki/operat-console try-op ics --start 2026-12-16T14:00 [--title 周会]   （只打印 .ics，不发信）
 * 发信用 meshwiki.config.json 的 operat.mail.smtp（密码也可用环境变量 OPERAT_SMTP_PASS）。
 */
const [cmd, ...rest] = process.argv.slice(2);
const arg = (k: string, d = '') => {
  const i = rest.indexOf(`--${k}`);
  return i >= 0 ? (rest[i + 1] ?? d) : d;
};
const tz = arg('tz', 'Asia/Shanghai');
const start = zonedToEpoch(arg('start', ''), tz);
const ev = () => {
  if (start === null) throw new Error('请用 --start 2026-12-16T14:00 指定开始时间');
  return { title: arg('title', 'MeshOperat 测试日程'), start, end: start + 3_600_000, tz, attendees: [] };
};

const smtp = loadConfig().operat?.mail?.smtp as SmtpConfig | undefined;
const mailer = () => {
  if (!smtp?.host || !smtp.from) throw new Error('meshwiki.config.json 里没有配置 operat.mail.smtp');
  return smtpMailer({ ...smtp, pass: process.env.OPERAT_SMTP_PASS ?? smtp.pass });
};

if (cmd === 'ics') {
  process.stdout.write(buildIcs(ev(), { uid: `try-${Date.now()}@meshoperat`, method: 'PUBLISH', stamp: Date.now() }));
} else if (cmd === 'mail' || cmd === 'invite') {
  const to = arg('to');
  if (!to) throw new Error('请用 --to 指定收件地址');
  const t0 = Date.now();
  const e = cmd === 'invite' ? ev() : null;
  const r = await mailer().send({
    fromName: 'MeshOperat 测试',
    to: { name: to.split('@')[0]!, email: to },
    subject: e ? `邀请：${e.title}` : arg('subject', 'MeshOperat 测试邮件'),
    text: e ? `${e.title}\n这是一封测试邀请。` : arg('body', '这是一封测试邮件。'),
    ...(e ? { ics: { method: 'REQUEST' as const, content: buildIcs(e, { uid: `try-${t0}@meshoperat`, method: 'REQUEST', stamp: t0, organizer: { name: 'MeshOperat 测试', email: smtp!.from }, attendees: [{ name: to, email: to }] }) } } : {}),
  });
  console.log(`已发出（${Date.now() - t0} ms）`, r.id ?? '');
} else {
  console.log('用法：try-op mail|invite|ics --to … --start 2026-12-16T14:00 --title …');
}
