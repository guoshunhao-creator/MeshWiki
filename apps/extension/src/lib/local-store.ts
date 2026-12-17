import { DexieRepository, liveQuery } from '@meshwiki/storage';
import type { KnowledgeStore } from '@meshwiki/ui';
import { call } from './bus';

/** 本地知识库数据源：直接读本地数据库；写入（删除）统一经后台 */
export function createLocalStore(repo = new DexieRepository()): KnowledgeStore {
  return {
    mode: 'local',
    listSources: () => repo.listSources(10_000),
    getSource: (id) => repo.getSource(id),
    getUnits: (id) => repo.getUnits(id),
    async unitCounts() {
      const m = new Map<string, number>();
      await repo.db.units.each((u) => {
        // 按“问”计数（网页为摘录段数）：回答不计入
        if (u.deleted_at === null && u.role !== 'assistant') m.set(u.source_id, (m.get(u.source_id) ?? 0) + 1);
      });
      return m;
    },
    search: (q, limit, kind) => call('search.query', { q, limit, kind }),
    async orgSnapshot() {
      const [topics, domains, topicMembers, domainMembers] = await Promise.all([
        repo.org.topics.list(),
        repo.org.domains.list(),
        repo.org.topics.listMembers(),
        repo.org.domains.listMembers(),
      ]);
      return { topics, domains, topicMembers, domainMembers };
    },
    orgRun: (op) => call('org.run', op),
    setOutcome: (unitIds, outcome) => call('units.setOutcome', { unitIds, outcome }),
    renameSource: (id, title) => call('knowledge.renameSource', { sourceId: id, title }),
    deleteSource: (id) => call('knowledge.deleteSource', { sourceId: id }),
    deleteUnits: (ids) => call('knowledge.deleteUnits', { unitIds: ids }),
    live(query, onValue, onError) {
      const sub = liveQuery(query).subscribe({ next: onValue, error: onError });
      return () => sub.unsubscribe();
    },
  };
}
