import { Readability } from '@mozilla/readability';
import type { CapturedConversation, CapturedUnit, Platform } from '@meshwiki/schema';
import { outermost } from './adapters/types';
import { domToMarkdown } from './dom-to-md';
import { NORMALIZER_VERSION } from './units';

export type ClipMode = 'selection' | 'page';

export interface ClipItem {
  author: string | null;
  contentMd: string;
}

export interface ClipResult {
  platform: Extract<Platform, 'web' | 'github'>;
  url: string;
  title: string;
  items: ClipItem[];
  warnings: string[];
}

const TRACKING_PARAM = /^(utm_\w+|fbclid|gclid|mc_cid|mc_eid|spm|ref_src)$/i;

/** 规范化网址作为来源唯一键：去掉锚点、跟踪参数与末尾斜杠，参数排序 */
export function normalizeUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.hash = '';
    const kept = [...u.searchParams.entries()].filter(([k]) => !TRACKING_PARAM.test(k)).sort(([a], [b]) => a.localeCompare(b));
    u.search = new URLSearchParams(kept).toString();
    if (u.pathname.length > 1 && u.pathname.endsWith('/')) u.pathname = u.pathname.replace(/\/+$/, '');
    return u.toString();
  } catch {
    return raw;
  }
}

/** FNV-1a 64 位哈希（同步），用作摘录的去重键 */
export function fnv1a64(text: string): string {
  let h = 0xcbf29ce484222325n;
  for (const ch of new TextEncoder().encode(text)) {
    h ^= BigInt(ch);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
}

/** 摘录网页内容（层 C 的通用版本）。M0 S7 已验证：Readability 正文、选区、GitHub 楼层 */
export function extractWebClip(doc: Document, mode: ClipMode): ClipResult {
  const url = doc.location?.href ?? '';
  const isGithub = /(^|\.)github\.com$/.test(doc.location?.hostname ?? '');
  const result: ClipResult = { platform: isGithub ? 'github' : 'web', url, title: doc.title, items: [], warnings: [] };

  if (mode === 'selection') {
    const sel = doc.defaultView?.getSelection();
    if (!sel || sel.isCollapsed) {
      result.warnings.push('没有选中内容');
      return result;
    }
    const box = doc.createElement('div');
    for (let i = 0; i < sel.rangeCount; i++) box.appendChild(sel.getRangeAt(i).cloneContents());
    const r = domToMarkdown(box);
    if (r.md) result.items.push({ author: null, contentMd: r.md });
    result.warnings.push(...r.warnings);
    return result;
  }

  if (isGithub && GITHUB_LIST_PATH.test(doc.location?.pathname ?? '')) {
    result.warnings.push('这是列表页，没有可保存的正文；请打开具体的 Issue 后再保存');
    return result;
  }

  // GitHub Issue / Discussion / PR：逐楼层保存并记录作者
  if (isGithub) {
    const bodies = outermost(Array.from(doc.querySelectorAll('.markdown-body')));
    for (const el of bodies) {
      const box = el.closest('.timeline-comment, .js-comment-container, [data-testid*="comment"], [data-testid="issue-body"], article');
      const author = box?.querySelector('a.author, [data-testid="avatar-link"], a[data-hovercard-type="user"]')?.textContent?.trim() || null;
      const r = domToMarkdown(el);
      if (r.md) result.items.push({ author, contentMd: r.md });
      result.warnings.push(...r.warnings);
    }
    if (result.items.length) return result;
    result.warnings.push('未识别到 GitHub 楼层，改用通用正文提取');
  }

  const article = new Readability(doc.cloneNode(true) as Document).parse();
  if (!article?.content) {
    result.warnings.push('未识别出正文，请改为选中内容后保存');
    return result;
  }
  const box = doc.createElement('div');
  box.innerHTML = article.content;
  // 正文中的头像、跟踪像素等小图片不保留
  box.querySelectorAll('img').forEach((img) => {
    const w = Number(img.getAttribute('width') ?? 0);
    if ((w && w <= 64) || /avatar|profile|gravatar|pixel/i.test(img.getAttribute('src') ?? '')) img.remove();
  });
  const r = domToMarkdown(box);
  if (r.md) result.items.push({ author: article.byline?.trim() || null, contentMd: r.md });
  result.warnings.push(...r.warnings);
  if (article.title) result.title = article.title;
  return result;
}

/** GitHub 的 Issue / PR / Discussion 列表页：只是目录，没有可保存的知识内容 */
const GITHUB_LIST_PATH = /^\/[^/]+\/[^/]+\/(issues|pulls|discussions)\/?$/;

/** 摘录 → 采集数据：同一网页的摘录归入同一来源；相同内容重复保存只记一次 */
export function clipToCaptured(clip: ClipResult): CapturedConversation {
  const now = Date.now();
  const units: CapturedUnit[] = clip.items.map((it) => ({
    external_key: `clip:${fnv1a64(it.contentMd)}`,
    external_ids: [],
    parent_external_key: null,
    role: 'web_excerpt',
    content_md: it.contentMd,
    content_format: 'markdown',
    model_name: null,
    author: it.author,
    platform_created_at: now,
  }));
  return {
    platform: clip.platform,
    source_type: 'web_clip',
    external_id: normalizeUrl(clip.url),
    title: clip.title,
    source_url: clip.url,
    method: 'dom',
    complete: false,
    current_leaf_key: units.at(-1)?.external_key ?? null,
    units,
    normalizer_version: NORMALIZER_VERSION,
  };
}
