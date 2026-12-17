/**
 * 敏感信息扫描与打码（出站网关的第一步，设计文档 §8.2）。
 * 所有离开本机的内容都要先经过这里：扫描 → 用户确认 → 打码。
 */

export type Severity = 'high' | 'medium' | 'low';

export interface Finding {
  rule: string;
  label: string;
  severity: Severity;
  /** 需要打码的范围（可能只是整段匹配中的一部分，如连接串里的密码） */
  start: number;
  end: number;
  value: string;
}

interface Rule {
  id: string;
  label: string;
  severity: Severity;
  re: RegExp;
  /** 只对第几个捕获组打码；省略则整段 */
  group?: number;
  /** 返回 false 表示不是敏感信息（排除示例值、占位符） */
  accept?: (value: string, match: RegExpExecArray) => boolean;
  mask: (value: string) => string;
}

/** 保留首尾少量字符，便于对方理解“这里原本是什么” */
function keepEnds(v: string, head = 4, tail = 3): string {
  if (v.length <= head + tail + 2) return '****';
  return `${v.slice(0, head)}****${v.slice(-tail)}`;
}

const PLACEHOLDER = /^(\*+|x+|\.{3,}|<[^>]*>|\$\{[^}]*\}|\{\{[^}]*\}\}|your[_-]?\w*|changeme|change_me|password|secret|example\w*|placeholder|null|none|true|false|undefined|redacted|xxx+)$/i;
const EXAMPLE_DOMAINS = /(^|\.)(example\.(com|org|net)|test|localhost|domain\.com|email\.com)$/i;

const RULES: Rule[] = [
  {
    id: 'private_key',
    label: '私钥',
    severity: 'high',
    re: /-----BEGIN ([A-Z ]*)PRIVATE KEY-----[\s\S]+?-----END \1PRIVATE KEY-----/g,
    mask: (v) => v.replace(/(-----BEGIN [A-Z ]*PRIVATE KEY-----)[\s\S]+?(-----END [A-Z ]*PRIVATE KEY-----)/, '$1\n[私钥已打码]\n$2'),
  },
  {
    id: 'api_key',
    label: 'API Key',
    severity: 'high',
    re: /\b(?:sk-(?:proj-|ant-(?:api\d+-)?|or-v1-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{22,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[abprs]-[A-Za-z0-9-]{10,}|[sr]k_(?:live|test)_[A-Za-z0-9]{16,}|hf_[A-Za-z0-9]{30,}|glpat-[A-Za-z0-9_-]{20,}|tskey-[A-Za-z0-9-]{20,})\b/g,
    mask: (v) => keepEnds(v),
  },
  {
    id: 'jwt',
    label: '访问令牌（JWT）',
    severity: 'high',
    re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
    mask: (v) => keepEnds(v, 6, 3),
  },
  {
    id: 'bearer',
    label: '访问令牌（Bearer）',
    severity: 'high',
    re: /\bBearer\s+([A-Za-z0-9._~+/-]{20,}=*)/g,
    group: 1,
    accept: (v) => !PLACEHOLDER.test(v),
    mask: (v) => keepEnds(v),
  },
  {
    id: 'conn_password',
    label: '连接串中的密码',
    severity: 'high',
    re: /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|sqlserver|ftp|sftp|smtp):\/\/[^\s:@/]*:([^\s@/]+)@/g,
    group: 1,
    accept: (v) => !PLACEHOLDER.test(v),
    mask: () => '****',
  },
  {
    id: 'password',
    label: '密码 / 密钥配置',
    severity: 'high',
    re: /\b(?:password|passwd|pwd|secret|secret[_-]?key|token|auth[_-]?token|access[_-]?token|api[_-]?key|access[_-]?key|client[_-]?secret|private[_-]?key)\b["']?\s*[:=]\s*["']?([^\s"'`,;)}]{6,})/gi,
    group: 1,
    // 排除占位符、环境变量引用、代码表达式（如 token = tokenizer(text)、key = config.apiKey）
    accept: (v) =>
      !PLACEHOLDER.test(v) &&
      !/^(process\.env|os\.environ|env\.|getenv|\$)/.test(v) &&
      !/[()[\]]/.test(v) &&
      !/^[A-Za-z_][\w]*\.[A-Za-z_]/.test(v) &&
      !/^[A-Z][A-Z0-9_]+$/.test(v),
    mask: () => '****',
  },
  {
    id: 'private_ip',
    label: '内网 IP',
    severity: 'medium',
    re: /(?<![\d.])(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d{1,3}){2})(?![\d.]*\d)/g,
    accept: (v) => v.split('.').every((o) => Number(o) <= 255),
    mask: (v) => `${v.split('.').slice(0, 2).join('.')}.*.*`,
  },
  {
    id: 'email',
    label: '邮箱',
    severity: 'low',
    re: /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})\b/g,
    accept: (v, m) => !EXAMPLE_DOMAINS.test(m[1] ?? '') && !/^(git|noreply|no-reply)@/i.test(v),
    mask: (v) => `${v[0]}***@${v.split('@')[1]}`,
  },
  {
    id: 'cn_mobile',
    label: '手机号',
    severity: 'low',
    re: /(?<![\d.])1[3-9]\d{9}(?!\d)/g,
    mask: (v) => `${v.slice(0, 3)}****${v.slice(-4)}`,
  },
  {
    id: 'cn_id',
    label: '身份证号',
    severity: 'low',
    re: /(?<!\d)\d{6}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g,
    mask: (v) => `${v.slice(0, 3)}***********${v.slice(-2)}`,
  },
];

const RULE_BY_ID = new Map(RULES.map((r) => [r.id, r]));

/** 扫描一段文字，返回不重叠的敏感信息（按位置排序） */
export function scanSensitive(text: string): Finding[] {
  const all: Finding[] = [];
  for (const rule of RULES) {
    const re = new RegExp(rule.re.source, rule.re.flags.includes('d') ? rule.re.flags : `${rule.re.flags}d`);
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (m[0] === '') {
        re.lastIndex++;
        continue;
      }
      const span: readonly [number, number] | undefined = rule.group ? m.indices?.[rule.group] : [m.index, m.index + m[0].length];
      if (!span) continue;
      const value = text.slice(span[0], span[1]);
      if (rule.accept && !rule.accept(value, m)) continue;
      all.push({ rule: rule.id, label: rule.label, severity: rule.severity, start: span[0], end: span[1], value });
    }
  }
  // 去重叠：严重程度高的优先（如连接串里的密码优先于“像邮箱”的匹配），同级先出现、更长的优先
  const rank: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
  all.sort((a, b) => rank[a.severity] - rank[b.severity] || a.start - b.start || b.end - a.end);
  const out: Finding[] = [];
  for (const f of all) if (!out.some((k) => f.start < k.end && k.start < f.end)) out.push(f);
  return out.sort((a, b) => a.start - b.start);
}

export function maskFinding(f: Finding): string {
  return RULE_BY_ID.get(f.rule)?.mask(f.value) ?? '****';
}

/** 对指定的敏感信息打码（其余保持原样） */
export function applyMasks(text: string, findings: Finding[]): string {
  let out = text;
  for (const f of [...findings].sort((a, b) => b.start - a.start)) out = out.slice(0, f.start) + maskFinding(f) + out.slice(f.end);
  return out;
}

/** 用于在界面上标识一处敏感信息（同一段文字内唯一） */
export function findingKey(f: Finding): string {
  return `${f.rule}@${f.start}`;
}
