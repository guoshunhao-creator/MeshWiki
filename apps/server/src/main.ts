import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './app';
import { CHAT_MODULE } from './chat';
import { openDb, redactDbUrl } from './db';
import { defaultPresets } from './ai/presets';
import { createAsr, createDiarization, createVoiceAsr, createMeetingEngines, createPlatformModels, createSearch, createTts } from './ai';
import { createMedia } from './ai/media';
import { loadSecret } from './secret';
import { smtpMailer, type SmtpConfig } from '@meshwiki/operat';
import { loadConfig, loadModelPresets } from '../../../scripts/config.mjs';

/**
 * 启动 MeshWiki Server。
 * 配置：项目根目录 meshwiki.config.json 的 server 段（listenHost、port、publicUrl），环境变量优先：
 * PORT（默认 8787）、HOST（默认 127.0.0.1，只允许本机访问；0.0.0.0 允许其他设备访问）、
 * DATA_DIR（数据目录，默认 apps/server/data）、DATABASE_URL（PostgreSQL 连接串，也可写在配置 server.databaseUrl；不设时用 PGlite，数据库存在数据目录）、PUBLIC_URL（分享链接的对外地址）、
 * INSTALL_URL（安装引导跳转地址，如 Chrome 商店页；不设则显示内置测试版说明页）、
 * TRUST_PROXY（按真实访问者 IP 限流：经 Cloudflare Tunnel 对外时设为 cloudflare；经本机 Caddy / Nginx 反向代理时设为 proxy）、
 * BETA_ZIP（测试版扩展安装包路径，设置后安装说明页提供下载）、
 * ADMIN_TOKEN（管理接口令牌，设置后可用 `pnpm --filter @meshwiki/server set-plan` 调整套餐；不设则管理接口关闭）、
 * WEB_DIST（分享页前端构建产物，默认 apps/web/dist；`pnpm serve` 会先构建）、
 * CHAT_DIST（MeshChat 前端构建产物，默认 apps/chat/dist）。
 * 模块开关：meshwiki.config.json 的 modules.chat（默认 true）。
 * 用户自备模型的 API Key 加密保存：密钥为环境变量 SECRET_KEY（64 位十六进制），或数据目录下自动生成的 secret.key（备份数据时一并备份）。
 * MeshChat 大模型：meshwiki.config.json 的 ai.models（平台提供的多个模型，ai.defaultModel 为缺省；密钥可用环境变量 AI_KEY_<ID>）；
 * 旧格式 ai.llm（baseUrl、model）+ 环境变量 LLM_API_KEY（也可用 LLM_BASE_URL、LLM_MODEL 覆盖）仍然支持；
 * 语音识别：ai.asr（baseUrl、model、language）+ ASR_API_KEY（缺省沿用 LLM_API_KEY）。均未配置时用模拟实现。
 */
const cfg = loadConfig().server ?? {};
const port = Number(process.env.PORT ?? cfg.port ?? 8787);
const host = process.env.HOST ?? cfg.listenHost ?? '127.0.0.1';
const dataDir = process.env.DATA_DIR ?? fileURLToPath(new URL('../data', import.meta.url));
const publicUrl = (process.env.PUBLIC_URL ?? cfg.publicUrl ?? `http://localhost:${port}`).replace(/\/$/, '');

const webDist = process.env.WEB_DIST ?? fileURLToPath(new URL('../../web/dist', import.meta.url));
const chatDist = process.env.CHAT_DIST ?? fileURLToPath(new URL('../../chat/dist', import.meta.url));
const modules = { chat: (loadConfig().modules ?? {}).chat !== false };
const ai = createPlatformModels(loadConfig().ai);
const meeting = createMeetingEngines(loadConfig().ai);
// 按住说话：ai.asr.voice 可指定先用哪些会议听写引擎（如免费额度多的 Groq Whisper），ai.asr 兜底
const asr = createVoiceAsr(createAsr(loadConfig().ai), meeting.engines, loadConfig().ai?.asr?.voice);
const tts = createTts(loadConfig().ai);
const search = createSearch(loadConfig().ai);
const media = createMedia(loadConfig().ai);
const diar = await createDiarization(loadConfig().ai, meeting.engines.length > 0);
// 会议听写的 AI 校对（缺省开启，用缺省模型；ai.asr.meeting.polish 可指定模型或关闭）
const polishCfg = loadConfig().ai?.asr?.meeting?.polish;
// 各档套餐的模型组合（meshwiki.models.json；后台“模型组合”可覆盖）
const presets = defaultPresets(loadModelPresets().presets, ai.models, ai.defaultId, polishCfg?.model);
const polishModel = ai.models.find((m) => m.id === polishCfg?.model) ?? ai.models.find((m) => m.id === ai.defaultId);
const polishNote = !meeting.engines.length
  ? ''
  : polishCfg?.enabled === false
    ? 'AI 校对：已关闭'
    : `AI 校对：${polishModel ? `${polishModel.name}（${polishModel.llm.model}）` : '没有可用模型'}${polishCfg?.model && polishModel?.id !== polishCfg.model ? `（模型 ${polishCfg.model} 不可用，改用缺省模型）` : ''}`;

