import type { NConversation, NNode } from '../types';

/**
 * Gemini 网页端通过 Google 内部的 batchexecute RPC 读取会话（无字段名的嵌套数组）。
 * 本文件只做纯解析；网络请求见 adapters/gemini.ts。
 */

/** 解析 batchexecute 响应：")]}'" 前缀 + 分块 JSON，取 wrb.fr 条目中的 payload 字符串 */
export function parseBatchExecute(text: string, rpcid: string): { payload: unknown; errorCode?: unknown } {
  for (const line of text.split('\n')) {
    if (!line.startsWith('[')) continue;
    let arr: any;
    try {
      arr = JSON.parse(line);
    } catch {
      continue;
    }
    for (const e of Array.isArray(arr) ? arr : []) {
      if (Array.isArray(e) && e[0] === 'wrb.fr' && e[1] === rpcid) {
        if (typeof e[2] === 'string') return { payload: JSON.parse(e[2]) };
        return { payload: null, errorCode: e[5] ?? e };
      }
    }
  }
  return { payload: null, errorCode: 'no wrb.fr entry' };
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** 翻页上限：防止平台返回异常标记时无限请求 */
const MAX_PAGES = 200;

/**
 * 从第一页（最近的若干轮）开始逐页往前取，直到取到对话的第一轮。
 * - payload[1] 是下一页（更早）的翻页标记，没有更多时为 null。
 * - 是否取全看最早一轮的父节点指针：首轮为 null；仍指向没取到的轮次说明前面还有内容。
 * - 没有翻页标记但前面还有内容时，加大每页轮数再试一次。
 * 中途失败不丢弃已取到的内容，返回 complete = false，由入库层按“不完整”处理。
 */
export async function collectGeminiTurns(
  first: unknown,
  fetchPage: (cursor: string | null, size?: number) => Promise<unknown>,
): Promise<{ payload: unknown; complete: boolean; pages: number; warnings: string[] }> {
  const head: any[] = Array.isArray(first) ? first : [];
  if (!Array.isArray(head[0])) return { payload: first, complete: true, pages: 1, warnings: [] };

  const turns: any[] = [];
  const rids = new Set<string>();
  /** 合并一页，返回新增轮数 */
  const add = (payload: any): number => {
    let n = 0;
    for (const t of Array.isArray(payload?.[0]) ? payload[0] : []) {
      const rid = str(t?.[0]?.[1]);
      if (rid && rids.has(rid)) continue;
      if (rid) rids.add(rid);
      turns.push(t);
      n++;
    }
    return n;
  };
  const reachedStart = () => {
    const timed = turns.every((t) => typeof t?.[4]?.[0] === 'number');
    const oldest = timed ? turns.reduce((a, b) => (b[4][0] <= a[4][0] ? b : a), turns[0]) : turns.at(-1);
    const parentRid = str(oldest?.[1]?.[1]);
    return !oldest?.[1] || (!!parentRid && rids.has(parentRid));
  };

  add(head);
  const warnings: string[] = [];
  let pages = 1;
  let cursor = str(head[1]) || null;
  let failed = false;
  try {
    const used = new Set<string>();
    while (cursor && !used.has(cursor) && pages < MAX_PAGES) {
      used.add(cursor);
      const page = (await fetchPage(cursor)) as any;
      pages++;
      if (!add(page)) break;
      cursor = str(page?.[1]) || null;
    }
    if (pages === 1 && !reachedStart()) {
      add(await fetchPage(null, 1000));
      pages++;
    }
  } catch (e) {
    failed = true;
    warnings.push(`读取更早的内容失败：${e instanceof Error ? e.message : String(e)}`);
  }
  const complete = !failed && reachedStart();
  if (!complete) warnings.push(`对话未取全：已取 ${turns.length} 轮，前面还有更早的内容`);
  return { payload: [turns, ...head.slice(1)], complete, pages, warnings };
}

/**
 * 结构（2026-12-02 实测确认）：payload[0] = 轮次数组（新→旧，长对话只含一页，见 collectGeminiTurns）；每轮 t：
 *   t[0] = [cid, 本轮 rid]
 *   t[1] = [cid, 上一轮 rid, 上一轮选中的 rcid] —— 父节点指针（首轮为 null）
 *   t[2][0][0] = 用户提问
 *   t[3][0] = 候选回答数组，每项 c[0] = rcid、c[1][0] = Markdown 文本；t[3][3] = 选中的 rcid
 *   t[4] = [秒, 纳秒]
 * 注意：Gemini 的“重新生成”会用新的 rid 替换整轮，旧轮次不再返回，只能靠本地留存。
 */
export function normalizeGemini(payload: any, cid: string, title = ''): NConversation {
  const warnings: string[] = [];
  const turns: any[] = Array.isArray(payload?.[0]) ? payload[0] : [];
  if (!turns.length) warnings.push('payload[0] 不是轮次数组：结构与推测不符');
  const withTime = turns.map((t, i) => ({ t, i, ts: typeof t?.[4]?.[0] === 'number' ? t[4][0] : null }));
  // 有时间戳则按时间升序，否则假设接口按“新→旧”返回
  const ordered = withTime.every((x) => x.ts !== null) ? withTime.sort((a, b) => a.ts! - b.ts!) : withTime.reverse();

  const nodes: NNode[] = [];
  let prevLeaf: string | null = null;
  ordered.forEach(({ t, ts }, k) => {
    try {
      const rid = str(t?.[0]?.[1]) ?? `turn-${k}`;
      const chosen = str(t?.[3]?.[3]);
      // 优先用父节点指针；缺失时退回按时间顺序串联
      const parentRc = str(t?.[1]?.[2]);
      if (t?.[1] && !parentRc) warnings.push(`turn ${k}: t[1] 存在但缺少父回答 ID`);
      const parentId = t?.[1] ? (parentRc ?? prevLeaf) : null;
      const question = str(t?.[2]?.[0]?.[0]);
      if (question === undefined) warnings.push(`turn ${k}: 未找到用户提问 t[2][0][0]`);
      const uid = `${rid}:q`;
      nodes.push({ id: uid, parentId, role: 'user', contentMd: question ?? '', createTime: ts ? ts * 1000 : undefined, contentTypes: ['text'] });
      const cands: any[] = Array.isArray(t?.[3]?.[0]) ? t[3][0] : [];
      if (!cands.length) warnings.push(`turn ${k}: 未找到候选回答 t[3][0]`);
      let leaf: string | null = null;
      for (const c of cands) {
        const id = str(c?.[0]) ?? `${rid}:a${nodes.length}`;
        const text = str(c?.[1]?.[0]);
        if (text === undefined) warnings.push(`turn ${k}: 候选 ${id} 未找到文本 c[1][0]`);
        nodes.push({ id, parentId: uid, role: 'assistant', contentMd: text ?? '', createTime: ts ? ts * 1000 : undefined, contentTypes: ['text', `candidates:${cands.length}`] });
        if (!leaf || id === chosen) leaf = id;
      }
      prevLeaf = leaf ?? uid;
    } catch (e) {
      warnings.push(`turn ${k}: ${e}`);
    }
  });
  return { platform: 'gemini', conversationId: cid, title, currentLeafId: prevLeaf, nodes, warnings };
}
