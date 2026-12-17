import { isEmail, type MailDiscovery } from '@meshwiki/schema';

/**
 * 按邮箱地址自动找发信（SMTP）设置，用户只需填授权码：
 * 1. 内置的常见邮箱（QQ、网易、阿里、Gmail、Outlook、iCloud…）；
 * 2. 查域名的 MX（收信服务器）认出托管的企业邮箱（腾讯企业邮、阿里企业邮、网易企业邮、飞书、Google Workspace、Microsoft 365…）；
 * 3. Thunderbird 的公开配置库（只发域名，不发邮箱地址）；
 * 4. DNS 的 SRV 记录（_submissions / _submission）；
 * 5. 都没有时猜 smtp.<域名>:465（保存前会实际登录测试）。
 * 密码 / 授权码拿不到：邮箱服务商不允许第三方自动获取，只能由用户生成后填写（一键授权要 OAuth，以后提供）。
 */

type Hint = Pick<MailDiscovery, 'name' | 'password_hint' | 'help_url' | 'oauth'> & { host: string; port: number; secure: boolean; user?: 'local' };

const QQ_HINT = {
  zh: '需要授权码，不能用 QQ 密码：网页版 QQ 邮箱 → 设置 → 账号与安全 → 安全设置 → 开启“POP3/IMAP/SMTP 服务” → 生成授权码',
  en: 'Needs an authorization code, not your QQ password: QQ Mail on the web → Settings → Account & security → enable “POP3/IMAP/SMTP” → generate a code',
};
const NETEASE_HINT = {
  zh: '需要授权码，不能用登录密码：网页版邮箱 → 设置 → POP3/SMTP/IMAP → 开启 SMTP 服务 → 新增授权密码',
  en: 'Needs an authorization code, not your password: web mail → Settings → POP3/SMTP/IMAP → enable SMTP → add an authorization password',
};
const GENERIC_CODE_HINT = {
  zh: '多数邮箱要先在网页版设置里开启 SMTP 服务，并使用生成的授权码（不是登录密码）',
  en: 'Most providers require turning on SMTP in web mail settings and using a generated authorization code (not your sign-in password)',
};

const BUILTIN: [string[], Hint][] = [
  [['qq.com', 'foxmail.com', 'vip.qq.com'], { name: 'QQ 邮箱', host: 'smtp.qq.com', port: 465, secure: true, password_hint: QQ_HINT, help_url: 'https://wx.mail.qq.com/' }],
  [['163.com'], { name: '网易 163 邮箱', host: 'smtp.163.com', port: 465, secure: true, password_hint: NETEASE_HINT, help_url: 'https://mail.163.com/' }],
  [['126.com'], { name: '网易 126 邮箱', host: 'smtp.126.com', port: 465, secure: true, password_hint: NETEASE_HINT, help_url: 'https://mail.126.com/' }],
  [['yeah.net'], { name: '网易 yeah.net 邮箱', host: 'smtp.yeah.net', port: 465, secure: true, password_hint: NETEASE_HINT, help_url: 'https://mail.yeah.net/' }],
  [['aliyun.com'], { name: '阿里邮箱', host: 'smtp.aliyun.com', port: 465, secure: true, password_hint: GENERIC_CODE_HINT, help_url: 'https://mail.aliyun.com/' }],
  [['sina.com', 'sina.cn'], { name: '新浪邮箱', host: 'smtp.sina.com', port: 465, secure: true, password_hint: GENERIC_CODE_HINT, help_url: 'https://mail.sina.com.cn/' }],
  [['sohu.com'], { name: '搜狐邮箱', host: 'smtp.sohu.com', port: 465, secure: true, password_hint: GENERIC_CODE_HINT, help_url: 'https://mail.sohu.com/' }],
  [['139.com'], { name: '139 邮箱', host: 'smtp.139.com', port: 465, secure: true, password_hint: GENERIC_CODE_HINT, help_url: 'https://mail.10086.cn/' }],
  [['189.cn'], { name: '189 邮箱', host: 'smtp.189.cn', port: 465, secure: true, password_hint: GENERIC_CODE_HINT, help_url: 'https://webmail30.189.cn/' }],
  [
    ['gmail.com', 'googlemail.com'],
    {
      name: 'Gmail',
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      oauth: 'google',
      password_hint: { zh: '需要“应用专用密码”：Google 账号先开启两步验证，再到“应用专用密码”页面生成一个 16 位密码', en: 'Needs an app password: turn on 2-Step Verification for your Google account, then create a 16-character app password' },
      help_url: 'https://myaccount.google.com/apppasswords',
    },
  ],
  [
    ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'],
    {
      name: 'Outlook.com',
      host: 'smtp-mail.outlook.com',
      port: 587,
      secure: false,
      oauth: 'microsoft',
      password_hint: { zh: '微软正在逐步停用密码方式登录 SMTP，可能无法连接；以后会提供“用微软账号授权”', en: 'Microsoft is phasing out password sign-in for SMTP, so this may not work; “Sign in with Microsoft” will be offered later' },
      help_url: 'https://account.microsoft.com/security',
    },
  ],
  [
    ['icloud.com', 'me.com', 'mac.com'],
    {
      name: 'iCloud 邮件',
      host: 'smtp.mail.me.com',
      port: 587,
      secure: false,
      password_hint: { zh: '需要“App 专用密码”：Apple 账户 → 登录与安全 → App 专用密码 → 生成', en: 'Needs an app-specific password: Apple Account → Sign-In and Security → App-Specific Passwords' },
      help_url: 'https://account.apple.com/',
    },
  ],
  [['yahoo.com', 'ymail.com'], { name: 'Yahoo Mail', host: 'smtp.mail.yahoo.com', port: 465, secure: true, password_hint: { zh: '需要应用密码：账号安全 → 生成应用密码', en: 'Needs an app password: Account security → Generate app password' }, help_url: 'https://login.yahoo.com/account/security' }],
  [['zoho.com', 'zohomail.com'], { name: 'Zoho Mail', host: 'smtp.zoho.com', port: 465, secure: true, password_hint: GENERIC_CODE_HINT }],
  [['yandex.com', 'yandex.ru'], { name: 'Yandex Mail', host: 'smtp.yandex.com', port: 465, secure: true, password_hint: GENERIC_CODE_HINT }],
];

