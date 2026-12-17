import { useMemo, useRef, useState, type PointerEvent, type WheelEvent } from 'react';
import { t } from '../i18n';
import type { SourceRecord } from '@meshwiki/schema';
import { layoutGraph, type GraphEdge, type GraphNode } from '../graph-layout';
import { PLATFORM_LABEL } from '../labels';
import { useOrg, type OrgSelection } from './Org';

type Kind = 'domain' | 'topic' | 'source';
interface Node extends GraphNode {
  kind: Kind;
  label: string;
  /** 会话的平台（着色） */
  platform?: SourceRecord['platform'];
  unassigned?: boolean;
}

const PLATFORM_FILL: Record<string, string> = {
  chatgpt: '#10a37f',
  gemini: '#4f7df3',
  claude: '#d97757',
  deepseek: '#4d6bfe',
  github: '#52525b',
  web: '#a1a1aa',
};

/**
 * 领域图：领域（橙）→ 主题（青）→ 会话（按平台着色），连线表示归属。
 * 滚轮缩放、拖动平移；点击会话打开，点击主题 / 领域进入其页面。
 */
export function GraphView({ sources, onOpen, onSelect }: { sources: SourceRecord[]; onOpen: (sourceId: string) => void; onSelect: (s: OrgSelection) => void }) {
  const org = useOrg();
  const [showLoose, setShowLoose] = useState(false);
  const [hover, setHover] = useState<string | null>(null);

  const graph = useMemo(() => {
    if (!org) return null;
    const nodes: Node[] = [];
    const edges: GraphEdge[] = [];
    const live = new Set(sources.map((s) => s.id));
    const assigned = org.assigned();
    for (const d of org.s.domains) nodes.push({ id: `d:${d.id}`, kind: 'domain', label: d.name, r: 18 });
    for (const t of org.s.topics) {
      const n = [...org.sourcesOf(t.id)].filter((id) => live.has(id)).length;
      nodes.push({ id: `t:${t.id}`, kind: 'topic', label: t.name, r: 9 + Math.min(9, Math.sqrt(n) * 2.5) });
    }
    for (const s of sources) {
      const un = !assigned.has(s.id);
      if (un && !showLoose) continue;
      nodes.push({ id: `s:${s.id}`, kind: 'source', label: s.title || t('未命名会话'), r: 5, platform: s.platform, unassigned: un });
    }
    const has = new Set(nodes.map((n) => n.id));
    for (const m of org.s.domainMembers) if (m.state === 'in' && has.has(`d:${m.domain_id}`) && has.has(`t:${m.topic_id}`)) edges.push({ from: `d:${m.domain_id}`, to: `t:${m.topic_id}`, weight: 0.6 });
    for (const m of org.s.topicMembers) if (m.state === 'in' && has.has(`t:${m.topic_id}`) && has.has(`s:${m.source_id}`)) edges.push({ from: `t:${m.topic_id}`, to: `s:${m.source_id}`, weight: 1 });
    const pos = layoutGraph(nodes, edges, { iterations: nodes.length > 300 ? 150 : 300 });
    return { nodes, edges, pos };
  }, [org, sources, showLoose]);

  // 视图变换：缩放与平移
  const [view, setView] = useState({ k: 1, x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);

  if (!org || !graph) return <p className="p-8 text-sm text-zinc-500">{t('加载中…')}</p>;
  if (!graph.nodes.length)
    return (
      <div className="p-8 text-sm text-zinc-500">
        {t('还没有主题或领域。可以在会话页“＋ 加入主题”手动建立，或等积累更多同类会话后自动形成。')}
        <label className="mt-3 flex items-center gap-2">
          <input type="checkbox" checked={showLoose} onChange={(e) => setShowLoose(e.target.checked)} /> {t('显示未归类的会话')}
        </label>
      </div>
    );

  const ps = [...graph.pos.values()];
  const minX = Math.min(...ps.map((p) => p.x)) - 60;
  const maxX = Math.max(...ps.map((p) => p.x)) + 60;
  const minY = Math.min(...ps.map((p) => p.y)) - 40;
  const maxY = Math.max(...ps.map((p) => p.y)) + 40;
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const near = new Set<string>();
  if (hover) for (const e of graph.edges) if (e.from === hover || e.to === hover) near.add(e.from), near.add(e.to);

  const onWheel = (e: WheelEvent<SVGSVGElement>) => {
    const k = Math.min(4, Math.max(0.3, view.k * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
    setView((v) => ({ ...v, k }));
  };
  const onDown = (e: PointerEvent<SVGSVGElement>) => {
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false };
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d) return;
    const mx = e.clientX - d.x;
    const my = e.clientY - d.y;
    if (Math.abs(mx) + Math.abs(my) > 3) d.moved = true;
    setView((v) => ({ ...v, x: d.vx + mx / v.k, y: d.vy + my / v.k }));
  };
  const click = (n: Node) => {
    if (drag.current?.moved) return;
    const raw = n.id.slice(2);
    if (n.kind === 'source') onOpen(raw);
    else onSelect({ kind: n.kind, id: raw });
  };
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const w = (maxX - minX) / view.k;
  const h = (maxY - minY) / view.k;

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-zinc-200 px-4 py-2 text-xs text-zinc-500 dark:border-zinc-800">
        <span className="flex items-center gap-1">
          <span className="inline-block h-3 w-3 rounded-full bg-orange-500" /> {t('领域')}
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-3 w-3 rounded-full bg-teal-500" /> {t('主题')}
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-2 w-2 rounded-full bg-zinc-400" /> {t('会话（颜色表示平台）')}
        </span>
        <label className="ml-auto flex items-center gap-1.5">
          <input type="checkbox" checked={showLoose} onChange={(e) => setShowLoose(e.target.checked)} /> {t('显示未归类的会话')}
        </label>
        <button className="rounded border border-zinc-300 px-2 py-0.5 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900" onClick={() => setView({ k: 1, x: 0, y: 0 })}>
          {t('复位')}
        </button>
        <span className="hidden sm:inline">{t('滚轮缩放 · 拖动平移 · 点击打开')}</span>
      </div>
      <svg
        className="min-h-0 flex-1 cursor-grab touch-none select-none active:cursor-grabbing"
        viewBox={`${cx - w / 2 - view.x} ${cy - h / 2 - view.y} ${w} ${h}`}
        onWheel={onWheel}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={() => setTimeout(() => (drag.current = null), 0)}
        onPointerLeave={() => (drag.current = null)}
      >
        <g>
          {graph.edges.map((e) => {
            const a = graph.pos.get(e.from)!;
            const b = graph.pos.get(e.to)!;
            const on = hover && near.has(e.from) && near.has(e.to) && (e.from === hover || e.to === hover);
            return <line key={`${e.from}-${e.to}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={on ? 'stroke-zinc-500' : 'stroke-zinc-300 dark:stroke-zinc-700'} strokeWidth={on ? 1.5 : 1} />;
          })}
        </g>
        <g>
          {graph.nodes.map((n) => {
            const p = graph.pos.get(n.id)!;
            const dim = hover && !near.has(n.id) && hover !== n.id;
            const fill = n.kind === 'domain' ? '#f97316' : n.kind === 'topic' ? '#14b8a6' : (PLATFORM_FILL[n.platform ?? 'web'] ?? '#a1a1aa');
            const showLabel = n.kind !== 'source' || hover === n.id || view.k >= 1.6;
            return (
              <g key={n.id} transform={`translate(${p.x},${p.y})`} opacity={dim ? 0.25 : n.unassigned ? 0.55 : 1} className="cursor-pointer" onPointerEnter={() => setHover(n.id)} onPointerLeave={() => setHover(null)} onClick={() => click(n)}>
                <circle r={n.r} fill={fill} stroke="white" strokeWidth={1.5} className="dark:stroke-zinc-950" />
                {showLabel ? (
                  <text y={n.r + 11} textAnchor="middle" className={`fill-zinc-700 dark:fill-zinc-300 ${n.kind === 'source' ? 'text-[9px]' : 'text-[11px] font-medium'}`}>
                    {n.label.length > 18 ? `${n.label.slice(0, 18)}…` : n.label}
                  </text>
                ) : null}
                <title>{`${n.kind === 'domain' ? t('领域') : n.kind === 'topic' ? t('主题') : n.platform ? PLATFORM_LABEL[n.platform] : t('会话')}：${n.label}`}</title>
              </g>
            );
          })}
        </g>
      </svg>
      {hover && byId.get(hover) ? <div className="shrink-0 border-t border-zinc-200 px-4 py-1.5 text-xs text-zinc-600 dark:border-zinc-800 dark:text-zinc-400">{byId.get(hover)!.label}</div> : null}
    </div>
  );
}
