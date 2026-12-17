/**
 * MeshOperat（从说到做）：MeshChat ↔ MeshOperat 的接口与类型（单一事实来源，设计见 docs/MeshOperat-架构设计.md）。
 * - MeshChat 负责理解意图、把聊天换算成结构化参数（ActionRequest），生成动作卡片；
 * - MeshOperat 只接收结构化指令：规范化、选落点、确认后执行、审计、撤销；不认识群聊、不调用大模型。
 * 第一批动作：写日程、发邮件、写纪要。每类动作都有零授权的一级（.ics / mailto / .md），连上什么用更好的一级。
 */

export type ActionKind = 'calendar.create_event' | 'mail.send' | 'notes.write';
export const ACTION_KINDS: ActionKind[] = ['calendar.create_event', 'mail.send', 'notes.write'];

/**
 * 动作状态：draft 待确认 → queued（已确认，邮件类有“撤回发送”的等待窗口）→ running → done / failed；
 * 确认前或等待窗口内可取消（cancelled）；支持撤销的完成后可撤销（undone）
 */
export type ActionStatus = 'draft' | 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'undone';

/** 落点级别：L0 零授权、L1 平台内置、L2 标准协议（用户填应用密码）、L3 原生接口（OAuth） */
export type ActionLevel = 'L0' | 'L1' | 'L2' | 'L3';

/**
 * 落点（连接器）：
 * - ics：生成 .ics 文件与“添加到 Google / Outlook 日历”链接（L0）；
 * - mailto：打开写信或复制（L0）；markdown：下载 / 复制 Markdown（L0）；
 * - platform_mail：平台发信（“某某 via MeshChat”，回复到本人；日程邀请以 .ics 附件发出，任何日历都能接受）（L1）；
 * - meshwiki：存入本人的 MeshWiki（服务器收件箱，扩展同步到本地，放在“MeshChat”标签下）（L1）；
 * - meshwiki_ws：存入 MeshWiki 团队工作区（L1）；
 * - smtp：用户自己的邮箱（L2，SMTP + 授权码）；caldav：用户的日历（L2，直接写入）；webdav：用户的网盘（L2，纪要存 .md）；
 *   webhook：用户自己的地址（L2，纪要以 JSON 推送，带签名）；git：用户的 GitHub / Gitee 仓库（L2，纪要存 .md 文件）——都在连接管理里添加，落点 ID 为 conn:<ID>；
 * - group：本群的纪要位置（群主在群设置里指定，用群主的连接写入；落点 ID 为 group:<群 ID>，只能写入不能撤销）。
 * 以后的 L2 / L3 连接（smtp、caldav、webdav、git、webhook、google、microsoft…）是 op_connections 里的记录，落点 ID 为 conn:<ID>。
 */
export type ActionProvider = 'ics' | 'mailto' | 'markdown' | 'platform_mail' | 'meshwiki' | 'meshwiki_ws' | 'smtp' | 'caldav' | 'webdav' | 'webhook' | 'git' | 'group';

/** 连接器声明的原子能力 */
export type OpCapability = 'calendar.event.create' | 'calendar.event.delete' | 'calendar.invite' | 'mail.send' | 'doc.create' | 'doc.replace_section' | 'doc.delete' | 'file.download';

/** 每类动作需要的能力（满足其一即可作为落点） */
export const ACTION_NEEDS: Record<ActionKind, OpCapability[]> = {
  'calendar.create_event': ['calendar.event.create', 'calendar.invite', 'file.download'],
  'mail.send': ['mail.send'],
  'notes.write': ['doc.create', 'file.download'],
};

/** 参会人 / 收件人：群成员给 account_id（邮箱由服务器按成员的设置查，不发给前端）；群外的人给 email */
export interface OpPerson {
  name: string;
  account_id?: string;
  email?: string;
  /** 群成员没有开放“允许把我加为收件人”（不会发给他） */
  closed?: boolean;
}

/** 写日程。时间为毫秒时间戳；tz 为 IANA 时区（显示与 .ics 用） */
export interface CalendarEventDraft {
  title: string;
  start: number;
  end: number;
  all_day?: boolean;
  tz: string;
  location?: string;
  description?: string;
  attendees: OpPerson[];
  /** 平台发信时同时发一份到发起人自己的邮箱（缺省是） */
  copy_me?: boolean;
}

