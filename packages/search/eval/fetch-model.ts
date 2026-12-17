/**
 * 下载 meshwiki.config.json 中配置的本地向量模型到 ~/.cache/meshwiki/models（扩展构建时打包进去）。
 * 运行：pnpm --filter @meshwiki/search fetch-model
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../../scripts/config.mjs';
import { createEmbedder, resolveSearchConfig } from '../src';

const cfg = resolveSearchConfig(loadConfig().search as Parameters<typeof resolveSearchConfig>[0]);
if (cfg.embedder.provider !== 'transformers') {
  console.log(`当前配置的模型由 ${cfg.embedder.provider} 提供，无需下载`);
} else {
  const cacheDir = process.env.MESHWIKI_MODEL_CACHE ?? join(homedir(), '.cache', 'meshwiki', 'models');
  const e = createEmbedder({ ...cfg.embedder, cacheDir, ...(process.env.HF_ENDPOINT ? { remoteHost: process.env.HF_ENDPOINT } : {}) });
  await e.embed(['测试'], 'query');
  console.log(`模型已就绪：${cfg.embedder.model} → ${cacheDir}`);
}
