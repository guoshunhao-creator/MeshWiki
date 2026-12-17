import type { Context, Hono } from 'hono';
import { isAvatarPreset } from '@meshwiki/schema';
import { authOf, type CloudCtx } from '../cloud';
import type { Db } from '../db';

/**
 * 开源版的 MeshChat 替身（scripts/export-public.sh 导出时复制为 src/chat/index.ts，替换整个 chat/ 目录）。
 * MeshChat 为非开源模块：/chat 显示说明页，/v1/chat/* 返回 501；导出的名字与 chat/index.ts 相同，app.ts 不用改。
 * 私有仓库里这个文件也参加类型检查，保证与 app.ts 的用法一致。
 */
export const CHAT_MODULE = false;

export const CHAT_UNAVAILABLE = 'MeshChat 为非开源模块，开源版不提供';

/** 实时连接统计（运行监控用）：开源版没有群聊连接 */
export class ChatHub {
  totals() {
    return { connections: 0, groups: 0, streaming: 0 };
  }
}

/** 区分发言人的阈值（会议听写用，属于 MeshChat） */
export function speakerTuning(_db: Db, fixed?: number | null) {
  return {
    async threshold() {
      return typeof fixed === 'number' ? fixed : 0.5;
    },
    async status(): Promise<null> {
      return null;
    },
    async reset() {},
  };
}
export type SpeakerTuning = ReturnType<typeof speakerTuning>;

export type ChatCtx = CloudCtx & { onAiMention?: (...args: never[]) => void };

const PAGE = `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>MeshChat</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font:15px/1.7 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:#f4f4f5;color:#27272a}
main{max-width:30rem;margin:1.5rem;padding:2rem;border-radius:1rem;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.08)}
h1{margin:0 0 .75rem;font-size:1.3rem}p{margin:.5rem 0}.en{color:#71717a;font-size:.9em}a{color:#0284c7}
@media (prefers-color-scheme:dark){body{background:#09090b;color:#e4e4e7}main{background:#18181b}.en{color:#a1a1aa}a{color:#38bdf8}}
</style></head><body><main>
<h1>MeshChat 为非开源模块</h1>
<p>MeshChat（多人 AI 群聊）不包含在 MeshWiki 开源版中。MeshWiki 的知识采集、整理、检索、分享与团队工作区都可以正常使用。</p>
<p class="en">MeshChat (multi-user AI group chat) is not part of the open-source edition. Everything in MeshWiki works as usual.</p>
<p><a href="/">返回首页 / Home</a> · <a href="/app">我的知识空间 / My knowledge space</a></p>
</main></body></html>`;

/** 开源版：注册 MeshChat 的说明页与接口占位；个人头像只保留预设（上传头像依赖 MeshChat 的图片处理） */
export function mountChat(app: Hono, d: { cloud: CloudCtx } & Record<string, unknown>) {
  const { db, now } = d.cloud;
  const page = (c: Context) => {
    c.header('X-Robots-Tag', 'noindex, nofollow');
    c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    c.header('Cache-Control', 'no-cache');
    return c.html(PAGE);
  };
  app.get('/chat', page);
  app.get('/chat/*', page);
  app.all('/v1/chat/*', (c) => c.json({ error: CHAT_UNAVAILABLE }, 501));

  app.post('/v1/me/avatar', (c) => c.json({ error: '服务器暂时不能处理图片，请先选择预设头像' }, 503));
  app.put('/v1/me/avatar', async (c) => {
    const a = await authOf(db, now(), c, true);
    if (!a) return c.json({ error: '请先登录' }, 401);
    const body = await d.cloud.readJson(c);
    if (body instanceof Response) return body;
    const key = body.json.avatar;
    if (key !== null && (typeof key !== 'string' || !isAvatarPreset(key))) return c.json({ error: '请选择有效的头像' }, 400);
    await db.query(`UPDATE accounts SET avatar = $1 WHERE id = $2`, [key, a.account_id]);
    return c.json({ avatar: key });
  });
  app.get('/v1/avatars/:key', (c) => c.json({ error: '头像不存在' }, 404));
}
