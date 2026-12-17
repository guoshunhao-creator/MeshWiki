import { describe, expect, it } from 'vitest';
import type { QAUnit } from '@meshwiki/schema';
import { branchPoints, chatTimeRange, chatTimes, deepestLeaf, pathToLeaf, siblingsOf } from '../src/thread';

function unit(id: string, parent: string | null, role: QAUnit['role'], t: number, status: QAUnit['platform_status'] = 'live'): QAUnit {
  return {
    id, workspace_id: 'personal', owner_id: 'local_user', visibility: 'private', created_at: t, updated_at: t, version: 1, deleted_at: null,
    source_id: 's', external_key: id, external_ids: [id], parent_unit_id: parent, role, model_name: null, author: null,
    content_md: id, content_format: 'markdown', content_hash: id, platform_status: status, platform_created_at: t,
    cluster_id: null, attempt_outcome: 'unknown', confidence_status: 'unverified', priority_tier: null,
  };
}

// q1 → a1 → q2 → a2a（旧，已替换）/ a2b（新）；q2' 是对 q2 的编辑分支 → a2c
const units = [
  unit('q1', null, 'user', 1), unit('a1', 'q1', 'assistant', 2),
  unit('q2', 'a1', 'user', 3), unit('a2a', 'q2', 'assistant', 4, 'replaced'), unit('a2b', 'q2', 'assistant', 5),
  unit('q2e', 'a1', 'user', 6), unit('a2c', 'q2e', 'assistant', 7),
];

describe('thread', () => {
  it('从末端回溯得到当前分支', () => {
    expect(pathToLeaf(units, 'a2b').map((u) => u.id)).toEqual(['q1', 'a1', 'q2', 'a2b']);
  });

  it('没有记录末端时，从根向下取最新分支', () => {
    expect(pathToLeaf(units, null).map((u) => u.id)).toEqual(['q1', 'a1', 'q2e', 'a2c']);
  });

  it('同级分支按时间排序；向下优先取平台仍在的最新子单元', () => {
    expect(siblingsOf(units, units[2]!).map((u) => u.id)).toEqual(['q2', 'q2e']);
    expect(siblingsOf(units, units[3]!).map((u) => u.id)).toEqual(['a2a', 'a2b']);
    expect(deepestLeaf(units, 'q2')).toBe('a2b');
    expect(deepestLeaf(units, 'a1')).toBe('a2c');
  });

  it('分支处数：编辑提问、重新生成各算一处；没有分支为 0；已删除的不计', () => {
    expect(branchPoints(units)).toBe(2); // a1 下两个提问；q2 下两个回答
    expect(branchPoints(units.slice(0, 2))).toBe(0);
    expect(branchPoints(units.map((u) => (u.id === 'q2e' ? { ...u, deleted_at: 1 } : u)))).toBe(1);
  });
});

describe('原始对话时间', () => {
  const at = (h: number, m: number) => new Date(2026, 11, 5, h, m).getTime();
  it('回答与提问同一分钟时省略，平台没给时间的不显示', () => {
    const path = [unit('q1', null, 'user', at(9, 5)), unit('a1', 'q1', 'assistant', at(9, 5)), unit('q2', 'a1', 'user', at(9, 5)), unit('a2', 'q2', 'assistant', at(10, 0)), { ...unit('q3', 'a2', 'user', 1), platform_created_at: null }];
    expect([...chatTimes(path)]).toEqual([['q1', '2026-12-05 09:05'], ['q2', '2026-12-05 09:05'], ['a2', '2026-12-05 10:00']]);
    expect(chatTimeRange(path)).toBe('2026-12-05 09:05 – 2026-12-05 10:00');
    expect(chatTimeRange(path.slice(4))).toBeNull();
  });
});
