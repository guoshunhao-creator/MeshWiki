/** 用真实数据检查回答结果自动判断：列出被判为“已排除 / 有效方案”的回答及触发它的追问 */
import { readFileSync } from 'node:fs';
import type { KnowledgeBackup } from '@meshwiki/schema';
import { pathToLeaf } from '@meshwiki/ui/thread';
import { detectOutcomes } from '../src';

const b = JSON.parse(readFileSync(new URL('../fixtures/private/knowledge.json', import.meta.url), 'utf8')) as KnowledgeBackup;
let n = 0;
for (const s of b.sources) {
  const units = b.units.filter((u) => u.source_id === s.id && u.deleted_at === null);
  const path = pathToLeaf(units, s.current_leaf_unit_id);
  for (const r of detectOutcomes(path)) {
    const i = path.findIndex((u) => u.id === r.unit_id);
    const next = path.slice(i + 1).find((u) => u.role === 'user')!;
    console.log(`${r.outcome === 'excluded_attempt' ? '✗ 已排除' : '★ 有效'} | ${s.title.slice(0, 14)} | 追问：${next.content_md.replace(/\s+/g, ' ').slice(0, 40)}`);
    n++;
  }
}
console.log(`共 ${n} 个回答被自动标记（${b.units.filter((u) => u.role === 'assistant').length} 个回答中）`);
