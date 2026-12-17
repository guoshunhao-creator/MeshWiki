/**
 * 聚类校准：计算所有提问两两之间的相似度，列出最相似的若干对与分布，用来确定“同一问题”的阈值。
 * 运行：pnpm --filter @meshwiki/search exec tsx eval/pairs.ts [模式：q=只用提问 / qa=提问+回答开头]
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { KnowledgeBackup } from '@meshwiki/schema';
import { buildDocs, createEmbedder } from '../src';

const mode = process.argv[2] ?? 'q';
const b = JSON.parse(readFileSync(new URL('../fixtures/private/knowledge.json', import.meta.url), 'utf8')) as KnowledgeBackup;
const docs = buildDocs(b.sources, b.units).filter((d) => d.question);
const e = createEmbedder({ provider: 'transformers', model: 'Xenova/multilingual-e5-small', dtype: 'q8', cacheDir: join(homedir(), '.cache', 'meshwiki', 'models') });
const texts = docs.map((d) => (mode === 'qa' ? `${d.question}\n${d.answer.slice(0, 300)}` : d.question));
const v = await e.embed(texts, 'query');
const pairs: Array<[number, number, number]> = [];
for (let i = 0; i < docs.length; i++)
  for (let j = i + 1; j < docs.length; j++) pairs.push([i, j, v[i]!.reduce((s, x, k) => s + x * v[j]![k]!, 0)]);
pairs.sort((a, b) => b[2] - a[2]);
const q = (x: number) => pairs[Math.floor(pairs.length * x)]![2].toFixed(3);
console.log(`${docs.length} 个提问，${pairs.length} 对；相似度分位：最高 ${pairs[0]![2].toFixed(3)}，1% ${q(0.01)}，5% ${q(0.05)}，50% ${q(0.5)}，最低 ${pairs.at(-1)![2].toFixed(3)}\n`);
const short = (s: string) => s.replace(/\s+/g, ' ').slice(0, 34);
for (const [i, j, s] of pairs.slice(0, 25)) {
  const same = docs[i]!.source_id === docs[j]!.source_id ? '同会话' : '跨会话';
  console.log(`${s.toFixed(3)} ${same} | ${short(docs[i]!.question)} ‖ ${short(docs[j]!.question)}`);
}
