import { describe, expect, it } from 'vitest';
import { layoutGraph } from '../src/graph-layout';

describe('领域图布局', () => {
  const nodes = [
    { id: 't1', r: 12 },
    { id: 'c1', r: 5 },
    { id: 'c2', r: 5 },
    { id: 't2', r: 12 },
    { id: 'c3', r: 5 },
    { id: 'c4', r: 5 },
  ];
  const edges = [
    { from: 't1', to: 'c1' },
    { from: 't1', to: 'c2' },
    { from: 't2', to: 'c3' },
    { from: 't2', to: 'c4' },
  ];
  const dist = (p: Map<string, { x: number; y: number }>, a: string, b: string) => Math.hypot(p.get(a)!.x - p.get(b)!.x, p.get(a)!.y - p.get(b)!.y);

  it('同一主题的会话靠近，不同主题分开；节点不重叠', () => {
    const p = layoutGraph(nodes, edges);
    expect(dist(p, 'c1', 'c2')).toBeLessThan(dist(p, 'c1', 'c3'));
    expect(dist(p, 't1', 'c1')).toBeLessThan(dist(p, 't1', 't2'));
    for (const a of nodes) for (const b of nodes) if (a.id < b.id) expect(dist(p, a.id, b.id)).toBeGreaterThan(a.r + b.r);
  });

  it('同样的数据，布局结果相同（稳定）', () => {
    const p1 = layoutGraph(nodes, edges);
    const p2 = layoutGraph([...nodes].reverse(), edges);
    for (const nd of nodes) {
      expect(p2.get(nd.id)).toEqual(p1.get(nd.id));
    }
  });
});
