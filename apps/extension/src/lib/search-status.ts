import { t } from './i18n';
/** 检索索引状态（后台隐藏页上报，存于扩展本地存储，界面实时显示） */
export interface SearchStatus {
  state: 'loading' | 'indexing' | 'ready' | 'error';
  /** 已有向量的段数 / 总段数 */
  done: number;
  total: number;
  model: string;
  error?: string;
  updated_at: number;
}

export const SEARCH_STATUS_KEY = 'search.status';

/** 状态的一句话说明；就绪时返回 null */
export function describeSearchStatus(s: SearchStatus | null): string | null {
  if (!s) return t('检索服务启动中…');
  if (s.state === 'loading') return t('正在加载语义检索模型…（可先使用关键词搜索）');
  if (s.state === 'indexing') return t`正在建立语义索引 ${s.done}/${s.total}（已完成部分可搜索）`;
  if (s.state === 'error') return t`语义检索不可用：${s.error ?? t('未知错误')}（关键词搜索仍可用）`;
  return null;
}
