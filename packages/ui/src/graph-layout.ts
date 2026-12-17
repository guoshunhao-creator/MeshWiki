/**
 * 领域图布局（力导向，Fruchterman–Reingold 简化版）。纯函数，节点数几百以内足够快。
 * 稳定性：初始位置由节点 ID 的哈希决定，同样的数据每次布局结果相同，刷新后节点不会乱跳。
 */
export interface GraphNode {
  id: string;
  /** 节点大小（半径） */
  r: number;
}
export interface GraphEdge {
  from: string;
  to: string;
  /** 边越强，两端越近 */
  weight?: number;
}
export interface Positioned {
  x: number;
  y: number;
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h;
}

export function layoutGraph(inputNodes: GraphNode[], inputEdges: GraphEdge[], opts: { width?: number; height?: number; iterations?: number } = {}): Map<string, Positioned> {
  const W = opts.width ?? 1000;
  const H = opts.height ?? 700;
  const iters = opts.iterations ?? 300;
  // 按 ID 排序后再计算：浮点累加顺序固定，输入顺序不同也得到同样的布局
  const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const nodes = [...inputNodes].sort((a, b) => byId(a.id, b.id));
  const edges = [...inputEdges].sort((a, b) => byId(a.from, b.from) || byId(a.to, b.to));
  const n = nodes.length;
  const pos = new Map<string, Positioned>();
  if (!n) return pos;
  const index = new Map(nodes.map((nd, i) => [nd.id, i]));
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  nodes.forEach((nd, i) => {
    const h = hash(nd.id);
    xs[i] = ((h & 0xffff) / 0xffff - 0.5) * W;
    ys[i] = ((h >>> 16) / 0xffff - 0.5) * H;
  });
  const k = Math.sqrt((W * H) / n) * 0.6; // 理想间距
  const es = edges.flatMap((e) => {
    const a = index.get(e.from);
    const b = index.get(e.to);
    return a === undefined || b === undefined || a === b ? [] : [{ a, b, w: e.weight ?? 1 }];
  });
  let temp = Math.max(W, H) / 10;
  const dx = new Float64Array(n);
  const dy = new Float64Array(n);
  for (let it = 0; it < iters; it++) {
    dx.fill(0);
    dy.fill(0);
    // 斥力（含节点大小，避免重叠）
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++) {
        let ddx = xs[i]! - xs[j]!;
        let ddy = ys[i]! - ys[j]!;
        let d2 = ddx * ddx + ddy * ddy;
        if (d2 < 0.01) {
          ddx = 0.1;
          ddy = 0.1;
          d2 = 0.02;
        }
        const d = Math.sqrt(d2);
        const minD = nodes[i]!.r + nodes[j]!.r + 6;
        const f = (k * k) / d + (d < minD ? (minD - d) * 4 : 0);
        dx[i]! += (ddx / d) * f;
        dy[i]! += (ddy / d) * f;
        dx[j]! -= (ddx / d) * f;
        dy[j]! -= (ddy / d) * f;
      }
    // 引力
    for (const { a, b, w } of es) {
      const ddx = xs[a]! - xs[b]!;
      const ddy = ys[a]! - ys[b]!;
      const d = Math.sqrt(ddx * ddx + ddy * ddy) || 0.01;
      const f = ((d * d) / k) * w;
      dx[a]! -= (ddx / d) * f;
      dy[a]! -= (ddy / d) * f;
      dx[b]! += (ddx / d) * f;
      dy[b]! += (ddy / d) * f;
    }
    // 轻微向心力，让不相连的部分不至于飘得太远
    for (let i = 0; i < n; i++) {
      dx[i]! -= xs[i]! * 0.01 * k * 0.05;
      dy[i]! -= ys[i]! * 0.01 * k * 0.05;
      const d = Math.sqrt(dx[i]! * dx[i]! + dy[i]! * dy[i]!) || 1;
      const step = Math.min(d, temp);
      xs[i]! += (dx[i]! / d) * step;
      ys[i]! += (dy[i]! / d) * step;
    }
    temp *= 0.985;
  }
  nodes.forEach((nd, i) => pos.set(nd.id, { x: xs[i]!, y: ys[i]! }));
  return pos;
}
