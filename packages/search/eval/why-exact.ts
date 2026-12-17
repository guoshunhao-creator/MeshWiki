/** 诊断：精确搜索每条结果的命中位置（标题 / 提问 / 当前回答 / 其他回答版本或未渲染的原文） */
import { readFileSync } from 'node:fs';
import type { KnowledgeBackup } from '@meshwiki/schema';
import { SearchEngine } from '../src';

const b = JSON.parse(readFileSync(new URL('../fixtures/private/knowledge.json', import.meta.url), 'utf8')) as KnowledgeBackup;
const e = new SearchEngine();
await e.build(b.sources, b.units);
for (const q of process.argv.slice(2)) {
  const t = q.toLowerCase();
  const hits = await e.search(q, 'exact', 30);
  console.log(`\n「${q}」${hits.length} 条`);
  for (const { doc } of hits) {
    const where = [
      doc.source_title.toLowerCase().includes(t) && '标题',
      doc.question.toLowerCase().includes(t) && '提问',
      doc.answer.toLowerCase().includes(t) && '当前回答',
    ].filter(Boolean);
    console.log(`  ${where.length ? where.join('+') : '仅原文（其他回答版本 / 未渲染部分）'} | ${doc.source_title.slice(0, 16)} | ${doc.question.slice(0, 30)}`);
  }
}
