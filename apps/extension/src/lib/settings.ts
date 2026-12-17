import { matchBlockedDomain, normalizeDomain } from '@meshwiki/capture';
import type { Platform } from '@meshwiki/schema';

/**
 * 采集隐私设置（对应设计文档 M01“全局一键暂停、单域名黑名单、单会话排除”）。
 * 存在 chrome.storage.local：内容脚本、后台、侧边栏都能直接读取并收到变更通知。
 */
export interface CaptureSettings {
  /** 全局自动采集开关；关闭后仍可手动“采集当前页” */
  autoCapture: boolean;
  /** 排除的对话（platform:externalId），自动与手动都不采集 */
  excluded: string[];
  /** 域名黑名单：命中的网站不采集、不保存（含子域名） */
  blockedDomains: string[];
  /** 开发者选项：模拟接口故障，用于测试页面兜底与健康告警 */
  simulateApiFailure: boolean;
  /** 分享服务器地址（现阶段为用户 Mac 上运行的服务器） */
  shareServer: string;
}

const KEY = 'settings.capture';
/** 本机开发用的分享服务器 */
const LOCAL_SHARE_SERVER = 'http://localhost:8787';
/**
 * 默认分享服务器：构建时用环境变量 WXT_SHARE_SERVER 指定（测试版发给别人时为公网地址），未指定时为本机。
 * 同一地址还会写入 manifest 的访问权限与分享页桥接脚本的匹配范围（见 wxt.config.ts）。
 */
export const DEFAULT_SHARE_SERVER = ((import.meta.env.WXT_SHARE_SERVER as string | undefined) || LOCAL_SHARE_SERVER).replace(/\/+$/, '');

export const DEFAULT_SETTINGS: CaptureSettings = { autoCapture: true, excluded: [], blockedDomains: [], simulateApiFailure: false, shareServer: DEFAULT_SHARE_SERVER };

/** 读取存储的设置；分享服务器等于默认值（或旧版本自动写入的本机地址）时跟随构建默认值 */
function withDefaults(stored: Partial<CaptureSettings> | undefined): CaptureSettings {
  const s = { ...DEFAULT_SETTINGS, ...stored };
  if (!stored?.shareServer || stored.shareServer === LOCAL_SHARE_SERVER) s.shareServer = DEFAULT_SHARE_SERVER;
  return s;
}

export const convKey = (platform: Platform, externalId: string) => `${platform}:${externalId}`;

export async function getSettings(): Promise<CaptureSettings> {
  const r = await browser.storage.local.get(KEY);
  return withDefaults(r[KEY] as Partial<CaptureSettings> | undefined);
}

export async function updateSettings(fn: (s: CaptureSettings) => CaptureSettings): Promise<CaptureSettings> {
  const next = fn(await getSettings());
  // 分享服务器为默认值时不写入存储，以后换了构建默认值（如正式域名）能自动跟随
  const { shareServer, ...rest } = next;
  await browser.storage.local.set({ [KEY]: shareServer === DEFAULT_SHARE_SERVER ? rest : next });
  return next;
}

export function setAutoCapture(on: boolean) {
  return updateSettings((s) => ({ ...s, autoCapture: on }));
}

export function setShareServer(url: string) {
  return updateSettings((s) => ({ ...s, shareServer: url.trim().replace(/\/+$/, '') || DEFAULT_SETTINGS.shareServer }));
}

export function setSimulateApiFailure(on: boolean) {
  return updateSettings((s) => ({ ...s, simulateApiFailure: on }));
}

export function setExcluded(platform: Platform, externalId: string, excluded: boolean) {
  const k = convKey(platform, externalId);
  return updateSettings((s) => ({ ...s, excluded: excluded ? [...new Set([...s.excluded, k])] : s.excluded.filter((x) => x !== k) }));
}

/** 加入 / 移出黑名单；输入可以是域名或网址。无效输入返回 null */
export async function setDomainBlocked(input: string, blocked: boolean): Promise<string | null> {
  const d = normalizeDomain(input);
  if (!d) return null;
  await updateSettings((s) => ({
    ...s,
    blockedDomains: blocked ? [...new Set([...s.blockedDomains, d])].sort() : s.blockedDomains.filter((x) => x !== d),
  }));
  return d;
}

export function blockedDomainOf(s: CaptureSettings, url: string | null | undefined): string | null {
  return matchBlockedDomain(url, s.blockedDomains);
}

export function onSettingsChanged(cb: (s: CaptureSettings) => void): () => void {
  const listener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area === 'local' && KEY in changes) cb(withDefaults(changes[KEY]?.newValue as Partial<CaptureSettings> | undefined));
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}

export type CaptureTrigger = 'auto' | 'manual';

export const BLOCKED_SITE_MESSAGE = '此网站在黑名单中，不采集、不保存';

/** 判断是否允许采集；返回 null 表示允许，否则返回原因。url 用于域名黑名单 */
export function captureBlockedReason(s: CaptureSettings, platform: Platform, externalId: string, trigger: CaptureTrigger, url?: string): string | null {
  if (blockedDomainOf(s, url)) return BLOCKED_SITE_MESSAGE;
  if (s.excluded.includes(convKey(platform, externalId))) return '此对话已设为不采集';
  if (trigger === 'auto' && !s.autoCapture) return '自动采集已关闭';
  return null;
}
