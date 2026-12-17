/**
 * 向量模型冒烟测试：确认各模型能加载并给出合理的相似度排序（不需要知识库数据）。
 * 运行：pnpm --filter @meshwiki/search exec tsx eval/smoke.ts
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createEmbedder, type EmbedderConfig } from '../src';

const models = JSON.parse(readFileSync(new URL('./models.json', import.meta.url), 'utf8')) as Array<{ name: string; config: EmbedderConfig }>;
const cacheDir = process.env.MESHWIKI_MODEL_CACHE ?? join(homedir(), '.cache', 'meshwiki', 'models');

const query = '为什么断开连接后端口还被占用一段时间';
const passages = [
  '主动关闭连接的一方会进入 TIME_WAIT 状态，持续 2MSL，期间该端口不能立即复用。',
  'React 中 useReducer 适合管理复杂的状态逻辑。',
  'Python 的 GIL 限制了多线程的 CPU 并行。',
];

for (const m of models) {
  const cfg = m.config.provider === 'transformers' ? { ...m.config, cacheDir } : m.config;
  const e = createEmbedder(cfg);
  const t0 = performance.now();
  try {
    const [q] = await e.embed([query], 'query');
    const t1 = performance.now();
    const ps = await e.embed(passages, 'passage');
    const t2 = performance.now();
    const sims = ps.map((p) => p.reduce((s, x, i) => s + x * q![i]!, 0));
    const ok = sims[0]! > Math.max(sims[1]!, sims[2]!);
    console.log(
      `${m.name}: 维度 ${q!.length}，首次（含加载）${((t1 - t0) / 1000).toFixed(1)}s，3 段 ${(t2 - t1).toFixed(0)}ms，相似度 [${sims.map((s) => s.toFixed(3)).join(', ')}] ${ok ? '✓ 排序正确' : '✗ 排序不对'}`,
    );
  } catch (err) {
    console.log(`${m.name}: 失败 — ${err instanceof Error ? err.message : err}`);
  }
}