/** 按 MX（收信服务器）认出托管的企业邮箱 */
const BY_MX: [RegExp, Hint][] = [
  [/(^|\.)(mxbiz\d*|exmail)\.qq\.com$/, { name: '腾讯企业邮箱', host: 'smtp.exmail.qq.com', port: 465, secure: true, password_hint: { zh: '如果开启了“安全登录”，需要用“客户端专用密码”：企业邮箱网页版 → 设置 → 账户与安全 → 客户端专用密码', en: 'If secure login is on, use a client-specific password: Tencent Exmail web → Settings → Account & security' }, help_url: 'https://exmail.qq.com/' }],
  [/(^|\.)(qiye\.aliyun\.com|mxhichina\.com)$/, { name: '阿里企业邮箱', host: 'smtp.qiye.aliyun.com', port: 465, secure: true, password_hint: { zh: '通常用邮箱登录密码；管理员开启了三方客户端安全密码时，需在网页版 → 设置 → 账户与安全里生成', en: 'Usually your mailbox password; if your admin requires client passwords, create one in web mail → Settings → Account & security' }, help_url: 'https://qiye.aliyun.com/' }],
  [/(^|\.)(qiye163mx\d*\.netease\.com|qiye\.163\.com)$/, { name: '网易企业邮箱', host: 'smtp.qiye.163.com', port: 465, secure: true, password_hint: GENERIC_CODE_HINT, help_url: 'https://qiye.163.com/' }],
  [/(^|\.)feishu\.cn$/, { name: '飞书邮箱', host: 'smtp.feishu.cn', port: 465, secure: true, password_hint: { zh: '需要专用密码：飞书邮箱 → 设置 → 第三方客户端 → 生成专用密码', en: 'Needs an app password: Feishu Mail → Settings → Third-party clients → generate a password' } }],
  [/(^|\.)larksuite\.com$/, { name: 'Lark Mail', host: 'smtp.larksuite.com', port: 465, secure: true, password_hint: { zh: '需要专用密码：Lark 邮箱 → 设置 → 第三方客户端', en: 'Needs an app password: Lark Mail → Settings → Third-party clients' } }],
  [/(^|\.)(google\.com|googlemail\.com)$/, { name: 'Google Workspace', host: 'smtp.gmail.com', port: 465, secure: true, oauth: 'google', password_hint: { zh: '需要“应用专用密码”（账号需开启两步验证；管理员可能禁用）', en: 'Needs an app password (2-Step Verification required; your admin may block it)' }, help_url: 'https://myaccount.google.com/apppasswords' }],
  [/(^|\.)(outlook\.com|protection\.outlook\.com)$/, { name: 'Microsoft 365', host: 'smtp.office365.com', port: 587, secure: false, oauth: 'microsoft', password_hint: { zh: '需要管理员为你开启“SMTP 身份验证”；很多组织已关闭，以后会提供“用微软账号授权”', en: 'Your admin must allow SMTP AUTH; many organizations turn it off. “Sign in with Microsoft” will be offered later' } }],
  [/(^|\.)zoho\.(com|eu|in)$/, { name: 'Zoho Mail', host: 'smtp.zoho.com', port: 465, secure: true, password_hint: GENERIC_CODE_HINT }],
];

