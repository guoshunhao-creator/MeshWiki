import type { NConversation, NNode, Role } from '../types';

/**
 * ChatGPT 会话 JSON（网页接口与官方导出 conversations.json 中每一项结构相同）：
 * { title, current_node, mapping: { [id]: { id, parent, children, message: { author.role, content, create_time, metadata } } } }
 * 注：接口为非公开接口，字段以 M0 实测为准。
 */
export function normalizeChatgpt(raw: any, fallbackId = ''): NConversation {
  const warnings: string[] = [];
  const mapping = raw?.mapping ?? {};
  const nodes: NNode[] = [];
  for (const [key, entry] of Object.entries<any>(mapping)) {
    const msg = entry?.message;
    const id = entry?.id ?? key;
    const parentId = entry?.parent ?? null;
    if (!msg) {
      nodes.push({ id, parentId, role: 'system', contentMd: '', contentTypes: ['(root)'], hidden: true });
      continue;
    }
    const c = msg.content ?? {};
    const type: string = c.content_type ?? 'unknown';
    const contentTypes = [type];
    let md = '';
    if (Array.isArray(c.parts)) {
      md = c.parts
        .map((p: unknown) => {
          if (typeof p === 'string') return p;
          const pt = (p as any)?.content_type ?? 'object';
          contentTypes.push(`part:${pt}`);
          return pt === 'image_asset_pointer' ? '[image]' : `[${pt}]`;
        })
        .join('\n');
    } else if (typeof c.text === 'string') {
      md = c.text;
    } else if (typeof c.content === 'string') {
      md = c.content; // reasoning_recap 等
    } else if (Array.isArray(c.thoughts)) {
      md = c.thoughts.map((t: any) => t?.content ?? '').join('\n\n');
    } else if (type !== 'unknown') {
      warnings.push(`unhandled content_type: ${type}`);
    }
    const role = (msg.author?.role ?? 'system') as Role;
    const meta = msg.metadata ?? {};
    // 诊断字段：新版消息格式的 channel / recipient / 隐藏标记，用于弄清哪些节点应展示
    if (msg.channel) contentTypes.push(`channel:${msg.channel}`);
    if (msg.recipient && msg.recipient !== 'all') contentTypes.push(`recipient:${msg.recipient}`);
    if (meta.is_visually_hidden_from_conversation) contentTypes.push('meta:visually_hidden');
    const isContinuation = !!meta.is_visually_hidden_from_conversation && meta.message_type === 'next' && role === 'assistant' && md.trim() !== '';
    if (isContinuation) contentTypes.push('continuation');
    nodes.push({
      id,
      parentId,
      role,
      continuation: isContinuation,
      contentMd: md,
      model: meta.model_slug ?? meta.default_model_slug,
      createTime: msg.create_time ? Math.round(msg.create_time * 1000) : undefined,
      contentTypes,
      hidden:
        (!!meta.is_visually_hidden_from_conversation && !isContinuation) ||
        (msg.recipient && msg.recipient !== 'all') ||
        role === 'system' ||
        role === 'tool' ||
        (role === 'assistant' && type !== 'text' && type !== 'multimodal_text') ||
        (role === 'user' && type === 'user_editable_context'),
    });
  }
  if (!nodes.length) warnings.push('empty mapping');
  return {
    platform: 'chatgpt',
    conversationId: raw?.conversation_id ?? raw?.id ?? fallbackId,
    title: raw?.title ?? '',
    currentLeafId: raw?.current_node ?? null,
    nodes,
    warnings,
  };
}
