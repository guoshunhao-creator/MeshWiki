import type { EmbedderConfig } from './embed';
import { DEFAULT_WEIGHTS, type HybridWeights } from './engine';

/**
 * 检索配置（meshwiki.config.json 的 search 段）：向量模型与混合排序权重。
 * 本地扩展、服务器、评测脚本使用同一份配置；换模型或调权重只改配置，不改代码。
 */
export interface SearchConfig {
  embedder: EmbedderConfig;
  weights: HybridWeights;
}

/** 默认：e5-small（2026-12-03 评测选定），浏览器 / Node 本地运行 */
export const DEFAULT_SEARCH_CONFIG: SearchConfig = {
  embedder: { provider: 'transformers', model: 'Xenova/multilingual-e5-small', dtype: 'q8' },
  weights: DEFAULT_WEIGHTS,
};

/** 合并配置文件中的部分设置与默认值，并校验权重 */
export function resolveSearchConfig(partial?: { embedder?: EmbedderConfig; weights?: Partial<HybridWeights> }): SearchConfig {
  const weights = { ...DEFAULT_SEARCH_CONFIG.weights, ...partial?.weights };
  for (const [k, v] of Object.entries(weights)) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`search.weights.${k} 应为不小于 0 的数字`);
  }
  if (weights.fulltext === 0 && weights.semantic === 0) throw new Error('search.weights 不能全为 0');
  return { embedder: partial?.embedder ?? DEFAULT_SEARCH_CONFIG.embedder, weights };
}
