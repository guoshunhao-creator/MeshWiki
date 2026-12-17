import { resolveSearchConfig, type SearchConfig } from '@meshwiki/search';

/**
 * 扩展内的检索配置：构建时从 meshwiki.config.json 的 search 段写入（见 wxt.config.ts）。
 * 本地模型（transformers）在扩展里运行：ONNX 运行时与模型文件都打包在扩展内，不从网络加载。
 */
export function browserSearchConfig(): SearchConfig {
  const env = import.meta.env as Record<string, string | undefined>;
  const cfg = resolveSearchConfig(JSON.parse(env.WXT_SEARCH_CONFIG || '{}') as Parameters<typeof resolveSearchConfig>[0]);
  if (cfg.embedder.provider === 'transformers') {
    cfg.embedder = {
      ...cfg.embedder,
      // 构建时拷入的目录，不在 WXT 的公共文件类型清单中
      wasmPaths: browser.runtime.getURL('/ort/' as never),
      numThreads: 1,
      // 构建时找到了模型文件则内置；否则首次使用时从网络下载并缓存
      ...(env.WXT_SEARCH_MODEL_BUNDLED ? { localModelPath: browser.runtime.getURL('/models/' as never) } : {}),
    };
  }
  return cfg;
}
