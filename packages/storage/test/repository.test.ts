import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import type { CapturedConversation, CapturedUnit } from '@meshwiki/schema';
import { DexieRepository, MeshDB } from '../src';

const unit = (key: string, parent: string | null, role: 'user' | 'assistant', text: string): CapturedUnit => ({
  external_key: key,
  external_ids: [key],
  parent_external_key: parent,
  role,
  content_md: text,
  content_format: 'markdown',
  model_name: role === 'assistant' ? 'm' : null,
  platform_created_at: null,
});

const conv = (units: CapturedUnit[], leaf: string, extra: Partial<CapturedConversation> = {}): CapturedConversation => ({
  platform: 'gemini',
  source_type: 'ai_chat',
  external_id: 'c1',
  title: '会话',
  source_url: 'https://gemini.google.com/app/c1',
  method: 'api',
  complete: true,
  current_leaf_key: leaf,
  units,
  normalizer_version: 'test',
  ...extra,
});

const base = [unit('q1', null, 'user', '问一'), unit('a1', 'q1', 'assistant', '答一'), unit('q2', 'a1', 'user', '问二'), unit('a2', 'q2', 'assistant', '答二')];
const fresh = () => new DexieRepository(new MeshDB(`test-${crypto.randomUUID()}`));

describe('DexieRepository.upsertConversation', () => {
  it('首次入库：建来源与单元、解析父子关系、写 outbox 与原始数据', async () => {
    const repo = fresh();
    const r = await repo.upsertConversation(conv(base, 'a2'), { raw: true });
    expect(r).toMatchObject({ created_source: true, inserted: 4, updated: 0, unchanged: 0, replaced: 0 });
    const path = await repo.getCurrentPath(r.source_id);
    expect(path.map((u) => u.content_md)).toEqual(['问一', '答一', '问二', '答二']);
    expect(path[0]).toMatchObject({ workspace_id: 'personal', owner_id: 'local_user', visibility: 'private', version: 1, platform_status: 'live' });
    expect(path[0]?.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await repo.pendingOutbox()).toHaveLength(5); // 4 单元 + 1 来源
    expect((await repo.db.rawSnapshots.get(r.source_id))?.payload).toEqual({ raw: true });
  });

  it('幂等：重复提交同一份数据不产生新版本，也不写 outbox', async () => {
    const repo = fresh();
    await repo.upsertConversation(conv(base, 'a2'));
    const before = (await repo.pendingOutbox()).length;
    const r = await repo.upsertConversation(conv(base, 'a2'));
    expect(r).toMatchObject({ created_source: false, inserted: 0, updated: 0, unchanged: 4, replaced: 0 });
    expect((await repo.pendingOutbox()).length).toBe(before);
  });

  it('用户改过的标题：重新采集不覆盖，可恢复为平台的最新标题', async () => {
    const repo = fresh();
    const { source_id } = await repo.upsertConversation(conv(base, 'a2', { title: '自动标题' }));
    const before = (await repo.getSource(source_id))!;
    expect(await repo.renameSource(source_id, '  真正的主题 ')).toBe(true);
    expect(await repo.renameSource(source_id, '   ')).toBe(false);
    expect(await repo.getSource(source_id)).toMatchObject({ title: '真正的主题', title_source: 'user', captured_title: '自动标题', version: before.version + 1, updated_at: before.updated_at });
    // 内容与平台标题都没变：不产生新版本
    await repo.upsertConversation(conv(base, 'a2', { title: '自动标题' }));
    expect((await repo.getSource(source_id))!.version).toBe(before.version + 1);
    await repo.upsertConversation(conv(base, 'a2', { title: '平台新标题' }));
    expect(await repo.getSource(source_id)).toMatchObject({ title: '真正的主题', captured_title: '平台新标题' });
    // 再改一次，原标题仍是平台的
    await repo.renameSource(source_id, '再改');
    expect((await repo.getSource(source_id))!.captured_title).toBe('平台新标题');
    expect(await repo.renameSource(source_id, null)).toBe(true);
    const back = (await repo.getSource(source_id))!;
    expect(back.title).toBe('平台新标题');
    expect(back.title_source).toBeUndefined();
    await repo.upsertConversation(conv(base, 'a2', { title: '又变了' }));
    expect((await repo.getSource(source_id))!.title).toBe('又变了');
    // 删除后重新采集：不保留改过的标题
    await repo.renameSource(source_id, '私人标题');
    await repo.deleteSource(source_id);
    expect(JSON.stringify(await repo.getSource(source_id))).not.toMatch(/私人标题|又变了/);
    await repo.upsertConversation(conv(base, 'a2', { title: '重新采集' }));
    expect((await repo.getSource(source_id))!.title).toBe('重新采集');
  });

  it('内容变化：版本 +1，并保留用户维护的字段', async () => {
    const repo = fresh();
    const { source_id } = await repo.upsertConversation(conv(base, 'a2'));
    const a1 = (await repo.getUnits(source_id)).find((u) => u.external_key === 'a1')!;
    await repo.db.units.update(a1.id, { cluster_id: 'k1', confidence_status: 'verified' });
    const changed = base.map((u) => (u.external_key === 'a1' ? { ...u, content_md: '答一（修订）' } : u));
    const r = await repo.upsertConversation(conv(changed, 'a2'));
    expect(r).toMatchObject({ updated: 1, unchanged: 3 });
    const after = await repo.db.units.get(a1.id);
    expect(after).toMatchObject({ content_md: '答一（修订）', version: 2, cluster_id: 'k1', confidence_status: 'verified' });
  });

  it('本地留存：完整采集中消失的单元标记 replaced，不删除（Gemini 重新生成）', async () => {
    const repo = fresh();
    const { source_id } = await repo.upsertConversation(conv(base, 'a2'));
    // 平台用新的一轮 q2b/a2b 替换了 q2/a2
    const regenerated = [...base.slice(0, 2), unit('q2b', 'a1', 'user', '问二'), unit('a2b', 'q2b', 'assistant', '答二（新）')];
    const r = await repo.upsertConversation(conv(regenerated, 'a2b'));
    expect(r).toMatchObject({ inserted: 2, replaced: 2, unchanged: 2 });
    const units = await repo.getUnits(source_id);
    expect(units).toHaveLength(6);
    expect(units.filter((u) => u.platform_status === 'replaced').map((u) => u.external_key).sort()).toEqual(['a2', 'q2']);
    expect((await repo.getCurrentPath(source_id)).map((u) => u.content_md)).toEqual(['问一', '答一', '问二', '答二（新）']);
    // 被替换的旧版本与新版本同父，形成分支
    const q2 = units.find((u) => u.external_key === 'q2')!;
    const q2b = units.find((u) => u.external_key === 'q2b')!;
    expect(q2.parent_unit_id).toBe(q2b.parent_unit_id);
  });

  it('长对话曾只取到后半段：不完整采集不断开前文，补全后误标的内容恢复', async () => {
    const repo = fresh();
    await repo.upsertConversation(conv(base, 'a2'));
    const tail = [unit('q2', null, 'user', '问二'), unit('a2', 'q2', 'assistant', '答二')];
    // 不完整：前文不标记、父子关系不断开
    const part = await repo.upsertConversation(conv(tail, 'a2', { complete: false }));
    expect(part).toMatchObject({ updated: 0, replaced: 0, unchanged: 2 });
    expect(await repo.getCurrentPath(part.source_id)).toHaveLength(4);
    // 旧版本误把后半段当作完整：前文被标记 replaced；重新取全后恢复
    expect(await repo.upsertConversation(conv(tail, 'a2'))).toMatchObject({ replaced: 2 });
    const full = await repo.upsertConversation(conv(base, 'a2'));
    const path = await repo.getCurrentPath(full.source_id);
    expect(path.map((u) => [u.external_key, u.platform_status])).toEqual([['q1', 'live'], ['a1', 'live'], ['q2', 'live'], ['a2', 'live']]);
  });

  it('原始对话时间：先前没有的补上，之后缺失时不清空', async () => {
    const repo = fresh();
    const timed = base.map((u, i) => ({ ...u, platform_created_at: 1000 + i }));
    await repo.upsertConversation(conv(base, 'a2'));
    const r = await repo.upsertConversation(conv(timed, 'a2'));
    expect(r).toMatchObject({ updated: 4 });
    expect(await repo.upsertConversation(conv(base, 'a2'))).toMatchObject({ unchanged: 4 });
    expect((await repo.getCurrentPath(r.source_id)).map((u) => u.platform_created_at)).toEqual([1000, 1001, 1002, 1003]);
  });

  it('非完整采集（导出包）只补充缺失单元，不标记 replaced', async () => {
    const repo = fresh();
    await repo.upsertConversation(conv(base, 'a2'));
    const r = await repo.upsertConversation(conv(base.slice(0, 2), 'a1', { method: 'import', complete: false }));
    expect(r).toMatchObject({ replaced: 0, unchanged: 2 });
  });

  it('DOM 兜底只补缺：不覆盖接口采到的内容与父子关系，新单元正常插入', async () => {
    const repo = fresh();
    const { source_id } = await repo.upsertConversation(conv(base, 'a2'));
    // 页面只渲染了后半段（虚拟滚动），内容是 DOM 转换的近似版本，且首个可见轮次的父节点未知
    const domView = [unit('q2', null, 'user', '问二（DOM 版）'), unit('a2', 'q2', 'assistant', '答二（DOM 版）'), unit('q3', 'a2', 'user', '问三'), unit('a3', 'q3', 'assistant', '答三')];
    const r = await repo.upsertConversation(conv(domView, 'a3', { method: 'dom', complete: false }));
    expect(r).toMatchObject({ inserted: 2, unchanged: 2, updated: 0, replaced: 0 });
    const units = await repo.getUnits(source_id);
    const q2 = units.find((u) => u.external_key === 'q2')!;
    expect(q2).toMatchObject({ content_md: '问二', version: 1 });
    expect(q2.parent_unit_id).not.toBeNull();
    // 新插入的单元能挂到已有单元下，当前分支完整
    expect((await repo.getCurrentPath(source_id)).map((u) => u.content_md)).toEqual(['问一', '答一', '问二', '答二', '问三', '答三']);
  });

  it('出处：默认为自己采集；收到的分享再次保存时保留首次保存时间', async () => {
    const repo = fresh();
    const own = await repo.upsertConversation(conv(base, 'a2'));
    expect((await repo.getSource(own.source_id))?.origin).toEqual({ kind: 'self' });

    const origin = { kind: 'share' as const, share_id: 's1', share_url: 'https://mw.test/s/s1', shared_at: 1, received_at: 100, original_title: '原', original_url: null };
    const shared = conv(base, 'a2', { external_id: 'share:s1', method: 'import', origin });
    const r1 = await repo.upsertConversation(shared);
    await repo.upsertConversation({ ...shared, origin: { ...origin, shared_at: 2, received_at: 200 } });
    expect((await repo.getSource(r1.source_id))?.origin).toEqual({ ...origin, shared_at: 2, received_at: 100 });
  });

  it('删除单元：清空内容、写删除日志，重新采集时不恢复', async () => {
    const repo = fresh();
    const r = await repo.upsertConversation(conv(base, 'a2'));
    const units = await repo.getUnits(r.source_id);
    const q2 = units.find((u) => u.external_key === 'q2')!;
    const a2 = units.find((u) => u.external_key === 'a2')!;
    expect(await repo.deleteUnits([q2.id, a2.id])).toBe(2);
    const after = await repo.getUnits(r.source_id);
    const dq2 = after.find((u) => u.id === q2.id)!;
    expect(dq2.deleted_at).not.toBeNull();
    expect(dq2.content_md).toBe('');
    expect((await repo.pendingOutbox()).filter((o) => o.op === 'delete')).toHaveLength(2);
    // 重新完整采集：删除的保持删除，其余不变
    const again = await repo.upsertConversation(conv(base, 'a2'));
    expect(again).toMatchObject({ inserted: 0, updated: 0, replaced: 0 });
    expect((await repo.getUnits(r.source_id)).filter((u) => u.deleted_at === null).map((u) => u.external_key).sort()).toEqual(['a1', 'q1']);
  });

  it('删除整个来源：不再列出、原始数据删除；重新采集时连同单元一起恢复，单独删除的仍保持删除', async () => {
    const repo = fresh();
    const r = await repo.upsertConversation(conv(base, 'a2'), { raw: 1 });
    const q1 = (await repo.getUnits(r.source_id)).find((u) => u.external_key === 'q1')!;
    await repo.deleteUnits([q1.id]);
    const info = await repo.deleteSource(r.source_id);
    expect(info).toMatchObject({ platform: 'gemini', external_id: 'c1' });
    expect(await repo.listSources()).toHaveLength(0);
    expect(await repo.db.rawSnapshots.get(r.source_id)).toBeUndefined();
    expect((await repo.getSource(r.source_id))?.title).toBe('');
    expect(await repo.deleteSource(r.source_id)).toBeNull();

    const back = await repo.upsertConversation(conv(base, 'a2'));
    expect(back.source_id).toBe(r.source_id);
    expect((await repo.listSources()).map((s) => s.title)).toEqual(['会话']);
    const alive = (await repo.getUnits(r.source_id)).filter((u) => u.deleted_at === null);
    expect(alive.map((u) => u.external_key).sort()).toEqual(['a1', 'a2', 'q2']);
    expect(alive.find((u) => u.external_key === 'a2')?.content_md).toBe('答二');
  });

  it('同一毫秒内先单独删除单元、再删除整个来源：重新采集时单独删除的仍保持删除', async () => {
    const spy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      const repo = fresh();
      const r = await repo.upsertConversation(conv(base, 'a2'));
      const q1 = (await repo.getUnits(r.source_id)).find((u) => u.external_key === 'q1')!;
      await repo.deleteUnits([q1.id]);
      await repo.deleteSource(r.source_id);
      await repo.upsertConversation(conv(base, 'a2'));
      const alive = (await repo.getUnits(r.source_id)).filter((u) => u.deleted_at === null);
      expect(alive.map((u) => u.external_key).sort()).toEqual(['a1', 'a2', 'q2']);
    } finally {
      spy.mockRestore();
    }
  });

  it('回答结果标记：自动标记不覆盖用户标记；重新采集保留标记', async () => {
    const repo = fresh();
    const r = await repo.upsertConversation(conv(base, 'a2'));
    const a1 = (await repo.getUnits(r.source_id)).find((u) => u.external_key === 'a1')!;
    expect(await repo.setOutcomes([{ unit_id: a1.id, outcome: 'excluded_attempt' }], 'auto')).toBe(1);
    expect(await repo.setOutcomes([{ unit_id: a1.id, outcome: 'excluded_attempt' }], 'auto')).toBe(0);
    await repo.setOutcomes([{ unit_id: a1.id, outcome: 'effective_solution' }], 'user');
    expect(await repo.setOutcomes([{ unit_id: a1.id, outcome: 'excluded_attempt' }], 'auto')).toBe(0);
    await repo.upsertConversation(conv(base.map((u) => (u.external_key === 'a1' ? { ...u, content_md: '答一（更新）' } : u)), 'a2'));
    expect((await repo.db.units.get(a1.id))).toMatchObject({ attempt_outcome: 'effective_solution', outcome_source: 'user', content_md: '答一（更新）' });
  });

  it('采集日志按上限滚动保留', async () => {
    const repo = fresh();
    for (let i = 0; i < 620; i++) await repo.log({ at: i, platform: 'chatgpt', level: 'info', message: `m${i}` });
    expect(await repo.db.captureLog.count()).toBeLessThanOrEqual(600);
    expect((await repo.recentLogs(1))[0]?.message).toBe('m619');
  });
});
