import { readFileSync } from 'node:fs';
import { loadConfig } from '../../../scripts/config.mjs';
import { createMeetingEngines } from './ai';
import { parseWav } from './ai/speaker';

/**
 * 用配置里的会议听写引擎识别录音文件（16kHz 单声道 WAV 等），打印文字、每句时间和耗时。用于试用新引擎、对比准确度。
 * 用法：pnpm --filter @meshwiki/server try-asr <引擎 id> [--stream] <录音文件> [更多文件…]
 * --stream：按实际说话的速度每 0.2 秒推一帧（模拟实时方式），打印每句从“说完”到出字的秒数（只支持 16kHz 16 位 WAV、支持流式的引擎）。
 */
const args = process.argv.slice(2);
const live = args.includes('--stream');
const [id, ...files] = args.filter((a) => a !== '--stream');
const { engines, note } = createMeetingEngines(loadConfig().ai);
const engine = engines.find((e) => e.id === id);
if (!engine || !files.length) {
  console.log(`用法：pnpm --filter @meshwiki/server try-asr <引擎 id> [--stream] <录音文件…>\n可用的引擎：${engines.map((e) => e.id).join('、') || '无'}\n${note}`);
  process.exit(1);
}
const MIME: Record<string, string> = { wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', webm: 'audio/webm', ogg: 'audio/ogg', aac: 'audio/aac' };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function stream(f: string, audio: Uint8Array) {
  const w = parseWav(audio);
  if (!w || w.sampleRate !== 16000 || !engine!.provider.openStream) return console.log(`\n== ${f}：--stream 需要 16kHz WAV 和支持流式的引擎`);
  const pcm = audio.subarray(44);
  const t0 = Date.now();
  console.log(`\n== ${f}（${(pcm.length / 32000).toFixed(1)} 秒，实时推送）`);
  const st = engine!.provider.openStream({
    sampleRate: 16000,
    onSentence: (p) => {
      const spoken = t0 + p.end * 1000;
      console.log(`  [${p.start.toFixed(2)}–${p.end.toFixed(2)}] 说完后 ${((Date.now() - spoken) / 1000).toFixed(1)} 秒出字：${p.text}`);
    },
    onError: (e) => console.log(`  出错：${e.message}`),
  });
  for (let o = 0; o < pcm.length; o += 6400) {
    st.push(pcm.subarray(o, Math.min(pcm.length, o + 6400)));
    const due = t0 + ((o + 6400) / 32000) * 1000;
    await sleep(Math.max(0, due - Date.now()));
  }
  // 说完后再送 1.5 秒静音（和前端一样），让服务端定稿最后一句
  for (let i = 0; i < 8; i++) st.push(new Uint8Array(6400)), await sleep(200);
  await st.finish();
  console.log(`  结束，共 ${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
}

for (const f of files) {
  const audio = new Uint8Array(readFileSync(f));
  if (live) {
    await stream(f, audio);
    continue;
  }
  const mime = MIME[f.split('.').pop()!.toLowerCase()] ?? 'audio/wav';
  const seconds = mime === 'audio/wav' ? Math.max(0, audio.length - 44) / 32000 : 0;
  const t0 = Date.now();
  try {
    if (engine.provider.transcribeTimed) {
      const r = await engine.provider.transcribeTimed(audio, mime, { seconds });
      console.log(`\n== ${f}（${seconds.toFixed(1)} 秒，耗时 ${((Date.now() - t0) / 1000).toFixed(1)} 秒）\n${r.text}`);
      for (const p of r.parts) console.log(`  [${p.start.toFixed(2)}–${p.end.toFixed(2)}] ${p.text}${p.words ? `（${p.words.length} 个词有时间）` : ''}`);
    } else {
      const text = await engine.provider.transcribe(audio, mime, { seconds });
      console.log(`\n== ${f}（耗时 ${((Date.now() - t0) / 1000).toFixed(1)} 秒）\n${text}`);
    }
  } catch (e) {
    console.log(`\n== ${f}：失败 ${e instanceof Error ? e.message : e}`);
  }
}
