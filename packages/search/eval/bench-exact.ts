/**
 * 精确搜索速度测试：把真实知识库复制 N 份，测逐条扫描的耗时。
 * 运行：pnpm --filter @meshwiki/search exec tsx eval/bench-exact.ts [倍数，默认 100]
 */
import { readFileSync } from 'node:fs';
import type { KnowledgeBackup } from '@meshwiki/schema';
import { SearchEngine } from '../src';

const n = Number(process.argv[2] ?? 100);
const b = JSON.parse(readFileSync(new URL('../fixtures/private/knowledge.json', import.meta.url), 'utf8')) as KnowledgeBackup;
const sources = Array.from({ length: n }, (_, i) => b.sources.map((s) => ({ ...s, id: `${s.id}-${i}` }))).flat();
const units = Array.from({ length: n }, (_, i) =>
  b.units.map((u) => ({ ...u, id: `${u.id}-${i}`, source_id: `${u.source_id}-${i}`, parent_unit_id: u.parent_unit_id ? `${u.parent_unit_id}-${i}` : null })),
).flat();
const chars = units.reduce((s, u) => s + u.content_md.length, 0);
const e = new SearchEngine();
let t = performance.now();
await e.build(sources, units);
console.log(`${sources.length} 个来源，${units.length} 个单元，${(chars / 10000).toFixed(0)} 万字；建全文索引 ${((performance.now() - t) / 1000).toFixed(1)}s`);
// 增量更新：只改 1 条后重新 setDocs，应远快于首次建索引
{
  const { buildDocs } = await import('../src');
  const docs = buildDocs(sources, units);
  docs[0] = { ...docs[0]!, answer: docs[0]!.answer + ' 追加内容' };
  t = performance.now();
  await e.setDocs(docs);
  console.log(`增量更新（1 条变化）：${(performance.now() - t).toFixed(0)} ms`);
}
for (const q of ['TIME_WAIT', 'git log --oneline', '"set -g mouse on"', '不存在的一句话xyz']) {
  t = performance.now();
  const r = await e.search(q, 'exact', 30);
  console.log(`精确「${q}」：${r.length} 条，${(performance.now() - t).toFixed(1)} ms`);
}
