import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * 服务器端加密（用户的 API Key 等）：AES-256-GCM。
 * 密钥优先取环境变量 SECRET_KEY（64 位十六进制）；否则使用数据目录下的 secret.key（首次启动自动生成，权限 600）。
 * 丢失密钥后已保存的 API Key 无法解密，需要用户重新填写；备份数据目录时一并备份 secret.key。
 */
export function loadSecret(file: string, env: Record<string, string | undefined> = process.env): Buffer {
  if (env.SECRET_KEY) {
    const k = Buffer.from(env.SECRET_KEY, 'hex');
    if (k.length !== 32) throw new Error('SECRET_KEY 应为 64 位十六进制字符');
    return k;
  }
  if (existsSync(file)) {
    const k = Buffer.from(readFileSync(file, 'utf8').trim(), 'hex');
    if (k.length === 32) return k;
    throw new Error(`${file} 格式错误`);
  }
  mkdirSync(dirname(file), { recursive: true });
  const k = randomBytes(32);
  writeFileSync(file, k.toString('hex'), { mode: 0o600 });
  chmodSync(file, 0o600);
  return k;
}

export interface Sealer {
  seal(plain: string): string;
  open(sealed: string): string;
}

export function sealer(key: Buffer): Sealer {
  return {
    seal(plain) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', key, iv);
      const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return `v1:${Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64')}`;
    },
    open(sealed) {
      if (!sealed.startsWith('v1:')) throw new Error('无法识别的加密格式');
      const buf = Buffer.from(sealed.slice(3), 'base64');
      const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
      d.setAuthTag(buf.subarray(12, 28));
      return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
    },
  };
}
