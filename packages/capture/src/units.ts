import type { CaptureMethod, CapturedConversation, CapturedUnit, ContentFormat } from '@meshwiki/schema';
import { isVisibleTurn, mdStats } from './analysis';
import type { NConversation, NNode } from './types';

/** 归一化规则版本：规则变化时递增，写入原始数据快照，便于日后重新归一化 */
export const NORMALIZER_VERSION = 'capture@1';

export function detectContentFormat(md: string): ContentFormat {
  return mdStats(md).uiBlocks > 0 ? 'markdown+chatgpt-ui' : 'markdown';
}

/**
 * 把平台节点树转换为“问—答”单元树（M0 设计约束 1）。
 *
 * - 可见的用户节点 → 一个提问单元。
 * - 从提问到下一条提问（或叶子）之间的所有非用户节点 → 一个回答单元：
 *   可见正文段与续写段按顺序拼接；隐藏节点（工具调用、思考等）只记录 ID。
 * - 路径在回答内部分叉（重新生成）时，每条路径各成一个回答单元，形成兄弟分支。
 * - 回答单元的 external_key 取首个正文段的平台 ID（与页面元素上的消息 ID 一致）。
 */
export function toCapturedConversation(
  conv: NConversation,
  meta: { url: string; method: CaptureMethod; complete: boolean },
): CapturedConversation {
  const byId = new Map(conv.nodes.map((n) => [n.id, n]));
  const children = new Map<string | null, NNode[]>();
  for (const n of conv.nodes) {
    const p = n.parentId && byId.has(n.parentId) ? n.parentId : null;
    const list = children.get(p) ?? [];
    list.push(n);
    children.set(p, list);
  }
  for (const list of children.values()) list.sort((a, b) => (a.createTime ?? 0) - (b.createTime ?? 0));
  const kids = (id: string | null) => children.get(id) ?? [];

  const units = new Map<string, CapturedUnit>();
  const nodeToUnit = new Map<string, string>();

  interface Pending {
    segs: NNode[];
    ids: string[];
  }
  const empty: Pending = { segs: [], ids: [] };

  const flush = (p: Pending, parentKey: string | null): string | null => {
    const first = p.segs[0];
    if (!first) return null;
    const key = first.id;
    if (!units.has(key)) {
      const content = p.segs.map((s) => s.contentMd).join('\n\n');
      units.set(key, {
        external_key: key,
        external_ids: [...p.ids],
        parent_external_key: parentKey,
        role: 'assistant',
        content_md: content,
        content_format: detectContentFormat(content),
        model_name: [...p.segs].reverse().find((s) => s.model)?.model ?? null,
        platform_created_at: first.createTime ?? null,
      });
    }
    for (const id of p.ids) nodeToUnit.set(id, key);
    return key;
  };

  // 显式栈代替递归，避免超长会话栈溢出
  const stack: Array<{ node: NNode; parentKey: string | null; pending: Pending }> = kids(null)
    .map((node) => ({ node, parentKey: null, pending: empty }))
    .reverse();
  while (stack.length) {
    const { node: n, parentKey, pending } = stack.pop()!;
    if (n.role === 'user' && !n.hidden) {
      const answerKey = flush(pending, parentKey);
      const myParent = answerKey ?? parentKey;
      if (!units.has(n.id)) {
        units.set(n.id, {
          external_key: n.id,
          external_ids: [n.id],
          parent_external_key: myParent,
          role: 'user',
          content_md: n.contentMd,
          content_format: 'markdown',
          model_name: null,
          platform_created_at: n.createTime ?? null,
        });
      }
      nodeToUnit.set(n.id, n.id);
      for (const c of [...kids(n.id)].reverse()) stack.push({ node: c, parentKey: n.id, pending: empty });
      continue;
    }
    const next: Pending = { segs: [...pending.segs], ids: [...pending.ids, n.id] };
    if (isVisibleTurn(n) || n.continuation) next.segs.push(n);
    const ks = kids(n.id);
    if (!ks.length) {
      flush(next, parentKey);
      continue;
    }
    for (const c of [...ks].reverse()) stack.push({ node: c, parentKey, pending: next });
  }

  // 当前叶子：从平台当前节点向上找到第一个已映射到单元的节点
  let leafKey: string | null = null;
  for (let id = conv.currentLeafId; id && !leafKey; id = byId.get(id)?.parentId ?? null) {
    leafKey = nodeToUnit.get(id) ?? null;
  }

  return {
    platform: conv.platform,
    source_type: 'ai_chat',
    external_id: conv.conversationId,
    title: conv.title,
    source_url: meta.url,
    method: meta.method,
    complete: meta.complete,
    current_leaf_key: leafKey,
    units: [...units.values()],
    normalizer_version: NORMALIZER_VERSION,
  };
}