/** 发邮件（正文为纯文本，可含 Markdown 记号） */
export interface MailDraft {
  to: OpPerson[];
  subject: string;
  body: string;
  copy_me?: boolean;
}

/** 写纪要：Markdown 正文由 MeshChat 生成；同一份纪要（ref）再次写入时替换，不重复 */
export interface NotesWriteDraft {
  /** 来源方的稳定标识，如 chat-notes:<纪要 ID> */
  ref: string;
  title: string;
  markdown: string;
  /** 标签（MeshWiki 里的主题），缺省为 MeshChat */
  tags?: string[];
  /** 来源说明（群名等），写入 MeshWiki 的出处 */
  origin?: string;
}

export type ActionParams = CalendarEventDraft | MailDraft | NotesWriteDraft;

export interface OpActor {
  account_id: string;
  /** IANA 时区，如 Asia/Shanghai */
  tz: string;
  lang: 'zh' | 'en';
  /** 显示名（平台发信“某某 via MeshChat”） */
  name?: string;
}

/** 来源（只用于审计与回链，Operat 不读群聊） */
export interface ActionSource {
  app: 'meshchat' | 'console';
  group_id?: string;
  message_ids?: string[];
  label?: string;
}

export interface ActionRequest {
  kind: ActionKind;
  actor: OpActor;
  source: ActionSource;
  params: ActionParams;
  /** 指定落点 ID；不填时按本人上次用的、再按缺省顺序 */
  target?: string;
  /** 同一个键重复 plan 返回同一个动作，重复确认只执行一次 */
  idempotency_key: string;
}

/** 可选落点（前端按 provider 显示名称与说明） */
export interface TargetOption {
  id: string;
  provider: ActionProvider;
  level: ActionLevel;
  /** 工作区名、连接的账号名等 */
  label?: string;
  /** 不可用的原因代码（如 no_mailer、no_recipients）；可用时没有 */
  unavailable?: string;
}

/** 提醒：外部收件人、时间已过、对方未开放、收件人过多等（前端按 code 显示） */
export interface ActionWarning {
  /**
   * external 群外地址；past 时间已过；closed 对方未开放；too_many 收件人超过上限（多出的已去掉）；
   * members_hidden 零授权方式不会带上群成员的邮箱（请改用平台发信）；invite_manually 下载的日程不含参会人，需自己邀请；long_event 日程超过 14 天
   */
  code: 'external' | 'past' | 'closed' | 'too_many' | 'members_hidden' | 'invite_manually' | 'long_event';
  names?: string[];
}

/** 执行结果（零授权一级给文件与链接，由前端下载 / 打开） */
export interface ActionResult {
  provider: ActionProvider;
  level: ActionLevel;
  files?: { name: string; mime: string; content: string }[];
  links?: { kind: 'google' | 'outlook' | 'mailto' | 'open'; url: string }[];
  /** 平台发信：发出的封数与失败的封数 */
  sent?: number;
  failed?: number;
  /** 外部系统里的编号（撤销用） */
  external_id?: string;
  /** 落点说明（工作区名等） */
  label?: string;
}

/** 动作的当前状态（只给发起人本人；群成员的邮箱已去掉） */
export interface ActionState {
  id: string;
  kind: ActionKind;
  status: ActionStatus;
  params: ActionParams;
  target: string;
  targets: TargetOption[];
  missing: string[];
  warnings: ActionWarning[];
  result: ActionResult | null;
  error: string | null;
  /** 邮件类确认后的执行时间（在此之前可撤回） */
  run_at: number | null;
  undoable: boolean;
  source: ActionSource;
  created_at: number;
  updated_at: number;
}

/** 状态变化回执（回调 MeshChat 更新卡片） */
export interface ActionUpdate {
  id: string;
  kind: ActionKind;
  status: ActionStatus;
  source: ActionSource;
  actor_id: string;
  state: ActionState;
}

