import type { Chunk } from './docs';

/**
 * 向量检索：内存中逐个计算点积（向量已归一化，即余弦相似度）。
 * 个人知识库规模（几千到几万段）下足够快；更大规模时再换近似索引（HNSW）。
 */
export class VectorIndex {
  private chunks: Chunk[] = [];
  private vectors: Float32Array[] = [];

  add(chunks: Chunk[], vectors: Float32Array[]) {
    if (chunks.length !== vectors.length) throw new Error('段落与向量数量不一致');
    this.chunks.push(...chunks);
    this.vectors.push(...vectors);
  }

  get size() {
    return this.chunks.length;
  }

  /** 返回按相似度排序的检索单位（每个单位取最相似的一段） */
  search(q: Float32Array, limit = 50): Array<{ id: string; score: number }> {
    const best = new Map<string, number>();
    for (let i = 0; i < this.vectors.length; i++) {
      const v = this.vectors[i]!;
      let s = 0;
      for (let j = 0; j < v.length; j++) s += v[j]! * q[j]!;
      const id = this.chunks[i]!.doc_id;
      if (s > (best.get(id) ?? -Infinity)) best.set(id, s);
    }
    return [...best.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([id, score]) => ({ id, score }));
  }
}
