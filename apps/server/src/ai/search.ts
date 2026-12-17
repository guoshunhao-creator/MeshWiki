/**
 * 联网搜索（MeshChat 群开启“联网”后，AI 通过工具调用按需搜索）：
 * - tavily：Tavily Search API（专为大模型设计，返回标题、链接与正文摘要）；
 * - mock：模拟实现（测试与 AI_MOCK）。
 */
export interface SearchResult {
  title: string;
  url: string;
  content: string;
}

export interface SearchProvider {
  readonly name: string;
  search(query: string, opts?: { signal?: AbortSignal }): Promise<SearchResult[]>;
}

export class SearchError extends Error {}

export function tavilySearch(cfg: { apiKey: string; maxResults?: number; depth?: 'basic' | 'advanced' }): SearchProvider {
  return {
    name: 'tavily',
    async search(query, opts) {
      let res: Response;
      try {
        res = await fetch('https://api.tavily.com/search', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
          body: JSON.stringify({ query, max_results: cfg.maxResults ?? 5, search_depth: cfg.depth ?? 'basic', include_answer: false }),
          signal: AbortSignal.any([AbortSignal.timeout(20_000), ...(opts?.signal ? [opts.signal] : [])]),
        });
      } catch (e) {
        throw new SearchError(e instanceof Error && e.name === 'TimeoutError' ? '联网搜索超时' : '无法连接搜索服务');
      }
      if (!res.ok) throw new SearchError(`搜索服务返回错误（${res.status}）`);
      const j = (await res.json().catch(() => ({}))) as { results?: { title?: string; url?: string; content?: string }[] };
      return (j.results ?? []).filter((r) => r.url).map((r) => ({ title: (r.title ?? r.url!).slice(0, 200), url: r.url!, content: (r.content ?? '').slice(0, 1200) }));
    },
  };
}

export function mockSearch(): SearchProvider {
  return {
    name: 'mock',
    async search(query) {
      return [
        { title: `模拟搜索结果：${query.slice(0, 40)}`, url: 'https://example.com/a', content: '这是模拟的搜索结果（尚未配置搜索服务）。' },
        { title: '模拟结果二', url: 'https://example.com/b', content: '第二条模拟结果。' },
      ];
    },
  };
}
