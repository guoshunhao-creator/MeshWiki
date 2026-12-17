import { ollamaEmbedder, openaiEmbedder } from './http';
import { transformersEmbedder } from './transformers';
import type { Embedder, EmbedderConfig } from './types';

export type { Embedder, EmbedderConfig, EmbedKind } from './types';
export { chunkCharsOf, normalize, profileOf } from './models';

/** 按配置创建向量模型；调用方只使用返回的 Embedder 接口 */
export function createEmbedder(cfg: EmbedderConfig): Embedder {
  switch (cfg.provider) {
    case 'transformers':
      return transformersEmbedder(cfg);
    case 'ollama':
      return ollamaEmbedder(cfg);
    case 'openai':
      return openaiEmbedder(cfg);
  }
}
