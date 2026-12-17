import { create, insertMultiple, removeMultiple, search, type AnyOrama } from '@orama/orama';
import type { SearchDoc } from './docs';
import { tokenize } from './tokenize';

/**
 * 全文索引（Orama，BM25）：按“问”建索引，提问权重高于回答。
 */
export class FullTextIndex {
  private db: AnyOrama;

  constructor() {
    this.db = create({
      schema: { source_title: 'string', question: 'string', answer: 'string' } as const,
      components: {
        tokenizer: {
          language: 'english',
          normalizationCache: new Map(),
          tokenize: (raw: string) => tokenize(raw),
        },
      },
    });
  }

  async remove(ids: string[]) {
    if (ids.length) await removeMultiple(this.db, ids);
  }

  async add(docs: SearchDoc[]) {
    await insertMultiple(
      this.db,
      docs.map((d) => ({ id: d.id, source_title: d.source_title, question: d.question, answer: d.answer })),
    );
  }

  /** 返回按相关度排序的检索单位 ID */
  async search(q: string, limit = 50): Promise<Array<{ id: string; score: number }>> {
    const r = await search(this.db, {
      term: q,
      properties: ['source_title', 'question', 'answer'],
      boost: { source_title: 1.5, question: 2, answer: 1 },
      limit,
    });
    return r.hits.map((h) => ({ id: String(h.id), score: h.score }));
  }
}
