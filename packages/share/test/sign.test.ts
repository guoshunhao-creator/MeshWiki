import { describe, expect, it } from 'vitest';
import { generateDeviceKey, importDeviceKey, signRequest, verifyRequest } from '../src/sign';

const hdr = (h: Record<string, string>) => ({ key: h['x-mw-key'], time: h['x-mw-time'], sig: h['x-mw-sig'] });

describe('请求签名', () => {
  it('签名可验证；导出再导入的私钥仍可用', async () => {
    const { key, privateJwk } = await generateDeviceKey();
    const h = await signRequest(key, 'POST', '/v1/shares', '{"a":1}');
    expect(await verifyRequest(hdr(h), 'POST', '/v1/shares', '{"a":1}')).toEqual({ ok: true, publicKey: key.publicKey });
    const again = await importDeviceKey(key.publicKey, privateJwk);
    const h2 = await signRequest(again, 'DELETE', '/v1/shares/abc', '');
    expect((await verifyRequest(hdr(h2), 'DELETE', '/v1/shares/abc', '')).ok).toBe(true);
  });

  it('篡改内容、路径、方法或使用他人公钥都会失败', async () => {
    const { key } = await generateDeviceKey();
    const { key: other } = await generateDeviceKey();
    const h = await signRequest(key, 'PUT', '/v1/shares/x', 'body');
    expect((await verifyRequest(hdr(h), 'PUT', '/v1/shares/x', 'body2')).ok).toBe(false);
    expect((await verifyRequest(hdr(h), 'PUT', '/v1/shares/y', 'body')).ok).toBe(false);
    expect((await verifyRequest(hdr(h), 'DELETE', '/v1/shares/x', 'body')).ok).toBe(false);
    expect((await verifyRequest({ ...hdr(h), key: other.publicKey }, 'PUT', '/v1/shares/x', 'body')).ok).toBe(false);
  });

  it('过期签名与缺少签名被拒绝', async () => {
    const { key } = await generateDeviceKey();
    const h = await signRequest(key, 'GET', '/v1/shares', '', Date.now() - 10 * 60_000);
    expect(await verifyRequest(hdr(h), 'GET', '/v1/shares', '')).toMatchObject({ ok: false });
    expect(await verifyRequest({}, 'GET', '/v1/shares', '')).toMatchObject({ ok: false, reason: '缺少签名' });
  });
});
