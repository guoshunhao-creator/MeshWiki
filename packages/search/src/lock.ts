import type { Embedder } from './embed';

/**
 * 串行化向量计算：同一模型会话不能并发推理。
 * 建索引按小批调用，查询在两批之间插队执行，界面查询不必等整个索引建完。
 */
export function serialEmbedder(e: Embedder): Embedder {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    id: e.id,
    maxChars: e.maxChars,
    embed(texts, kind) {
      const run = tail.then(() => e.embed(texts, kind));
      tail = run.catch(() => {});
      return run;
    },
    dispose: e.dispose?.bind(e),
  };
}
