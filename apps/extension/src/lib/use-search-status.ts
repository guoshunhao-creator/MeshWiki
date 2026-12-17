import { useEffect, useState } from 'react';
import { SEARCH_STATUS_KEY, type SearchStatus } from './search-status';

/** 订阅检索索引状态 */
export function useSearchStatus(): SearchStatus | null {
  const [s, setS] = useState<SearchStatus | null>(null);
  useEffect(() => {
    void browser.storage.local.get(SEARCH_STATUS_KEY).then((r) => setS((r[SEARCH_STATUS_KEY] as SearchStatus | undefined) ?? null));
    const on = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === 'local' && SEARCH_STATUS_KEY in changes) setS((changes[SEARCH_STATUS_KEY]?.newValue as SearchStatus | undefined) ?? null);
    };
    browser.storage.onChanged.addListener(on);
    return () => browser.storage.onChanged.removeListener(on);
  }, []);
  return s;
}

