import type { CaptureMethod, Platform } from '@meshwiki/schema';
import { t } from './i18n';

export const PLATFORM_LABEL: Record<Platform, string> = {
  chatgpt: 'ChatGPT',
  gemini: 'Gemini',
  claude: 'Claude',
  deepseek: 'DeepSeek',
  github: 'GitHub',
  get web() {
    return t('网页');
  },
  meshchat: 'MeshChat',
};

export const PLATFORM_COLOR: Partial<Record<Platform, string>> = {
  chatgpt: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300',
  gemini: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300',
  claude: 'bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300',
  meshchat: 'bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-300',
};

export const METHOD_LABEL: Record<CaptureMethod, string> = {
  get api() {
    return t('接口采集');
  },
  get dom() {
    return t('页面采集');
  },
  get import() {
    return t('导出包导入');
  },
};

export function timeAgo(ts: number): string {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return t('刚刚');
  if (s < 3600) return t`${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return t`${Math.floor(s / 3600)} 小时前`;
  return new Date(ts).toLocaleDateString();
}
