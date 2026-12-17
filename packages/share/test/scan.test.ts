import { describe, expect, it } from 'vitest';
import { applyMasks, scanSensitive } from '../src/scan';

const rules = (t: string) => scanSensitive(t).map((f) => f.rule);
const masked = (t: string) => applyMasks(t, scanSensitive(t));

describe('scanSensitive', () => {
  it('识别各类 API Key 与令牌并保留首尾', () => {
    expect(masked('key: sk-proj-abcdefghijklmnopqrstuvwxyz0123456789')).toBe('key: sk-p****789');
    expect(rules('export GITHUB_TOKEN=ghp_' + 'a'.repeat(36))).toEqual(['api_key']);
    expect(rules('AKIAIOSFODNN7EXAMPLE')).toEqual(['api_key']);
    expect(masked('Authorization: Bearer abcdefghijklmnopqrstuvwxyz123')).toBe('Authorization: Bearer abcd****123');
    expect(rules('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U')).toEqual(['jwt']);
  });

  it('私钥只保留首尾标记', () => {
    const key = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----';
    expect(masked(key)).toBe('-----BEGIN OPENSSH PRIVATE KEY-----\n[私钥已打码]\n-----END OPENSSH PRIVATE KEY-----');
  });

  it('连接串与配置中的密码只打码密码部分', () => {
    expect(masked('DATABASE_URL=postgres://admin:S3cretPass@db.internal:5432/app')).toBe('DATABASE_URL=postgres://admin:****@db.internal:5432/app');
    expect(masked('password: "hunter2hunter"')).toBe('password: "****"');
  });

  it('不把占位符、环境变量、代码表达式当成密码', () => {
    expect(rules('password: <your-password>')).toEqual([]);
    expect(rules('api_key = os.environ["KEY"]')).toEqual([]);
    expect(rules('token = tokenizer(text)')).toEqual([]);
    expect(rules('apiKey: config.openaiKey')).toEqual([]);
    expect(rules('password=******')).toEqual([]);
    expect(rules('postgres://user:password@localhost/db')).toEqual([]);
  });

  it('内网 IP（含 Tailscale 100.64/10）、公网 IP 不算', () => {
    expect(masked('ssh root@192.168.1.20 或 100.106.131.74')).toBe('ssh root@192.168.*.* 或 100.106.*.*');
    expect(rules('公网 8.8.8.8 与版本 10.0.0.1.2')).toEqual([]);
    expect(rules('172.32.0.1')).toEqual([]);
  });

  it('邮箱、手机号、身份证号；示例域名不算', () => {
    expect(masked('联系 alice@corp.cn')).toBe('联系 a***@corp.cn');
    expect(rules('user@example.com 与 git@github.com:o/r.git')).toEqual([]);
    expect(masked('电话 13812345678')).toBe('电话 138****5678');
    expect(rules('11010519491231002X')).toEqual(['cn_id']);
  });

  it('普通技术内容不误报', () => {
    expect(rules('docker run -p 8080:80 nginx:1.27; version 3.12.4; uuid 6b103279-1000-83ea-9949-daabf0ca320c')).toEqual([]);
  });
});
