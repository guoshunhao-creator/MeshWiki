/**
 * 平台发信（L1）：用平台自己的发信地址代发，发件人显示“某某 via MeshChat”，回复到发起人本人的邮箱。
 * 服务器配置 meshwiki.config.json 的 operat.mail.smtp（如阿里云邮件推送的 SMTP），没配置时这一级不可用。
 */
export interface OutgoingMail {
  /** 显示名（会加上 “via MeshChat”） */
  fromName: string;
  replyTo?: string;
  to: { name: string; email: string };
  subject: string;
  text: string;
  /** 日程邀请 / 取消（text/calendar 附件，日历客户端会直接识别） */
  ics?: { method: 'REQUEST' | 'CANCEL'; content: string };
}

export interface Mailer {
  send(m: OutgoingMail): Promise<{ id?: string }>;
  /** 测试能否登录（添加连接时用）；失败抛出错误 */
  verify?(): Promise<void>;
}

export interface SmtpConfig {
  host: string;
  port?: number;
  /** 465 用 true（SSL）；587 / 25 用 false（STARTTLS） */
  secure?: boolean;
  user?: string;
  pass?: string;
  /** 发信地址，如 noreply@mail.example.com（需在发信服务里验证域名、设置 SPF / DKIM） */
  from: string;
  /** 发件人显示名的后缀，缺省 “via MeshChat”；用户自己的邮箱为空字符串 */
  via?: string;
  /** 连接超时（毫秒，缺省 15 秒） */
  timeoutMs?: number;
}

/** SMTP 发信（nodemailer，按需加载） */
export function smtpMailer(cfg: SmtpConfig): Mailer {
  let transport: Promise<{ sendMail(o: Record<string, unknown>): Promise<{ messageId?: string }>; verify(): Promise<unknown> }> | null = null;
  const t = cfg.timeoutMs ?? 15_000;
  const get = () =>
    (transport ??= import('nodemailer').then((m) =>
      m.default.createTransport({
        host: cfg.host,
        port: cfg.port ?? (cfg.secure === false ? 587 : 465),
        secure: cfg.secure ?? (cfg.port ?? 465) === 465,
        auth: cfg.user ? { user: cfg.user, pass: cfg.pass ?? '' } : undefined,
        connectionTimeout: t,
        greetingTimeout: t,
        socketTimeout: t * 2,
      }),
    ));
  return {
    async verify() {
      await (await get()).verify();
    },
    async send(m) {
      const tr = await get();
      const via = cfg.via ?? 'via MeshChat';
      const r = await tr.sendMail({
        from: { name: `${m.fromName.replace(/["<>\r\n]/g, ' ').slice(0, 60)}${via ? ` ${via}` : ''}`, address: cfg.from },
        to: { name: m.to.name.replace(/["<>\r\n]/g, ' '), address: m.to.email },
        replyTo: m.replyTo,
        subject: m.subject,
        text: m.text,
        ...(m.ics ? { icalEvent: { method: m.ics.method, filename: m.ics.method === 'CANCEL' ? 'cancel.ics' : 'invite.ics', content: m.ics.content } } : {}),
      });
      return { id: r.messageId };
    },
  };
}

/** 测试与调试台用：只记录不发出 */
export function memoryMailer(): Mailer & { sent: OutgoingMail[] } {
  const sent: OutgoingMail[] = [];
  return {
    sent,
    async send(m) {
      sent.push(m);
      return { id: `mem-${sent.length}` };
    },
  };
}
