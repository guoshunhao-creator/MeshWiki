import type { SearchDoc } from './docs';
import { tokenize } from './tokenize';

/**
 * 知识组织（无 LLM）：领域 → 主题 → 会话，逐级生成（主题、领域都类似标签，多对多）。
 * - 主题：语义相似度 ≥ topic.threshold 的会话聚成一组，组内达到 topic.minSize 个才成为主题；
 * - 领域：对主题的中心向量用同样的方法，相似度 ≥ domain.threshold 的主题达到 domain.minSize 个才成为领域；
 * - 没达到门槛的留在“未归类”，以后同类内容多了自然会形成主题 / 领域。
 * 聚类用平均连接层次聚类（不易出现链式误合并，宁可少合并），名称取组内的特征词（用户可改名）。
 * 纯函数：浏览器（个人知识库）与服务器（多用户汇聚）共用。
 */

export interface LevelConfig {
  /** 组内平均相似度门槛（去中心化后的余弦相似度，-1–1；越高越严） */
  threshold: number;
  /** 成组的最少成员数 */
  minSize: number;
}
export interface OrganizeConfig {
  topic: LevelConfig;
  domain: LevelConfig;
}

/**
 * 默认值：阈值尽量高、宁可不聚（2026-12-03 用户确认）；以后用 eval/topics.ts 在更多真实数据上校准。
 * 可在 meshwiki.config.json 的 organize 中分别配置主题与领域。
 */
export const DEFAULT_ORGANIZE: OrganizeConfig = {
  // 阈值是去中心化后的余弦相似度（见 centerVectors）。2026-12-03 用 39 个会话校准（用户要求“宁可未归类也不要错误归类”）：
  // 主题 0.2 / 至少 3 个时形成 4 个全部正确的主题（抗体设计、shell 命令、内网穿透、Claude），0.15 起出现误归；
  // 领域按同样标准，当前数据下不自动形成，可手动建立。
  topic: { threshold: 0.2, minSize: 3 },
  domain: { threshold: 0.2, minSize: 3 },
};

export function resolveOrganizeConfig(partial?: { topic?: Partial<LevelConfig>; domain?: Partial<LevelConfig> }): OrganizeConfig {
  const cfg = {
    topic: { ...DEFAULT_ORGANIZE.topic, ...partial?.topic },
    domain: { ...DEFAULT_ORGANIZE.domain, ...partial?.domain },
  };
  for (const [k, v] of Object.entries(cfg)) {
    if (!(v.threshold > -1 && v.threshold <= 1)) throw new Error(`organize.${k}.threshold 应在 -1–1 之间`);
    if (!(Number.isInteger(v.minSize) && v.minSize >= 2)) throw new Error(`organize.${k}.minSize 应为不小于 2 的整数`);
  }
  return cfg;
}

const dot = (a: Float32Array, b: Float32Array) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
};

/** 平均向量（归一化） */
export function centroid(vs: Float32Array[]): Float32Array {
  const out = new Float32Array(vs[0]?.length ?? 0);
  for (const v of vs) for (let i = 0; i < v.length; i++) out[i]! += v[i]!;
  let n = 0;
  for (const x of out) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < out.length; i++) out[i]! /= n;
  return out;
}

/**
 * 平均连接层次聚类（最近邻链算法，O(n²)），返回在 threshold 处切分后的各组（成员下标）。
 * 平均连接的合并相似度单调递减，所以“合并相似度 ≥ 阈值的全部合并”即为在阈值处切分。
 */