/** 审计记录（不含正文和凭据） */
export interface ActionAuditEntry {
  action_id: string;
  kind: ActionKind;
  event: 'plan' | 'edit' | 'execute' | 'done' | 'fail' | 'cancel' | 'undo';
  target: string | null;
  summary: string;
  at: number;
}

/** 单次收件人上限、确认后的撤回发送窗口 */
export const OP_MAX_RECIPIENTS = 20;
export const OP_SEND_DELAY_MS = 10_000;
export const OP_NOTES_TAG = 'MeshChat';

/** 发起人在群聊里看到的卡片（全群可见的部分：谁要做什么；邮件正文、收件人邮箱不在里面） */
export interface ActionCard {
  id: string;
  kind: ActionKind;
  status: ActionStatus;
  /** 日程标题 / 邮件主题 / 纪要标题 */
  title: string;
  /** 日程时间 */
  start?: number;
  end?: number;
  all_day?: boolean;
  tz?: string;
  location?: string;
  /** 参会人 / 收件人的名字（外部地址只计数） */
  people?: string[];
  external?: number;
  provider?: ActionProvider;
  label?: string;
  error?: string | null;
  run_at?: number | null;
}

export function actionCardOf(s: ActionState): ActionCard {
  const base = { id: s.id, kind: s.kind, status: s.status, provider: s.targets.find((t) => t.id === s.target)?.provider, label: s.result?.label ?? s.targets.find((t) => t.id === s.target)?.label, error: s.error, run_at: s.run_at };
  const names = (ps: OpPerson[]) => ({ people: ps.filter((p) => p.account_id).map((p) => p.name), external: ps.filter((p) => !p.account_id).length });
  if (s.kind === 'calendar.create_event') {
    const p = s.params as CalendarEventDraft;
    return { ...base, title: p.title, start: p.start, end: p.end, all_day: p.all_day, tz: p.tz, location: p.location, ...names(p.attendees) };
  }
  if (s.kind === 'mail.send') {
    const p = s.params as MailDraft;
    return { ...base, title: p.subject, ...names(p.to) };
  }
  return { ...base, title: (s.params as NotesWriteDraft).title };
}

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]{2,}$/;
export const isEmail = (s: unknown): s is string => typeof s === 'string' && s.length <= 254 && EMAIL_RE.test(s);

// ---------------- 连接管理（用户自己的账号：L2 / L3） ----------------

/** 连接的服务商（以后还有 git、google、microsoft…） */
export type ConnectionProvider = 'smtp' | 'caldav' | 'webdav' | 'webhook' | 'git';
export const CONNECTION_KINDS: Record<ConnectionProvider, ActionKind[]> = {
  smtp: ['mail.send', 'calendar.create_event'],
  caldav: ['calendar.create_event'],
  webdav: ['notes.write'],
  webhook: ['notes.write'],
  git: ['notes.write'],
};

/** 连接（给本人看的视图，不含凭据） */
export interface OpConnection {
  id: string;
  provider: ConnectionProvider;
  /** 显示名：邮箱地址等 */
  label: string;
  /** 落点 ID（conn:<ID>） */
  target: string;
  /** 能做的动作 */
  kinds: ActionKind[];
  /** 公开的设置（服务器地址、端口、日历 / 文件夹地址等；不含密码） */
  config: { host?: string; port?: number; secure?: boolean; email?: string; url?: string; username?: string; calendar_url?: string; calendar_name?: string; folder?: string; host_kind?: 'github' | 'gitee'; repo?: string; branch?: string };
  status: 'ok' | 'error';
  created_at: number;
}

/**
 * 按邮箱地址自动找到的发信设置。source：builtin 内置的常见邮箱、mx 按域名的收信服务器认出的企业邮箱、
 * ispdb Thunderbird 公开配置库、srv DNS 的 SRV 记录、guess 猜测（smtp.<域名>）
 */
export interface MailDiscovery {
  email: string;
  host: string;
  port: number;
  secure: boolean;
  /** 登录用户名（缺省为邮箱地址） */
  user: string;
  source: 'builtin' | 'mx' | 'ispdb' | 'srv' | 'guess';
  /** 服务商名称（QQ 邮箱、网易 163 邮箱…） */
  name?: string;
  /** 需要授权码 / 应用专用密码（不能用登录密码）及获取步骤 */
  password_hint?: { zh: string; en: string };
  help_url?: string;
  /** 这家支持一键授权（OAuth，以后提供） */
  oauth?: 'google' | 'microsoft';
}

