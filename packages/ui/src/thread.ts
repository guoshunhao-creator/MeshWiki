import type { QAUnit } from '@meshwiki/schema';

/** 会话树的纯函数工具：当前分支、同级分支、切换分支 */

const time = (u: QAUnit) => u.platform_created_at ?? u.created_at;

/** parent_unit_id → 子单元（按时间排序） */
export function childrenOf(units: QAUnit[]): Map<string | null, QAUnit[]> {
  const m = new Map<string | null, QAUnit[]>();
  for (const u of units) m.set(u.parent_unit_id, [...(m.get(u.parent_unit_id) ?? []), u]);
  for (const list of m.values()) list.sort((a, b) => time(a) - time(b));
  return m;
}

/** 从某个单元一路向下，每层取最新的子单元（优先平台仍在的），返回末端单元 */
export function deepestLeaf(units: QAUnit[], fromId: string): string {
  const kids = childrenOf(units);
  let cur = fromId;
  const seen = new Set<string>();
  for (;;) {
    seen.add(cur);
    const list = (kids.get(cur) ?? []).filter((u) => !seen.has(u.id));
    if (!list.length) return cur;
    const live = list.filter((u) => u.platform_status === 'live');
    cur = (live.length ? live : list).at(-1)!.id;
  }
}

/** 从末端单元回溯到根，得到当前分支（根在前） */
export function pathToLeaf(units: QAUnit[], leafId: string | null): QAUnit[] {
  const byId = new Map(units.map((u) => [u.id, u]));
  let leaf = leafId ? byId.get(leafId) : undefined;
  if (!leaf) {
    // 没有记录当前末端：从最早的根节点向下取最新分支
    const roots = units.filter((u) => !u.parent_unit_id || !byId.has(u.parent_unit_id)).sort((a, b) => time(a) - time(b));
    if (!roots[0]) return [];
    leaf = byId.get(deepestLeaf(units, roots[0].id));
  }
  const path: QAUnit[] = [];
  const seen = new Set<string>();
  for (let u = leaf; u && !seen.has(u.id); u = u.parent_unit_id ? byId.get(u.parent_unit_id) : undefined) {
    seen.add(u.id);
    path.unshift(u);
  }
  return path;
}

/** 与某个单元同父、同角色的分支（含自身），按时间排序 */
export function siblingsOf(units: QAUnit[], unit: QAUnit, kids = childrenOf(units)): QAUnit[] {
  return (kids.get(unit.parent_unit_id) ?? []).filter((u) => u.role === unit.role);
}

/** 分支处数：同一位置有多个提问（编辑过提问）或多个回答（重新生成）的地方，各算一处；已删除的不计 */
export function branchPoints(units: QAUnit[]): number {
  const groups = new Map<string, number>();
  for (const u of units) {
    if (u.deleted_at !== null) continue;
    const k = `${u.parent_unit_id ?? ''}|${u.role}`;
    groups.set(k, (groups.get(k) ?? 0) + 1);
  }
  let n = 0;
  for (const c of groups.values()) if (c > 1) n++;
  return n;
}

/** 原始对话时间：本地时区的“2026-12-15 09:05” */
export function chatTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 各条问答要显示的原始对话时间（单元 ID → 文字）。
 * 平台没给时间的不显示（不用采集时间冒充）；与上一条同一分钟的省略（Gemini 的问与答是同一个时间）。
 */
export function chatTimes(path: readonly QAUnit[]): Map<string, string> {
  const out = new Map<string, string>();
  let prev = '';
  for (const u of path) {
    if (u.platform_created_at === null) continue;
    const s = chatTime(u.platform_created_at);
    if (s !== prev || u.role === 'user') out.set(u.id, s);
    prev = s;
  }
  return out;
}

/** 整段对话的起止时间；都没有时间时为 null */
export function chatTimeRange(path: readonly QAUnit[]): string | null {
  const ts = path.flatMap((u) => (u.platform_created_at === null ? [] : [u.platform_created_at]));
  if (!ts.length) return null;
  const [a, b] = [chatTime(ts.reduce((x, y) => Math.min(x, y))), chatTime(ts.reduce((x, y) => Math.max(x, y)))];
  return a === b ? a : `${a} – ${b}`;
}
