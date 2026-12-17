import type { NConversation, NNode } from '../types';

const ROOT_PARENT = '00000000-0000-4000-8000-000000000000';

/**
 * Claude 会话 JSON（网页接口 tree=True 与官方导出 conversations.json 每项近似）：
 * { uuid, name, model, current_leaf_message_uuid, chat_messages: [{ uuid, parent_message_uuid, sender, text, content: [...] }] }
 * 注：接口为非公开接口，字段以 M0 实测为准。官方导出可能缺 parent_message_uuid。
 */
export function normalizeClaude(raw: any, fallbackId = ''): NConversation {
  const warnings: string[] = [];
  const msgs: any[] = raw?.chat_messages ?? [];
  const hasParents = msgs.some((m) => m?.parent_message_uuid);
  if (msgs.length && !hasParents) warnings.push('no parent_message_uuid: 按顺序线性串联，分支信息缺失');
  const nodes: NNode[] = msgs.map((m, i) => {
    const contentTypes: string[] = [];
    let md = '';
    if (Array.isArray(m.content) && m.content.length) {
      const parts: string[] = [];
      for (const b of m.content) {
        contentTypes.push(b?.type ?? 'unknown');
        if (b?.type === 'text' && typeof b.text === 'string') parts.push(b.text);
        // thinking / tool_use / tool_result 等暂不并入正文，只记录类型
      }
      md = parts.join('\n\n');
    } else {
      contentTypes.push('text(legacy)');
      md = m.text ?? '';
    }
    let parentId: string | null = m.parent_message_uuid ?? null;
    if (parentId === ROOT_PARENT) parentId = null;
    if (!hasParents) parentId = i > 0 ? msgs[i - 1].uuid : null;
    return {
      id: m.uuid,
      parentId,
      role: m.sender === 'human' ? 'user' : m.sender === 'assistant' ? 'assistant' : 'system',
      contentMd: md,
      model: m.sender === 'assistant' ? raw?.model : undefined,
      createTime: m.created_at ? Date.parse(m.created_at) : undefined,
      contentTypes,
    };
  });
  return {
    platform: 'claude',
    conversationId: raw?.uuid ?? fallbackId,
    title: raw?.name ?? '',
    currentLeafId: raw?.current_leaf_message_uuid ?? null,
    nodes,
    warnings,
  };
}