export function averageLinkage(vectors: Float32Array[], threshold: number): number[][] {
  const n = vectors.length;
  if (n === 0) return [];
  const sim = new Float32Array(n * n);
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const s = dot(vectors[i]!, vectors[j]!);
      sim[i * n + j] = s;
      sim[j * n + i] = s;
    }
  const size = new Array<number>(n).fill(1);
  const active = new Set<number>(Array.from({ length: n }, (_, i) => i));
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x]!)));
  const chain: number[] = [];
  while (active.size > 1) {
    if (!chain.length) chain.push(active.values().next().value!);
    const a = chain[chain.length - 1]!;
    const prev = chain[chain.length - 2];
    let b = -1;
    let best = -Infinity;
    for (const c of active) {
      if (c === a) continue;
      const s = sim[a * n + c]!;
      if (s > best || (s === best && c === prev)) {
        best = s;
        b = c;
      }
    }
    if (b === prev) {
      chain.pop();
      chain.pop();
      if (best >= threshold) parent[find(b)] = find(a);
      // a 槽位代表合并后的组；按组大小加权更新到其余各组的平均相似度
      for (const c of active) {
        if (c === a || c === b) continue;
        const s = (size[a]! * sim[a * n + c]! + size[b]! * sim[b * n + c]!) / (size[a]! + size[b]!);
        sim[a * n + c] = s;
        sim[c * n + a] = s;
      }
      size[a]! += size[b]!;
      active.delete(b);
    } else chain.push(b);
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) groups.set(find(i), [...(groups.get(find(i)) ?? []), i]);
  return [...groups.values()];
}

/** 不适合作为名称的词 */
const STOP = new Set(
  '的 了 是 在 和 与 或 吗 呢 吧 啊 也 就 都 还 又 很 把 被 让 给 对 从 到 为 以 及 等 一个 这个 那个 什么 怎么 怎样 如何 为什么 哪些 哪个 是否 可以 能不能 能否 有没有 一下 一些 时候 我们 你们 他们 如果 但是 因为 所以 然后 可能 需要 使用 进行 通过 直接 其他 这些 那些 这样 那样 就是 还是 不是 没有 以及 例如 比如 通常 一般 方法 问题 方式 情况 内容 输出 命令 执行 介绍 解释 解析 说明 用法 用途 查看 出现 有 这 那 时 多次 不要 绘制 规律 区别 关系 比较 分析 建议 指南 快速 简单 设置 配置 大小 领域 历史 应用 方案 原理 作用 意思 参数 the a an of to in on for and or is are be how what why which with this that it you your can use'.split(' '),
);

/** 特征词：组内出现率 × 逆文档频率（只在提问、会话标题与回答开头中统计），返回前 k 个 */
export function keywords(groupTexts: string[], df: Map<string, number>, totalDocs: number, k = 3): string[] {
  const inGroup = new Map<string, number>();
  for (const t of groupTexts) for (const w of new Set(tokenize(t))) inGroup.set(w, (inGroup.get(w) ?? 0) + 1);
  const scored: Array<[string, number]> = [];
  for (const [w, c] of inGroup) {
    // 单字（“用”“大”）和超长串不适合做名称
    if (STOP.has(w) || /^\d+$/.test(w) || w.length < 2 || w.length > 20) continue;
    if (c < Math.min(2, groupTexts.length)) continue;
    scored.push([w, (c / groupTexts.length) * Math.log((totalDocs + 1) / ((df.get(w) ?? 0) + 1))]);
  }
  scored.sort((a, b) => b[1] - a[1]);
  // 去掉被更长关键词包含的短词（“挥手” 与 “四次挥手”）
  const out: string[] = [];
  for (const [w] of scored) {
    if (out.some((x) => x.includes(w) || w.includes(x))) continue;
    out.push(w);
    if (out.length >= k) break;
  }
  return out;
}

/** 参与聚类的一项（主题层：会话；领域层：主题） */
export interface GroupItem {
  id: string;
  vector: Float32Array;
  /** 用于提取特征词的文本（会话标题与各个提问） */
  text: string;
  /** 标题（会话标题 / 主题名）：平台生成的会话标题是很好的摘要，命名时优先从标题取词 */
  title?: string;
}

/** 聚类结果中的一组 */
export interface GroupDraft {
  members: string[];
  keywords: string[];
  centroid: Float32Array;
  /** 组内平均相似度 */
  cohesion: number;
}

function cohesionOf(vs: Float32Array[]): number {
  if (vs.length < 2) return 1;
  let s = 0;
  let n = 0;
  for (let i = 0; i < vs.length; i++) for (let j = i + 1; j < vs.length; j++) (s += dot(vs[i]!, vs[j]!)), n++;
  return s / n;
}

