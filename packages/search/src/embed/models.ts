/**
 * 已知模型的使用约定：查询 / 文档前缀、池化方式、最大长度。
 * 未登记的模型按“不加前缀、平均池化”处理。
 */
export interface ModelProfile {
  queryPrefix: string;
  passagePrefix: string;
  /** transformers.js 的池化方式（Ollama / OpenAI 由服务端处理） */
  pooling: 'mean' | 'cls';
  /** 模型能处理的最大词元数；切段按约 1 字符 ≈ 1 词元（中文）保守估计 */
  maxTokens: number;
}

const PROFILES: Array<{ match: RegExp; profile: ModelProfile }> = [
  // multilingual-e5：要求加 "query: " / "passage: "
  { match: /e5/i, profile: { queryPrefix: 'query: ', passagePrefix: 'passage: ', pooling: 'mean', maxTokens: 512 } },
  // bge 中文：查询加检索指令，文档不加；CLS 池化
  { match: /bge-(small|base|large)-zh/i, profile: { queryPrefix: '为这个句子生成表示以用于检索相关文章：', passagePrefix: '', pooling: 'cls', maxTokens: 512 } },
  { match: /bge-m3/i, profile: { queryPrefix: '', passagePrefix: '', pooling: 'cls', maxTokens: 8192 } },
  // Qwen3-Embedding：查询用 “Instruct: …\nQuery:” 格式，文档不加
  {
    match: /qwen3-embedding/i,
    profile: {
      queryPrefix: 'Instruct: Given a search query, retrieve relevant passages that answer the query\nQuery:',
      passagePrefix: '',
      pooling: 'mean',
      maxTokens: 8192,
    },
  },
];

const DEFAULT_PROFILE: ModelProfile = { queryPrefix: '', passagePrefix: '', pooling: 'mean', maxTokens: 512 };

export function profileOf(model: string): ModelProfile {
  return PROFILES.find((p) => p.match.test(model))?.profile ?? DEFAULT_PROFILE;
}

/** 切段长度：不超过模型上限，同时控制在 600 字以内（段落太长会稀释语义） */
export function chunkCharsOf(model: string): number {
  return Math.min(600, Math.floor(profileOf(model).maxTokens * 0.8));
}

export function withPrefix(model: string, texts: string[], kind: 'query' | 'passage'): string[] {
  const p = profileOf(model);
  const prefix = kind === 'query' ? p.queryPrefix : p.passagePrefix;
  return prefix ? texts.map((t) => prefix + t) : texts;
}

/** 归一化为单位向量 */
export function normalize(v: ArrayLike<number>): Float32Array {
  const out = Float32Array.from(v);
  let n = 0;
  for (const x of out) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < out.length; i++) out[i]! /= n;
  return out;
}
