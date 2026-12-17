import type { Platform } from '@meshwiki/schema';

/**
 * 各平台接口采集的健康状况（对应设计文档 ADAPTER_DEGRADED）。
 * 连续失败达到阈值即视为降级：侧边栏告警、图标显示“!”；下一次接口成功自动恢复。
 */
export interface PlatformHealth {
  consecutiveFailures: number;
  lastError: string | null;
  lastFailAt: number | null;
  lastOkAt: number | null;
}
export type HealthState = Partial<Record<Platform, PlatformHealth>>;

export const DEGRADED_THRESHOLD = 3;
const KEY = 'health.capture';

export const isDegraded = (h?: PlatformHealth) => (h?.consecutiveFailures ?? 0) >= DEGRADED_THRESHOLD;

export async function getHealth(): Promise<HealthState> {
  return ((await browser.storage.local.get(KEY))[KEY] as HealthState | undefined) ?? {};
}

/** 记录一次接口采集结果（仅后台调用，保证串行） */
export async function recordApiResult(platform: Platform, ok: boolean, error?: string): Promise<HealthState> {
  const all = await getHealth();
  const prev = all[platform] ?? { consecutiveFailures: 0, lastError: null, lastFailAt: null, lastOkAt: null };
  const now = Date.now();
  all[platform] = ok
    ? { ...prev, consecutiveFailures: 0, lastOkAt: now }
    : { ...prev, consecutiveFailures: prev.consecutiveFailures + 1, lastError: error ?? null, lastFailAt: now };
  await browser.storage.local.set({ [KEY]: all });
  return all;
}

export function onHealthChanged(cb: (h: HealthState) => void): () => void {
  const listener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area === 'local' && KEY in changes) cb((changes[KEY]?.newValue as HealthState | undefined) ?? {});
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}
