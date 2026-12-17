import { useEffect, type RefObject } from 'react';
import { findTerm } from './terms';

const NAME = 'mw-search';
const MAX_RANGES = 800;

/**
 * 在容器内高亮搜索词（CSS 自定义高亮 API：不修改 DOM，不影响代码高亮、公式与组件渲染）。
 * 内容异步渲染（代码高亮、分支切换）时自动重新计算。样式见 markdown.css 的 ::highlight(mw-search)。
 */
export function useTermHighlight(ref: RefObject<HTMLElement | null>, terms: string[] | undefined) {
  const key = (terms ?? []).join('\u0000');
  useEffect(() => {
    const el = ref.current;
    const list = key ? key.split('\u0000') : [];
    if (!el || !list.length || typeof CSS === 'undefined' || !('highlights' in CSS)) return;
    let raf = 0;
    const apply = () => {
      const ranges: Range[] = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n && ranges.length < MAX_RANGES; n = walker.nextNode()) {
        const text = n.textContent?.toLowerCase();
        if (!text) continue;
        for (const t of list) {
          for (let i = findTerm(text, t); i >= 0 && ranges.length < MAX_RANGES; i = findTerm(text, t, i + t.length)) {
            const r = document.createRange();
            r.setStart(n, i);
            r.setEnd(n, i + t.length);
            ranges.push(r);
          }
        }
      }
      CSS.highlights.set(NAME, new Highlight(...ranges));
    };
    apply();
    const mo = new MutationObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(apply);
    });
    mo.observe(el, { subtree: true, childList: true, characterData: true });
    return () => {
      mo.disconnect();
      cancelAnimationFrame(raf);
      CSS.highlights.delete(NAME);
    };
  }, [ref, key]);
}
