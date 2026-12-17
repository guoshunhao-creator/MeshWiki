import type { Embedder, EmbedderConfig, EmbedKind } from './types';
import { chunkCharsOf, normalize, profileOf, withPrefix } from './models';

type Config = Extract<EmbedderConfig, { provider: 'transformers' }>;
type Extractor = (texts: string[], opts: { pooling: 'mean' | 'cls'; normalize: boolean }) => Promise<{ tolist(): number[][] }>;

const BATCH = 16;

/** transformers.js（ONNX）本地推理；首次使用时下载模型并缓存 */
export function transformersEmbedder(cfg: Config): Embedder {
  let extractor: Promise<Extractor> | null = null;
  const load = () =>
    (extractor ??= (async () => {
      const t = await import('@huggingface/transformers');
      if (cfg.cacheDir) t.env.cacheDir = cfg.cacheDir;
      if (cfg.remoteHost) t.env.remoteHost = cfg.remoteHost;
      if (cfg.localModelPath) {
        t.env.localModelPath = cfg.localModelPath;
        t.env.allowLocalModels = true;
        t.env.allowRemoteModels = false;
        // 模型文件已在本地（扩展内置），不需要浏览器缓存；Cache API 也不支持 chrome-extension:// 地址
        t.env.useBrowserCache = false;
      }
      const wasm = t.env.backends.onnx?.wasm;
      if (wasm) {
        if (cfg.wasmPaths) wasm.wasmPaths = cfg.wasmPaths;
        if (cfg.numThreads) wasm.numThreads = cfg.numThreads;
      }
      const pipe = await t.pipeline('feature-extraction', cfg.model, { dtype: cfg.dtype ?? 'q8', ...(cfg.device ? { device: cfg.device } : {}) });
      return pipe as unknown as Extractor;
    })());
  const pooling = profileOf(cfg.model).pooling;
  return {
    id: `transformers:${cfg.model}:${cfg.dtype ?? 'q8'}`,
    maxChars: chunkCharsOf(cfg.model),
    async embed(texts: string[], kind: EmbedKind) {
      const ex = await load();
      const input = withPrefix(cfg.model, texts, kind);
      const out: Float32Array[] = [];
      for (let i = 0; i < input.length; i += BATCH) {
        const r = await ex(input.slice(i, i + BATCH), { pooling, normalize: true });
        for (const v of r.tolist()) out.push(normalize(v));
      }
      return out;
    },
  };
}
