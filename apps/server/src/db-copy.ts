import { fileURLToPath } from 'node:url';
import { openDb, redactDbUrl } from './db';
import { copyDatabase } from './dbCopy';

/**
 * 把本机的 PGlite 数据库复制到 PostgreSQL（从个人 / 单机部署换到云端正式数据库）。先停掉服务器再执行：
 *   DATABASE_URL=postgres://user:pass@host:5432/meshwiki pnpm --filter @meshwiki/server db-copy [--from <数据目录>]
 * 数据目录缺省与服务器相同（DATA_DIR，或 apps/server/data）。目标库必须为空。
 * 复制后：把数据目录下的 secret.key（或环境变量 SECRET_KEY）与 media/ 一并带到新服务器，再以同样的 DATABASE_URL 启动。
 */
const args = process.argv.slice(2);
const fromIdx = args.indexOf('--from');
const dataDir = fromIdx >= 0 ? args[fromIdx + 1] : (process.env.DATA_DIR ?? fileURLToPath(new URL('../data', import.meta.url)));
const url = process.env.DATABASE_URL;
if (!url || !dataDir) {
  console.error('用法：DATABASE_URL=postgres://… pnpm --filter @meshwiki/server db-copy [--from <数据目录>]');
  process.exit(1);
}
console.log(`从 PGlite（${dataDir}）复制到 ${redactDbUrl(url)}`);
const source = await openDb(dataDir);
try {
  const r = await copyDatabase(source, url);
  console.log(`完成：${r.tables} 张表，${r.rows} 行。`);
  console.log('接下来：把数据目录下的 secret.key 与 media/ 复制到新服务器，并以同样的 DATABASE_URL 启动。');
} catch (e) {
  console.error('复制失败（目标库未改动）：', e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await source.close();
}