/**
 * 前端构建产物。index.html 按修改时间缓存、变化时自动重新读取：
 * 服务器运行期间重新构建前端（文件名带新的内容哈希，旧文件被删除）后，页面立即引用新文件，不必重启服务器。
 */
function loadDist(dir: string, what: string, build: string) {
  const file = join(dir, 'index.html');
  let cache: { mtime: number; text: string } | null = null;
  const read = () => {
    try {
      const mtime = statSync(file).mtimeMs;
      if (!cache || cache.mtime !== mtime) cache = { mtime, text: readFileSync(file, 'utf8') };
    } catch {
      /* 构建进行中文件可能暂时不存在：沿用上一次的内容 */
    }
    return cache?.text ?? '';
  };
  if (!read()) {
    console.warn(`未找到${what}前端（${dir}）。构建：${build}`);
    return undefined;
  }
  return {
    get template() {
      return read();
    },
    assetsDir: join(dir, 'assets'),
  };
}
const loadWeb = () => loadDist(webDist, '分享页', 'pnpm --filter @meshwiki/web build');

// MeshOperat 平台发信（operat.mail.smtp；密码也可用环境变量 OPERAT_SMTP_PASS）：没配置时没有“平台发信”这一级
const smtpCfg = loadConfig().operat?.mail?.smtp as SmtpConfig | undefined;
const mailer = smtpCfg?.host && smtpCfg.from ? smtpMailer({ ...smtpCfg, pass: process.env.OPERAT_SMTP_PASS ?? smtpCfg.pass }) : null;
const mailNote = mailer ? `平台发信：${smtpCfg!.from}（${smtpCfg!.host}）` : '平台发信：未配置';

const databaseUrl = process.env.DATABASE_URL || cfg.databaseUrl || undefined;
const db = await openDb(dataDir, databaseUrl);
const server = serve({ fetch: createApp({ db, publicUrl, web: loadWeb(), installUrl: process.env.INSTALL_URL || undefined, adminToken: process.env.ADMIN_TOKEN || undefined,
    admins: process.env.ADMIN_EMAILS ? process.env.ADMIN_EMAILS.split(',') : cfg.admins,
    trustProxy: process.env.TRUST_PROXY === 'cloudflare' || process.env.TRUST_PROXY === 'proxy' ? process.env.TRUST_PROXY : undefined,
    betaZip: process.env.BETA_ZIP || undefined,
    modules,
    chatWeb: CHAT_MODULE && modules.chat ? loadDist(chatDist, ' MeshChat ', 'pnpm --filter @meshwiki/chat build') : undefined,
    chatModels: ai,
    secret: loadSecret(join(dataDir, 'secret.key')),
    chatAsr: asr.asr,
    chatTts: tts.engines,
    chatSearch: search.search,
    chatMeeting: meeting.engines,
    chatDiarization: diar.diarization,
    meetingPolish: polishCfg?.enabled === false ? null : { model: polishCfg?.model, timeoutMs: polishCfg?.timeoutMs },
    chatMedia: media.media,
    chatVisionModel: loadConfig().ai?.media?.visionModel,
    modelPresets: presets.presets,
    mediaDir: join(dataDir, 'media'),
    operat: { mailer, mailPerDay: loadConfig().operat?.mail?.perDay },
  }).fetch, port, hostname: host }, () => {
  console.log(`MeshWiki Server 已启动：http://${host}:${port}`);
  console.log(`分享链接地址：${publicUrl}/s/…   数据目录：${dataDir}   数据库：${databaseUrl ? redactDbUrl(databaseUrl) : 'PGlite（数据目录内）'}`);
  if (!CHAT_MODULE) console.log(`MeshChat：非开源模块，开源版不含（${publicUrl}/chat 显示说明）`);
  else if (modules.chat) console.log(`MeshChat：${publicUrl}/chat   ${ai.notes.join('；')}；${asr.note}；${meeting.note}；${diar.note}；${polishNote ? `${polishNote}；` : ''}${tts.note}；${search.note}；${media.note}；${presets.note}；${mailNote}`);
});

async function shutdown() {
  server.close();
  await db.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
