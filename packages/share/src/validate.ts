import { SHARE_SCHEMA, type ShareSnapshot } from '@meshwiki/schema';

/** 服务器端校验上传的快照（不信任客户端）；通过返回规范化后的快照，否则返回错误说明 */
export function validateSnapshot(x: unknown): { ok: true; snapshot: ShareSnapshot } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  if (!x || typeof x !== 'object') return fail('快照必须是对象');
  const s = x as Record<string, unknown>;
  if (s.schema !== SHARE_SCHEMA) return fail(`不支持的快照格式：${String(s.schema)}`);
  if (!isStr(s.title, 1, 200)) return fail('标题长度应为 1–200');
  if (!isStr(s.note_md, 0, 5000)) return fail('说明过长（最多 5000 字）');
  if (!isNum(s.created_at)) return fail('created_at 无效');
  if (!Array.isArray(s.sources) || s.sources.length < 1 || s.sources.length > 20) return fail('来源数量无效');
  for (const src of s.sources as unknown[]) {
    const o = src as Record<string, unknown>;
    if (!o || typeof o !== 'object') return fail('来源格式无效');
    if (!PLATFORMS.has(o.platform as string)) return fail('来源平台无效');
    if (o.source_type !== 'ai_chat' && o.source_type !== 'web_clip') return fail('来源类型无效');
    if (!isStr(o.title, 0, 500)) return fail('来源标题过长');
    if (o.url !== null && !(isStr(o.url, 1, 2000) && /^https?:\/\//i.test(o.url as string))) return fail('来源链接无效');
    if (!isNum(o.captured_at)) return fail('来源时间无效');
  }
  if (!Array.isArray(s.items) || s.items.length < 1 || s.items.length > 1000) return fail('内容条数应为 1–1000');
  for (const it of s.items as unknown[]) {
    const o = it as Record<string, unknown>;
    if (!o || typeof o !== 'object') return fail('内容格式无效');
    if (!ROLES.has(o.role as string)) return fail('内容角色无效');
    if (!isStr(o.content_md, 1, 200_000)) return fail('单条内容为空或过长');
    if (o.content_format !== 'markdown' && o.content_format !== 'markdown+chatgpt-ui') return fail('内容格式标记无效');
    // 旧数据可能没有这两个字段（JSON 中缺失），按 null 处理
    if (o.model_name != null && !isStr(o.model_name, 0, 100)) return fail('模型名无效');
    if (o.author != null && !isStr(o.author, 0, 200)) return fail('作者无效');
    if (!Number.isInteger(o.source_index) || (o.source_index as number) < 0 || (o.source_index as number) >= s.sources.length) return fail('来源下标无效');
  }
  // 只保留已知字段，丢弃客户端附带的其他内容
  const snap = s as unknown as ShareSnapshot;
  return {
    ok: true,
    snapshot: {
      schema: SHARE_SCHEMA,
      title: snap.title,
      note_md: snap.note_md,
      created_at: snap.created_at,
      sources: snap.sources.map(({ platform, source_type, title, url, captured_at }) => ({ platform, source_type, title, url, captured_at })),
      items: snap.items.map(({ role, content_md, content_format, model_name, author, source_index }) => ({
        role,
        content_md,
        content_format,
        model_name: model_name ?? null,
        author: author ?? null,
        source_index,
      })),
    },
  };
}

const PLATFORMS = new Set(['chatgpt', 'claude', 'gemini', 'deepseek', 'github', 'web', 'meshchat']);
const ROLES = new Set(['user', 'assistant', 'web_excerpt', 'system']);
const isStr = (v: unknown, min: number, max: number) => typeof v === 'string' && v.length >= min && v.length <= max;
const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
