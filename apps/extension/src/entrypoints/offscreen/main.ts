import {
  buildDocs,
  centroid,
  detectOutcomes,
  chunkDoc,
  createEmbedder,
  formGroups,
  makeSnippet,
  parseExactTerms,
  resolveOrganizeConfig,
  SearchEngine,
  serialEmbedder,
  sourceItems,
  textHash,
  type Chunk,
  type SearchDoc,
} from '@meshwiki/search';
import type { ChunkEmbedding } from '@meshwiki/schema';
import { DexieRepository, liveQuery } from '@meshwiki/storage';
import type { SearchResult } from '@meshwiki/ui';
import { pathToLeaf } from '@meshwiki/ui/thread';
import { call, serve, type OffscreenSpec } from '../../lib/bus';
import { browserSearchConfig } from '../../lib/search-config';
import type { SearchStatus } from '../../lib/search-status';

/**
 * 检索后台（扩展隐藏页，常驻）：
 * - 监听本地数据库变化，增量维护全文索引与语义向量（向量持久化在 chunkEmbeddings 表，换模型自动重算）；
 * - 响应知识库页 / 侧边栏的搜索请求（经后台转发）。
 * 模型在这里运行，不阻塞页面；ONNX 运行时与模型文件打包在扩展内。
 */
const repo = new DexieRepository();
const cfg = browserSearchConfig();
const embedder = serialEmbedder(createEmbedder(cfg.embedder));
const engine = new SearchEngine(embedder, cfg.weights);

const BATCH = 8;
const orgCfg = resolveOrganizeConfig(JSON.parse((import.meta.env as Record<string, string | undefined>).WXT_ORGANIZE_CONFIG || '{}') as Parameters<typeof resolveOrganizeConfig>[0]);

/**
 * 自动组织（索引更新完成后执行）：会话 → 主题，主题 → 领域，都按配置的阈值与最少数量成组。
 * 与已有主题 / 领域对齐，用户的加入、移出与改名优先（见 storage/org.ts）。
 */
async function reorganize(docs: SearchDoc[], items: Array<{ chunk: Chunk; vector: Float32Array }>) {
  // 回答结果自动判断（已排除的尝试 / 有效方案）：只改未被用户标记过的
  const [sources, units] = await Promise.all([repo.listSources(100_000), repo.db.units.toArray()]);
  const bySource = new Map<string, typeof units>();
  for (const u of units) if (u.deleted_at === null) bySource.set(u.source_id, [...(bySource.get(u.source_id) ?? []), u]);
  const changes = sources.flatMap((s) => detectOutcomes(pathToLeaf(bySource.get(s.id) ?? [], s.current_leaf_unit_id)));
  if (changes.length) await repo.setOutcomes(changes, 'auto');

  const convs = sourceItems(
    docs,
    items.map((x) => ({ doc_id: x.chunk.doc_id, vector: x.vector })),
  );
  const topicGroups = formGroups(convs, orgCfg.topic, { center: true });
  await repo.org.topics.applyAuto(topicGroups.map((g) => ({ members: g.members, keywords: g.keywords })));
  // 领域：用主题当前的全部在内成员（含用户加入的）计算主题中心
  const [topics, members] = await Promise.all([repo.org.topics.list(), repo.org.topics.listMembers()]);
  const convById = new Map(convs.map((c) => [c.id, c]));
  const topicItems = topics.flatMap((t) => {
    const ms = members.filter((m) => m.topic_id === t.id && m.state === 'in').flatMap((m) => convById.get(m.source_id) ?? []);
    return ms.length ? [{ id: t.id, vector: centroid(ms.map((m) => m.vector)), text: [t.name, ...ms.map((m) => m.text)].join('\n') }] : [];
  });
  const domainGroups = formGroups(topicItems, orgCfg.domain, { center: true });
  await repo.org.domains.applyAuto(domainGroups.map((g) => ({ members: g.members, keywords: g.keywords })));
}
let status: SearchStatus = { state: 'loading', done: 0, total: 0, model: embedder.id, updated_at: Date.now() };
/** 首次载入检索单位后才能响应查询 */
let resolveDocs!: () => void;
const docsReady = new Promise<void>((r) => (resolveDocs = r));
let running = false;
let rerun = false;
let modelBroken: string | null = null;

function report(patch: Partial<SearchStatus>) {
  status = { ...status, ...patch, updated_at: Date.now() };
  void call('search.progress', status).catch(() => {});
}

