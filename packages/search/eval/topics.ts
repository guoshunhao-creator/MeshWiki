/**
 * 主题 / 领域校准（会话级）：用真实知识库跑多组参数，列出每个主题包含的会话，帮助确定阈值与门槛。
 * 运行：pnpm --filter @meshwiki/search exec tsx eval/topics.ts "0.88,0.9,0.92" "5,3" "0.9,0.93" "3,2"
 *        参数：主题阈值、主题最少会话数、领域阈值、领域最少主题数（均可多个，逗号分隔）
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { KnowledgeBackup } from '@meshwiki/schema';
import { buildDocs, centerVectors, centroid, chunkDoc, createEmbedder, formGroups, sourceItems } from '../src';

const list = (s: string | undefined, d: string) => (s ?? d).split(',').map(Number);
const [tThs, tMins, dThs, dMins] = [list(process.argv[2], '0.88,0.9,0.92'), list(process.argv[3], '5,3'), list(process.argv[4], '0.9,0.93'), list(process.argv[5], '3,2')];

const b = JSON.parse(readFileSync(new URL('../fixtures/private/knowledge.json', import.meta.url), 'utf8')) as KnowledgeBackup;
const docs = buildDocs(b.sources, b.units);
const e = createEmbedder({ provider: 'transformers', model: 'Xenova/multilingual-e5-small', dtype: 'q8', cacheDir: join(homedir(), '.cache', 'meshwiki', 'models') });
const chunks = docs.flatMap((d) => chunkDoc(d, e.maxChars));
const cv = await e.embed(
  chunks.map((c) => c.text),
  'passage',
);
const items = sourceItems(
  docs,
  chunks.map((c, i) => ({ doc_id: c.doc_id, vector: cv[i]! })),
);
const title = new Map(b.sources.map((s) => [s.id, s.title]));
// CENTER=1：去中心化后再计算相似度与聚类
const center = !!process.env.CENTER;
if (center) {
  const cv2 = centerVectors(items.map((x) => x.vector));
  items.forEach((x, i) => (x.vector = cv2[i]!));
}

// 会话两两相似度分布
const sims: number[] = [];
for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) sims.push(items[i]!.vector.reduce((s, x, k) => s + x * items[j]!.vector[k]!, 0));
sims.sort((a, b) => b - a);
console.log(`${items.length} 个会话；两两相似度：最高 ${sims[0]?.toFixed(3)}，前 10% ${sims[Math.floor(sims.length * 0.1)]?.toFixed(3)}，中位 ${sims[Math.floor(sims.length / 2)]?.toFixed(3)}`);

for (const tt of tThs)
  for (const tm of tMins) {
    const topics = formGroups(items, { threshold: tt, minSize: tm });
    console.log(`\n== 主题：阈值 ${tt}，至少 ${tm} 个会话 → ${topics.length} 个主题，未归类 ${items.length - new Set(topics.flatMap((t) => t.members)).size}/${items.length}`);
    topics.forEach((t, i) => console.log(`  主题 ${i + 1}「${t.keywords.join(' · ')}」内聚 ${t.cohesion.toFixed(3)}：${t.members.map((m) => title.get(m)?.slice(0, 14)).join('｜')}`));
    if (process.env.SHOW_REST) console.log(`  未归类：${items.filter((x) => !topics.some((t) => t.members.includes(x.id))).map((x) => title.get(x.id)?.slice(0, 12)).join('｜')}`);
    const tItems = topics.map((t, i) => ({ id: String(i + 1), vector: centroid([t.centroid]), text: t.keywords.join(' '), title: t.keywords.join(' ') }));
    for (const dt of dThs)
      for (const dm of dMins) {
        const domains = formGroups(tItems, { threshold: dt, minSize: dm }, { center: !process.env.DOMAIN_RAW });
        console.log(`   领域：阈值 ${dt}，至少 ${dm} 个主题 → ${domains.map((d) => `[主题 ${d.members.join(',')}]`).join(' ') || '无'}`);
      }
  }