/** CalDAV / WebDAV 的常见服务商（连接页的预设：地址与获取应用密码的说明） */
export interface DavPreset {
  id: string;
  provider: 'caldav' | 'webdav';
  name: { zh: string; en: string };
  /** 服务器地址；含 {user} 时用用户名替换 */
  url: string;
  hint: { zh: string; en: string };
  help_url?: string;
}
export const DAV_PRESETS: DavPreset[] = [
  {
    id: 'icloud',
    provider: 'caldav',
    name: { zh: 'iCloud 日历', en: 'iCloud Calendar' },
    url: 'https://caldav.icloud.com/',
    hint: {
      zh: '用户名填 Apple 账户的邮箱（不能用手机号）；密码填“App 专用密码”（Apple 账户 → 登录与安全 → App 专用密码，形如 abcd-efgh-ijkl-mnop），不是 Apple 账户密码。中国大陆账号会自动连接中国区服务器',
      en: 'Username is your Apple Account email (not a phone number); the password is an app-specific password (Apple Account → Sign-In and Security, like abcd-efgh-ijkl-mnop), not your Apple Account password. Mainland China accounts are connected to the China servers automatically',
    },
    help_url: 'https://account.apple.com/',
  },
  {
    id: 'feishu',
    provider: 'caldav',
    name: { zh: '飞书日历', en: 'Feishu Calendar' },
    url: 'https://caldav.feishu.cn/',
    hint: { zh: '飞书日历 → 设置 → 第三方日历管理 → CalDAV 同步，生成专用的用户名和密码', en: 'Feishu Calendar → Settings → CalDAV sync: generate a dedicated username and password' },
  },
  {
    id: 'dingtalk',
    provider: 'caldav',
    name: { zh: '钉钉日历', en: 'DingTalk Calendar' },
    url: 'https://calendar.dingtalk.com/',
    hint: { zh: '钉钉日历 → 设置 → CalDAV 账户，查看用户名和密码', en: 'DingTalk Calendar → Settings → CalDAV account: view the username and password' },
  },
  {
    id: 'fastmail',
    provider: 'caldav',
    name: { zh: 'Fastmail', en: 'Fastmail' },
    url: 'https://caldav.fastmail.com/',
    hint: { zh: '用 Fastmail 的应用密码（设置 → 隐私与安全 → 应用密码）', en: 'Use a Fastmail app password (Settings → Privacy & Security)' },
  },
  {
    id: 'nextcloud-cal',
    provider: 'caldav',
    name: { zh: 'Nextcloud / 其他', en: 'Nextcloud / other' },
    url: '',
    hint: { zh: '填服务器地址（如 https://云盘/remote.php/dav），用应用密码登录', en: 'Enter the server address (e.g. https://cloud/remote.php/dav) and sign in with an app password' },
  },
  {
    id: 'jianguoyun',
    provider: 'webdav',
    name: { zh: '坚果云', en: 'Jianguoyun' },
    url: 'https://dav.jianguoyun.com/dav/',
    hint: { zh: '用户名是坚果云账号；密码用“应用密码”（账户信息 → 安全选项 → 第三方应用管理 → 添加应用）', en: 'Username is your Jianguoyun account; use an app password (Account → Security → Third-party apps)' },
    help_url: 'https://www.jianguoyun.com/',
  },
  {
    id: 'nextcloud',
    provider: 'webdav',
    name: { zh: 'Nextcloud', en: 'Nextcloud' },
    url: '',
    hint: { zh: '地址形如 https://云盘/remote.php/dav/files/用户名/，用应用密码登录', en: 'Address looks like https://cloud/remote.php/dav/files/USERNAME/; sign in with an app password' },
  },
  {
    id: 'webdav-other',
    provider: 'webdav',
    name: { zh: '其他 WebDAV', en: 'Other WebDAV' },
    url: '',
    hint: { zh: '填网盘提供的 WebDAV 地址和账号', en: 'Enter the WebDAV address and account from your storage provider' },
  },
];