/** 同步一次：重建检索单位与全文索引，补算缺失或过期的向量，删除多余的 */
async function sync() {
  if (running) {
    rerun = true;
    return;
  }
  running = true;
  try {
    do {
      rerun = false;
      const [sources, units] = await Promise.all([repo.db.sources.toArray(), repo.db.units.toArray()]);
      const docs = buildDocs(sources, units);
      await engine.setDocs(docs);
      resolveDocs();

      const chunks = docs.flatMap((d) => chunkDoc(d, embedder.maxChars));
      const want = new Map(chunks.map((c) => [c.id, textHash(c.text)]));
      // 其他模型生成的向量（换过模型）直接清除
      await repo.db.chunkEmbeddings.where('model').notEqual(embedder.id).delete();
      const stored = await repo.db.chunkEmbeddings.where('model').equals(embedder.id).toArray();
      const valid = stored.filter((e) => want.get(e.id) === e.text_hash);
      const stale = stored.filter((e) => want.get(e.id) !== e.text_hash).map((e) => e.id);
      if (stale.length) await repo.db.chunkEmbeddings.bulkDelete(stale);

      const byId = new Map(chunks.map((c) => [c.id, c]));
      const items: Array<{ chunk: Chunk; vector: Float32Array }> = valid.flatMap((e) => {
        const chunk = byId.get(e.id);
        return chunk ? [{ chunk, vector: e.vector }] : [];
      });
      engine.setVectors(items);
      const have = new Set(valid.map((e) => e.id));
      const todo = chunks.filter((c) => !have.has(c.id));
      if (modelBroken) {
        report({ state: 'error', error: modelBroken, done: items.length, total: chunks.length });
        return;
      }
      report({ state: todo.length ? 'indexing' : 'ready', done: items.length, total: chunks.length, error: undefined });

      for (let i = 0; i < todo.length && !rerun; i += BATCH) {
        const part = todo.slice(i, i + BATCH);
        let vecs: Float32Array[];
        try {
          vecs = await embedder.embed(
            part.map((c) => c.text),
            'passage',
          );
        } catch (e) {
          modelBroken = e instanceof Error ? e.message : String(e);
          report({ state: 'error', error: modelBroken });
          return;
        }
        const now = Date.now();
        const rows: ChunkEmbedding[] = part.map((c, j) => ({
          id: c.id,
          model: embedder.id,
          doc_id: c.doc_id,
          source_id: engine.docs.get(c.doc_id)?.source_id ?? '',
          text_hash: want.get(c.id)!,
          dims: vecs[j]!.length,
          vector: vecs[j]!,
          created_at: now,
        }));
        await repo.db.chunkEmbeddings.bulkPut(rows);
        part.forEach((chunk, j) => items.push({ chunk, vector: vecs[j]! }));
        // 每完成几批刷新一次内存索引，已完成部分立即可搜
        if ((i / BATCH) % 4 === 3 || i + BATCH >= todo.length) engine.setVectors(items);
        report({ state: 'indexing', done: items.length });
      }
      if (!rerun) {
        report({ state: 'ready', done: items.length, total: chunks.length });
        try {
          await reorganize(docs, items);
        } catch (e) {
          console.warn('[MeshWiki] 自动组织失败', e);
        }
      }
    } while (rerun);
  } catch (e) {
    report({ state: 'error', error: e instanceof Error ? e.message : String(e) });
  } finally {
    running = false;
  }
}

// 数据变化（采集、删除、保存分享）时增量同步；来源的版本号随内容变化递增
let timer: ReturnType<typeof setTimeout> | undefined;
liveQuery(() => repo.db.sources.toArray()).subscribe({
  next: () => {
    clearTimeout(timer);
    timer = setTimeout(() => void sync(), status.state === 'loading' ? 0 : 1500);
  },
  error: (e) => report({ state: 'error', error: String(e) }),
});

serve<OffscreenSpec>({
  'offscreen.query': async ({ q, limit, kind }): Promise<SearchResult[]> => {
    await docsReady;
    const exact = kind === 'exact';
    const terms = exact ? parseExactTerms(q) : undefined;
    let hits;
    try {
      hits = await engine.search(q, exact ? 'exact' : modelBroken ? 'fulltext' : 'hybrid', limit ?? 30);
    } catch {
      hits = await engine.search(q, 'fulltext', limit ?? 30);
    }
    return hits.map(({ doc, score }) => ({
      source_id: doc.source_id,
      doc_id: doc.id,
      unit_ids: doc.unit_ids,
      source_title: doc.source_title,
      platform: doc.platform,
      received: doc.received,
      question: doc.question,
      // 精确搜索：摘要优先取包含搜索词的部分（提问命中则显示回答开头）
      snippet: makeSnippet(doc.answer || doc.question, q, 110, terms),
      score,
    }));
  },
});

report({ state: 'loading' });
