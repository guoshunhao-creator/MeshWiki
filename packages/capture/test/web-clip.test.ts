// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { clipToCaptured, extractWebClip, fnv1a64, normalizeUrl } from '../src/web-clip';

describe('normalizeUrl', () => {
  it('去掉锚点、跟踪参数和末尾斜杠，参数排序', () => {
    expect(normalizeUrl('https://a.com/x/?b=2&utm_source=t&a=1#sec')).toBe('https://a.com/x?a=1&b=2');
    expect(normalizeUrl('https://a.com/')).toBe('https://a.com/');
  });
});

describe('extractWebClip', () => {
  it('选区：保留代码语言与列表结构', () => {
    document.body.innerHTML = `<div id="c"><p>步骤：</p><ul><li>一</li></ul><pre><code class="language-bash">ls -la</code></pre></div><p id="other">不选</p>`;
    const range = document.createRange();
    range.selectNodeContents(document.getElementById('c')!);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    const r = extractWebClip(document, 'selection');
    expect(r.items).toHaveLength(1);
    expect(r.items[0]?.contentMd).toBe('步骤：\n\n- 一\n\n```bash\nls -la\n```');
  });

  it('没有选中内容时给出提示', () => {
    window.getSelection()!.removeAllRanges();
    expect(extractWebClip(document, 'selection').warnings).toContain('没有选中内容');
  });
});

describe('clipToCaptured', () => {
  it('同一网页归入同一来源，相同内容键相同（重复保存只记一次）', () => {
    const clip = { platform: 'github' as const, url: 'https://github.com/o/r/issues/1#issuecomment-9', title: 'Bug', warnings: [], items: [{ author: 'alice', contentMd: '复现步骤' }, { author: 'bob', contentMd: '已修复' }] };
    const c = clipToCaptured(clip);
    expect(c).toMatchObject({ source_type: 'web_clip', platform: 'github', external_id: 'https://github.com/o/r/issues/1', method: 'dom', complete: false });
    expect(c.units.map((u) => [u.role, u.author, u.parent_external_key])).toEqual([['web_excerpt', 'alice', null], ['web_excerpt', 'bob', null]]);
    expect(c.units[0]?.external_key).toBe(`clip:${fnv1a64('复现步骤')}`);
    expect(clipToCaptured(clip).units[0]?.external_key).toBe(c.units[0]?.external_key);
  });
});
