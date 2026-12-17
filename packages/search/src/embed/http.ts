import type { Embedder, EmbedderConfig, EmbedKind } from './types';
import { chunkCharsOf, normalize, withPrefix } from './models';

async function postJson<T>(url: string, body: unknown, headers: Record<string, string> = {}): Promise<T> {
  let r: Response;
  try {
    r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  } catch (e) {
    throw new Error(`无法连接向量服务 ${url}：${e instanceof Error ? e.message : String(e)}`);
  }
  if (!r.ok) throw new Error(`向量服务返回 ${r.status}：${(await r.text()).slice(0, 300)}`);
  return (await r.json()) as T;
}

/** Ollama：POST /api/embed（模型需先 ollama pull） */
export function ollamaEmbedder(cfg: Extract<EmbedderConfig, { provider: 'ollama' }>): Embedder {
  const base = (cfg.baseUrl ?? 'http://127.0.0.1:11434').replace(/\/+$/, '');
  return {
    id: `ollama:${cfg.model}`,
    maxChars: chunkCharsOf(cfg.model),
    async embed(texts: string[], kind: EmbedKind) {
      const out: Float32Array[] = [];
      const input = withPrefix(cfg.model, texts, kind);
      for (let i = 0; i < input.length; i += 32) {
        const r = await postJson<{ embeddings: number[][] }>(`${base}/api/embed`, { model: cfg.model, input: input.slice(i, i + 32) });
        for (const v of r.embeddings) out.push(normalize(v));
      }
      return out;
    },
  };
}

/** OpenAI 兼容接口：POST {baseUrl}/embeddings */
export function openaiEmbedder(cfg: Extract<EmbedderConfig, { provider: 'openai' }>): Embedder {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  return {
    id: `openai:${base}:${cfg.model}${cfg.dimensions ? `:${cfg.dimensions}` : ''}`,
    maxChars: chunkCharsOf(cfg.model),
    async embed(texts: string[], kind: EmbedKind) {
      const out: Float32Array[] = [];
      const input = withPrefix(cfg.model, texts, kind);
      for (let i = 0; i < input.length; i += 64) {
        const r = await postJson<{ data: Array<{ embedding: number[]; index: number }> }>(
          `${base}/embeddings`,
          { model: cfg.model, input: input.slice(i, i + 64), ...(cfg.dimensions ? { dimensions: cfg.dimensions } : {}) },
          cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {},
        );
        for (const d of [...r.data].sort((a, b) => a.index - b.index)) out.push(normalize(d.embedding));
      }
      return out;
    },
  };
}
