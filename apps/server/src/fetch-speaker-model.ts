import { createWriteStream, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { defaultSpeakerModel, SPEAKER_MODEL_URL } from './ai/speaker';

/**
 * 下载会议听写“区分发言人”用的声纹模型（3D-Speaker CAM++ 中文，约 28MB）到 ~/.cache/meshwiki/models/speaker
 * （环境变量 MESHWIKI_MODELS 可改目录；参数可指定目标文件）。已存在时跳过。
 * 用法：pnpm --filter @meshwiki/server fetch-speaker-model [目标文件]
 */
const target = process.argv[2] || defaultSpeakerModel();
if (existsSync(target) && statSync(target).size > 1_000_000) {
  console.log(`已存在：${target}`);
  process.exit(0);
}
mkdirSync(dirname(target), { recursive: true });
console.log(`下载 ${SPEAKER_MODEL_URL}\n→ ${target}`);
const res = await fetch(SPEAKER_MODEL_URL, { redirect: 'follow' });
if (!res.ok || !res.body) {
  console.error(`下载失败（${res.status}）`);
  process.exit(1);
}
const tmp = `${target}.part`;
await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), createWriteStream(tmp));
renameSync(tmp, target);
console.log(`完成：${(statSync(target).size / 1e6).toFixed(1)} MB`);
