import { generateDeviceKey, importDeviceKey, type DeviceKey } from '@meshwiki/share';

const KEY = 'device.key';
let cached: Promise<DeviceKey> | null = null;

/**
 * 本设备的分享身份（首次分享时生成，保存在扩展本地存储）。
 * 注意：卸载扩展会丢失密钥，之后无法再管理（更新 / 撤销）此前的分享；M6 引入账号后可绑定迁移。
 */
export function getDeviceKey(): Promise<DeviceKey> {
  cached ??= (async () => {
    const r = await browser.storage.local.get(KEY);
    const saved = r[KEY] as { publicKey: string; privateJwk: JsonWebKey } | undefined;
    if (saved) return importDeviceKey(saved.publicKey, saved.privateJwk);
    const { key, privateJwk } = await generateDeviceKey();
    await browser.storage.local.set({ [KEY]: { publicKey: key.publicKey, privateJwk, created_at: Date.now() } });
    return key;
  })().catch((e: unknown) => {
    cached = null;
    throw e;
  });
  return cached;
}
