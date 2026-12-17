/**
 * 倒数排名融合（RRF）：把全文与语义两路结果按名次合并，不依赖两种分数的量纲。
 * score = Σ weight / (k + rank)，k 取常用值 60。
 */
export function rrf(lists: Array<{ ids: string[]; weight?: number }>, k = 60): Array<{ id: string; score: number }> {
  const score = new Map<string, number>();
  for (const { ids, weight = 1 } of lists) {
    ids.forEach((id, i) => score.set(id, (score.get(id) ?? 0) + weight / (k + i + 1)));
  }
  return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([id, s]) => ({ id, score: s }));
}