/**
 * 去中心化：减去全体向量的平均再归一化。
 * 向量模型（如 e5）的向量都挤在一个窄锥里，彼此相似度普遍很高；会话向量又是多段平均，更趋同。
 * 减去共同成分后，剩下的是“这一项与其他项的区别”，相似度区间明显拉开，阈值才有区分力。
 */
export function centerVectors(vs: Float32Array[]): Float32Array[] {
  if (vs.length < 2) return vs;
  const mean = new Float32Array(vs[0]!.length);
  for (const v of vs) for (let i = 0; i < v.length; i++) mean[i]! += v[i]! / vs.length;
  return vs.map((v) => {
    const out = new Float32Array(v.length);
    let n = 0;
    for (let i = 0; i < v.length; i++) {
      out[i] = v[i]! - mean[i]!;
      n += out[i]! * out[i]!;
    }
    n = Math.sqrt(n) || 1;
    for (let i = 0; i < out.length; i++) out[i]! /= n;
    return out;
  });
}

/** 按一级配置成组：组内平均相似度 ≥ threshold，且成员数 ≥ minSize 才成组 */
export function formGroups(items: GroupItem[], level: LevelConfig, opts: { center?: boolean } = {}): GroupDraft[] {
  if (items.length < level.minSize) return [];
  if (opts.center) {
    const cv = centerVectors(items.map((x) => x.vector));
    items = items.map((x, i) => ({ ...x, vector: cv[i]! }));
  }
  const df = new Map<string, number>();
  for (const it of items) for (const w of new Set(tokenize(it.text))) df.set(w, (df.get(w) ?? 0) + 1);
  const out: GroupDraft[] = [];
  for (const g of averageLinkage(
    items.map((x) => x.vector),
    level.threshold,
  )) {
    if (g.length < level.minSize) continue;
    const members = g.map((i) => items[i]!);
    out.push({
      members: members.map((m) => m.id),
      keywords: nameWords(members, items),
      centroid: centroid(members.map((m) => m.vector)),
      cohesion: cohesionOf(members.map((m) => m.vector)),
    });
  }
  return out;
}

/** 名称用词：先从成员标题中取组内共有的特征词，不足 2 个再从全文补充 */
function nameWords(members: GroupItem[], all: GroupItem[]): string[] {
  const titleDf = new Map<string, number>();
  for (const it of all) for (const w of new Set(tokenize(it.title ?? ''))) titleDf.set(w, (titleDf.get(w) ?? 0) + 1);
  const fromTitles = keywords(
    members.map((m) => m.title ?? ''),
    titleDf,
    all.length,
    3,
  );
  if (fromTitles.length >= 2) return fromTitles;
  const df = new Map<string, number>();
  for (const it of all) for (const w of new Set(tokenize(it.text))) df.set(w, (df.get(w) ?? 0) + 1);
  const more = keywords(
    members.map((m) => m.text),
    df,
    all.length,
    5,
  ).filter((w) => !fromTitles.some((t) => t.includes(w) || w.includes(t)));
  return [...fromTitles, ...more].slice(0, 3);
}

/** 会话（来源）的聚类项：向量 = 其各段向量的平均；文本 = 标题 + 各个提问 */
export function sourceItems(docs: SearchDoc[], chunkVectors: Array<{ doc_id: string; vector: Float32Array }>): GroupItem[] {
  const docSource = new Map(docs.map((d) => [d.id, d.source_id]));
  const vecs = new Map<string, Float32Array[]>();
  for (const c of chunkVectors) {
    const s = docSource.get(c.doc_id);
    if (s) vecs.set(s, [...(vecs.get(s) ?? []), c.vector]);
  }
  const texts = new Map<string, string[]>();
  for (const d of docs) texts.set(d.source_id, [...(texts.get(d.source_id) ?? [d.source_title]), d.question || d.answer.slice(0, 200)]);
  const titles = new Map(docs.map((d) => [d.source_id, d.source_title]));
  return [...vecs].map(([id, vs]) => ({ id, vector: centroid(vs), text: (texts.get(id) ?? []).join('\n'), title: titles.get(id) ?? '' }));
}