export interface DiscoverDeps {
  fetch?: (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; text(): Promise<string> }>;
  resolveMx?: (domain: string) => Promise<{ exchange: string; priority: number }[]>;
  resolveSrv?: (name: string) => Promise<{ name: string; port: number; priority: number }[]>;
  timeoutMs?: number;
}

const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T | null> =>
  Promise.race([
    p.catch(() => null),
    new Promise<null>((r) => {
      const t = setTimeout(() => r(null), ms) as unknown as { unref?: () => void };
      t.unref?.();
    }),
  ]);

const build = (email: string, h: Hint, source: MailDiscovery['source']): MailDiscovery => ({
  email,
  host: h.host,
  port: h.port,
  secure: h.secure,
  user: h.user === 'local' ? email.split('@')[0]! : email,
  source,
  ...(h.name ? { name: h.name } : {}),
  password_hint: h.password_hint ?? GENERIC_CODE_HINT,
  ...(h.help_url ? { help_url: h.help_url } : {}),
  ...(h.oauth ? { oauth: h.oauth } : {}),
});

/** Thunderbird 配置库的 XML：取第一个 SMTP 发信服务器 */
export function parseIspdb(xml: string, email: string): MailDiscovery | null {
  const block = /<outgoingServer\s+type="smtp"\s*>([\s\S]*?)<\/outgoingServer>/i.exec(xml)?.[1];
  if (!block) return null;
  const tag = (n: string) => new RegExp(`<${n}>\\s*([^<]+?)\\s*</${n}>`, 'i').exec(block)?.[1];
  const host = tag('hostname');
  const port = Number(tag('port'));
  if (!host || !port || !/^[a-z0-9.-]+$/i.test(host)) return null;
  const socket = (tag('socketType') ?? '').toUpperCase();
  const user = (tag('username') ?? '%EMAILADDRESS%').replace('%EMAILADDRESS%', email).replace('%EMAILLOCALPART%', email.split('@')[0]!).replace('%EMAILDOMAIN%', email.split('@')[1]!);
  const name = /<displayShortName>\s*([^<]+?)\s*<\/displayShortName>/i.exec(xml)?.[1];
  return { email, host, port, secure: socket === 'SSL' || port === 465, user, source: 'ispdb', ...(name ? { name } : {}), password_hint: GENERIC_CODE_HINT };
}

export async function discoverMail(rawEmail: string, deps: DiscoverDeps = {}): Promise<MailDiscovery | null> {
  const email = rawEmail.trim().toLowerCase();
  if (!isEmail(email)) return null;
  const domain = email.split('@')[1]!;
  const ms = deps.timeoutMs ?? 4000;

  const builtin = BUILTIN.find(([ds]) => ds.includes(domain));
  if (builtin) return build(email, builtin[1], 'builtin');

  const dns = deps.resolveMx && deps.resolveSrv ? null : await import('node:dns/promises');
  const resolveMx = deps.resolveMx ?? ((d: string) => dns!.resolveMx(d));
  const resolveSrv = deps.resolveSrv ?? ((n: string) => dns!.resolveSrv(n));
  const fetcher = deps.fetch ?? ((u: string, i?: { signal?: AbortSignal }) => fetch(u, i));

  const mx = ((await withTimeout(resolveMx(domain), ms)) ?? []).sort((a, b) => a.priority - b.priority).map((m) => m.exchange.toLowerCase().replace(/\.$/, ''));
  for (const host of mx) {
    const hit = BY_MX.find(([re]) => re.test(host));
    if (hit) return build(email, hit[1], 'mx');
  }

  const ctrl = new AbortController();
  const xml = await withTimeout(
    fetcher(`https://autoconfig.thunderbird.net/v1.1/${encodeURIComponent(domain)}`, { signal: ctrl.signal }).then((r) => (r.ok ? r.text() : null)),
    ms,
  );
  ctrl.abort();
  const fromDb = xml ? parseIspdb(xml, email) : null;
  if (fromDb) return fromDb;

  for (const [name, secure] of [[`_submissions._tcp.${domain}`, true], [`_submission._tcp.${domain}`, false]] as const) {
    const srv = ((await withTimeout(resolveSrv(name), ms)) ?? []).filter((r) => r.name && r.name !== '.').sort((a, b) => a.priority - b.priority)[0];
    if (srv) return { email, host: srv.name.replace(/\.$/, ''), port: srv.port, secure: secure || srv.port === 465, user: email, source: 'srv', password_hint: GENERIC_CODE_HINT };
  }

  return { email, host: `smtp.${domain}`, port: 465, secure: true, user: email, source: 'guess', password_hint: GENERIC_CODE_HINT };
}
