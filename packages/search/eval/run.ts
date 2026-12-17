/**
 * 检索评测：比较各向量模型（及纯全文）在真实知识库上的命中率与速度。
 *
 * 数据（含隐私，不入库）：
 *   fixtures/private/knowledge.json  知识库页“导出”得到的文件
 *   fixtures/private/queries.json    [{ "q": "搜索词", "type": "类别", "expect": ["应命中的提问（单元 ID 或其末尾几位）", …] }]
 * 按“一问”计算排名（命中任意一个 expect 即算命中）。
 * 运行（Mac，项目根目录）：
 *   pnpm --filter @meshwiki/search eval                 # 全部模型
 *   pnpm --filter @meshwiki/search eval -- e5-small     # 只跑指定模型
 * 环境变量：HF_ENDPOINT（模型下载镜像，如 https://hf-mirror.com/）、MESHWIKI_MODEL_CACHE（默认 ~/.cache/meshwiki/models）
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { BACKUP_SCHEMA, type KnowledgeBackup } from '@meshwiki/schema';
import { createEmbedder, resolveSearchConfig, SearchEngine, type EmbedderConfig, type SearchMode } from '../src';
import { loadConfig } from '../../../scripts/config.mjs';

const dir = new URL('../fixtures/private/', import.meta.url);
const backup = JSON.parse(readFileSync(new URL('knowledge.json', dir), 'utf8')) as KnowledgeBackup;
if (backup.schema !== BACKUP_SCHEMA) throw new Error('knowledge.json 不是 MeshWiki 导出文件');
const queries = JSON.parse(readFileSync(new URL('queries.json', dir), 'utf8')) as Array<{ q: string; type?: string; expect: string[] }>;
const models = JSON.parse(readFileSync(new URL('./models.json', import.meta.url), 'utf8')) as Array<{ name: string; config: EmbedderConfig }>;

const only = process.argv.slice(2).filter((a) => a !== '--');
const cacheDir = process.env.MESHWIKI_MODEL_CACHE ?? join(homedir(), '.cache', 'meshwiki', 'models');
const remoteHost = process.env.HF_ENDPOINT;
const titleOf = new Map(backup.sources.map((s) => [s.id, s.title]));
// 校验 expect 都能对应到实际单元，避免写错 ID 造成误判
for (const { q, expect } of queries) {
  for (const e of expect) if (!backup.units.some((u) => u.id.endsWith(e))) throw new Error(`查询“${q}”的 expect ${e} 找不到对应单元`);
}

const isHit = (unitIds: string[], expect: string[]) => expect.some((e) => unitIds.some((id) => id.endsWith(e)));

interface Row {
  name: string;
  mode: SearchMode;
  hit1: number;
  hit5: number;
  mrr10: number;
  queryMs: number;
  indexSec?: number;
  chunksPerSec?: number;
  misses: string[];
}

async function evaluate(name: string, engine: SearchEngine, mode: SearchMode): Promise<Row> {
  let hit1 = 0;
  let hit5 = 0;
  let mrr = 0;
  let ms = 0;
  const misses: string[] = [];
  for (const { q, expect } of queries) {
    const t = performance.now();
    const hits = await engine.search(q, mode, 10);
    ms += performance.now() - t;
    const rank = hits.findIndex((h) => isHit(h.doc.unit_ids, expect));
    if (rank === 0) hit1++;
    if (rank >= 0 && rank < 5) hit5++;
    if (rank >= 0) mrr += 1 / (rank + 1);
    if (rank !== 0) misses.push(`[${rank < 0 ? '未进前10' : `第${rank + 1}`}] ${q} → ${hits.slice(0, 2).map((h) => `${titleOf.get(h.doc.source_id)}：${h.doc.question.slice(0, 24)}`).join(' | ')}`);
  }
  const n = queries.length || 1;
  return { name, mode, hit1: hit1 / n, hit5: hit5 / n, mrr10: mrr / n, queryMs: ms / n, misses };
}

// 混合排序权重：meshwiki.config.json 的 search.weights；环境变量 FT_WEIGHT / SEM_WEIGHT 可临时覆盖（调参用）
const cfgWeights = resolveSearchConfig(loadConfig().search as Parameters<typeof resolveSearchConfig>[0]).weights;
const weights = {
  fulltext: process.env.FT_WEIGHT ? Number(process.env.FT_WEIGHT) : cfgWeights.fulltext,
  semantic: process.env.SEM_WEIGHT ? Number(process.env.SEM_WEIGHT) : cfgWeights.semantic,
};

const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
const rows: Row[] = [];
console.log(`知识库：${backup.sources.length} 个来源，${backup.units.length} 个单元；查询 ${queries.length} 条；混合权重 全文 ${weights.fulltext} / 语义 ${weights.semantic}\n`);

// 基准：纯全文
{
  const e = new SearchEngine();
  await e.build(backup.sources, backup.units);
  rows.push(await evaluate('全文（BM25）', e, 'fulltext'));
}

for (const m of models) {
  if (only.length && !only.includes(m.name)) continue;
  const cfg = m.config.provider === 'transformers' ? { ...m.config, cacheDir, ...(remoteHost ? { remoteHost } : {}) } : m.config;
  const embedder = createEmbedder(cfg);
  process.stdout.write(`[${m.name}] 加载模型…`);
  const t0 = performance.now();
  try {
    await embedder.embed(['预热'], 'query');
  } catch (e) {
    console.log(` 失败：${e instanceof Error ? e.message : e}`);
    continue;
  }
  const loadSec = (performance.now() - t0) / 1000;
  process.stdout.write(` ${loadSec.toFixed(1)}s；建索引…`);
  const e = new SearchEngine(embedder, weights);
  const t1 = performance.now();
  await e.build(backup.sources, backup.units, (done, total) => {
    if (done === total || done % 320 === 0) process.stdout.write(` ${done}/${total}`);
  });
  const indexSec = (performance.now() - t1) / 1000;
  console.log(` 完成 ${indexSec.toFixed(1)}s`);
  for (const mode of ['semantic', 'hybrid'] as const) {
    rows.push({ ...(await evaluate(m.name, e, mode)), indexSec, chunksPerSec: e.chunkCount / indexSec });
  }
}

console.log('\n| 模型 | 方式 | 首位命中 | 前5命中 | MRR@10 | 单次查询 | 建索引 | 段/秒 |');
console.log('| :- | :- | -: | -: | -: | -: | -: | -: |');
for (const r of rows) {
  const mode = { fulltext: '全文', semantic: '语义', hybrid: '混合', exact: '精确' }[r.mode];
  console.log(
    `| ${r.name} | ${mode} | ${pct(r.hit1)} | ${pct(r.hit5)} | ${r.mrr10.toFixed(3)} | ${r.queryMs.toFixed(0)} ms | ${r.indexSec ? `${r.indexSec.toFixed(1)} s` : '-'} | ${r.chunksPerSec ? r.chunksPerSec.toFixed(1) : '-'} |`,
  );
}
const out = new URL(`eval-results-${new Date().toISOString().replace(/[:.]/g, '-')}.json`, dir);
writeFileSync(out, JSON.stringify(rows, null, 2));
console.log(`\n未命中首位的明细已写入 ${out.pathname}`);
