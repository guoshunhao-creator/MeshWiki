import type { QAUnit, SourceRecord } from '@meshwiki/schema';
import { countTerm, parseExactTerms } from '@meshwiki/ui/terms';
import { buildDocs, chunkDoc, type Chunk, type SearchDoc } from './docs';
import type { Embedder } from './embed';
import { FullTextIndex } from './fulltext';
import { rrf } from './hybrid';
import { VectorIndex } from './vector';

/** exact：原文须逐字包含每个搜索词（不分大小写）；其余为相关度排序 */
export type SearchMode = 'fulltext' | 'semantic' | 'hybrid' | 'exact';
export { parseExactTerms };

/** 精确匹配的规范化：小写，连续空白视为一个空格（换行与空格的差别不导致漏搜） */
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ');

/** 精确搜索的原文：去掉链接与图片地址（页面上看不到），保留链接文字 */
const visibleRaw = (md: string) => md.replace(/(!?\[[^\]]*\])\([^)\s]*(?:\s+"[^"]*")?\)/g, '$1').replace(/<https?:\/\/[^>\s]+>/g, ' ');

const countOf = countTerm;

/**
 * 混合排序时两路的权重，可在 meshwiki.config.json 的 search.weights 中配置。
 * 默认值来自 2026-12-03 评测（e5-small，39 条查询）：全文 0.5 时首位命中 77%、前 5 命中 100%，
 * 优于等权（69% / 97%）与 0.3（74% / 100%）。换用能力不同的模型后应重新评测调整。
 */
export interface HybridWeights {
  fulltext: number;
  semantic: number;
}
export const DEFAULT_WEIGHTS: HybridWeights = { fulltext: 0.5, semantic: 1 };

export interface SearchHit {
  doc: SearchDoc;
  score: number;
}

/**
 * 检索引擎：全文（BM25）+ 语义（向量）+ 混合排序。
 * 向量模型通过 Embedder 接口注入，可配置为本地、Ollama 或云端服务。
 * 两种用法：
 * - 一次性：build(sources, units) 建全部索引（评测）；
 * - 增量：setDocs() 更新检索单位与全文索引，setVectors() 装入已算好的向量（扩展后台，向量持久化在本地数据库）。
 */
/** 检索单位的内容指纹：变化时才更新全文索引 */
const docKey = (d: SearchDoc) => `${d.source_title}\u0000${d.question}\u0000${d.answer}`;

export class SearchEngine {
  docs = new Map<string, SearchDoc>();
  /** 精确搜索用的规范化文本（建索引时算好，搜索时只做扫描） */
  private exactText = new Map<string, { title: string; question: string; raw: string }>();
  private keys = new Map<string, string>();
  private fulltext = new FullTextIndex();
  private vectors = new VectorIndex();

  constructor(
    readonly embedder?: Embedder,
    private weights: HybridWeights = DEFAULT_WEIGHTS,
  ) {}

  /** 更新全部检索单位：全文索引只增删有变化的部分（知识库大时每次采集无需整体重建） */
  async setDocs(docs: SearchDoc[]) {
    const next = new Map(docs.map((d) => [d.id, d]));
    const changed = docs.filter((d) => this.keys.get(d.id) !== docKey(d));
    const changedIds = new Set(changed.map((d) => d.id));
    const removed = [...this.keys.keys()].filter((id) => !next.has(id) || changedIds.has(id));
    await this.fulltext.remove(removed.filter((id) => this.keys.has(id)));
    for (const id of removed) {
      this.keys.delete(id);
      this.exactText.delete(id);
    }
    await this.fulltext.add(changed);
    for (const d of changed) this.keys.set(d.id, docKey(d));
    for (const d of docs) {
      if (!this.exactText.has(d.id) || changedIds.has(d.id)) this.exactText.set(d.id, { title: norm(d.source_title), question: norm(d.question), raw: norm(visibleRaw(d.raw)) });
    }
    this.docs = next;
  }

  /** 替换全部向量（只保留仍存在的检索单位） */
  setVectors(items: Array<{ chunk: Chunk; vector: Float32Array }>) {
    const v = new VectorIndex();
    const live = items.filter((x) => this.docs.has(x.chunk.doc_id));
    v.add(
      live.map((x) => x.chunk),
      live.map((x) => x.vector),
    );
    this.vectors = v;
  }

  /** 一次性建全部索引；onProgress(已完成段数, 总段数) */
  async build(sources: SourceRecord[], units: QAUnit[], onProgress?: (done: number, total: number) => void) {
    const docs = buildDocs(sources, units);
    await this.setDocs(docs);
    if (!this.embedder) return;
    const chunks: Chunk[] = docs.flatMap((d) => chunkDoc(d, this.embedder!.maxChars));
    const items: Array<{ chunk: Chunk; vector: Float32Array }> = [];
    const STEP = 32;
    for (let i = 0; i < chunks.length; i += STEP) {
      const part = chunks.slice(i, i + STEP);
      const vecs = await this.embedder.embed(
        part.map((c) => c.text),
        'passage',
      );
      part.forEach((chunk, j) => items.push({ chunk, vector: vecs[j]! }));
      onProgress?.(Math.min(i + STEP, chunks.length), chunks.length);
    }
    this.setVectors(items);
  }

  get chunkCount() {
    return this.vectors.size;
  }

  /**
   * 精确匹配：每个词都须逐字出现在提问或回答原文（含全部回答版本）中，不分大小写；
   * 英文 / 代码按整词匹配（git 不匹配 GitHub），链接与图片地址不参与（页面上看不到）；
   * 会话标题只参与排序，不单独构成命中。逐条扫描内存中的原文，不依赖分词。
   */
  searchExact(q: string, limit = 20): SearchHit[] {
    const terms = parseExactTerms(q).map(norm);
    if (!terms.length) return [];
    const hits: SearchHit[] = [];
    for (const doc of this.docs.values()) {
      const t = this.exactText.get(doc.id);
      if (!t) continue;
      const { title, question, raw: answer } = t;
      let score = 0;
      let all = true;
      for (const t of terms) {
        const inBody = countOf(question, t) * 5 + Math.min(countOf(answer, t), 10);
        const s = inBody ? inBody + countOf(title, t) * 3 : 0;
        if (!s) {
          all = false;
          break;
        }
        score += s;
      }
      if (all) hits.push({ doc, score });
    }
    return hits.sort((a, b) => b.score - a.score || b.doc.created_at - a.doc.created_at).slice(0, limit);
  }

  async search(q: string, mode: SearchMode = 'hybrid', limit = 20): Promise<SearchHit[]> {
    const query = q.trim();
    if (!query) return [];
    if (mode === 'exact') return this.searchExact(query, limit);
    const useVec = mode !== 'fulltext' && !!this.embedder && this.vectors.size > 0;
    const ft = mode !== 'semantic' || !useVec ? await this.fulltext.search(query, 100) : [];
    const vec = useVec ? this.vectors.search((await this.embedder!.embed([query], 'query'))[0]!, 100) : [];
    const ranked =
      !useVec
        ? ft
        : mode === 'semantic'
          ? vec
          : rrf([
              { ids: ft.map((x) => x.id), weight: this.weights.fulltext },
              { ids: vec.map((x) => x.id), weight: this.weights.semantic },
            ]);
    return ranked
      .slice(0, limit)
      .map((r) => ({ doc: this.docs.get(r.id)!, score: r.score }))
      .filter((h) => h.doc);
  }
}
