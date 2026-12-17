import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractKeys, langStore, makeT, SERVER_EN, SERVER_VALUES, type Dict } from '@meshwiki/schema';
import { UI_EN } from '../../../packages/ui/src/i18n.en';
import { EN as WEB_EN } from '../../web/src/i18n.en';
import { EXT_EN, EXT_VALUES } from '../../extension/src/lib/i18n.en';

/** 云端网页与扩展没有自己的单元测试，在这里检查它们的界面文字是否都有英文（MeshChat 与共用界面在各自的测试里检查） */
const files = (d: string): string[] =>
  readdirSync(d).flatMap((f) => (f === 'public' ? [] : statSync(join(d, f)).isDirectory() ? files(join(d, f)) : /\.tsx?$/.test(f) && !/i18n\.en\.ts$/.test(f) ? [join(d, f)] : []));

function missing(dir: string, dicts: Dict[]): string[] {
  const out: string[] = [];
  for (const f of files(dir)) for (const k of extractKeys(readFileSync(f, 'utf8'))) if (!dicts.some((d) => k in d)) out.push(`${f.slice(dir.length)}: ${k}`);
  return out;
}

describe('界面多语言', () => {
  it('云端网页的每条界面文字都有英文', () => {
    expect(missing(join(__dirname, '../../web/src'), [WEB_EN, UI_EN, SERVER_EN])).toEqual([]);
  });
  it('扩展的每条界面文字都有英文', () => {
    expect(missing(join(__dirname, '../../extension/src'), [EXT_EN, UI_EN, SERVER_EN])).toEqual([]);
  });
  it('采集日志按模板翻译（含嵌套的可选片段）', () => {
    const { tx } = makeT([EXT_EN, UI_EN, SERVER_EN], [SERVER_VALUES, EXT_VALUES]);
    langStore.set('en', false);
    expect(tx('保存网页摘录「Hello」：新增 3 段，2 段此前已保存')).toBe('Saved web excerpt “Hello”: 3 added, 2 already saved');
    expect(tx('保存网页摘录「Hello」：新增 3 段')).toBe('Saved web excerpt “Hello”: 3 added');
    expect(tx('手动采集「标题」：新增 1，更新 0，未变 2，平台已替换 0')).toBe('Manual capture “标题”: 1 added, 0 updated, 2 unchanged, 0 replaced on platform');
    expect(tx('手动采集「标题」：新增 1，更新 0，未变 2，平台已替换 0（前面更早的内容未取全）')).toBe('Manual capture “标题”: 1 added, 0 updated, 2 unchanged, 0 replaced on platform (earlier messages not fully fetched)');
    langStore.set('zh', false);
  });
});
