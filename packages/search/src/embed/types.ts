/**
 * 文本向量（Embedding）统一接口。
 * 调用方只依赖 Embedder；具体用哪个模型、在哪里运行由 EmbedderConfig 决定：
 * - transformers：transformers.js（ONNX），在浏览器 / 扩展 / Node 本地运行，模型下载一次后离线；
 * - ollama：本机或局域网的 Ollama 服务（/api/embed）；
 * - openai：OpenAI 兼容的 /embeddings 接口（云端部署、第三方服务）。
 * 各模型对查询 / 文档的前缀要求不同（如 e5 的 "query: "），由 models.ts 统一处理，调用方无需关心。
 */

/** query：搜索词；passage：被检索的内容 */
export type EmbedKind = 'query' | 'passage';

export interface Embedder {
  /** 唯一标识（provider:model），用于区分不同模型生成的向量，换模型后需重建索引 */
  readonly id: string;
  /** 每段内容的建议最大字符数（切段用） */
  readonly maxChars: number;
  /** 返回单位长度的向量（可直接用点积作为余弦相似度） */
  embed(texts: string[], kind: EmbedKind): Promise<Float32Array[]>;
  dispose?(): Promise<void>;
}

export type EmbedderConfig =
  | {
      provider: 'transformers';
      /** Hugging Face 模型 ID，如 Xenova/multilingual-e5-small */
      model: string;
      /** 量化精度，默认 q8 */
      dtype?: 'fp32' | 'fp16' | 'q8' | 'q4';
      /** 运行设备：浏览器中可用 webgpu；默认自动 */
      device?: 'wasm' | 'webgpu' | 'cpu';
      /** 模型缓存目录（Node） */
      cacheDir?: string;
      /** 模型下载地址（默认 https://huggingface.co/，国内可用镜像） */
      remoteHost?: string;
      /** 只用本地已有的模型文件（扩展内置模型时），如 chrome-extension://…/models/ */
      localModelPath?: string;
      /** 浏览器中 ONNX 运行时 wasm 文件所在地址（扩展内置，避免从 CDN 加载） */
      wasmPaths?: string;
      /** 浏览器中 wasm 线程数（扩展页面未开启跨源隔离，只能用 1） */
      numThreads?: number;
    }
  | { provider: 'ollama'; model: string; /** 默认 http://127.0.0.1:11434 */ baseUrl?: string }
  | { provider: 'openai'; model: string; /** 如 https://api.openai.com/v1 */ baseUrl: string; apiKey?: string; dimensions?: number };
