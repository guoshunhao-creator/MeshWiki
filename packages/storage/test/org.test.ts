import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { DexieRepository, MeshDB } from '../src';

const fresh = () => new DexieRepository(new MeshDB(`org-${crypto.randomUUID()}`));
const inOf = async (repo: DexieRepository, topicId: string) =>
  (await repo.org.topics.listMembers()).filter((m) => m.topic_id === topicId && m.state === 'in').map((m) => m.source_id).sort();

describe('知识组织', () => {
  it('自动聚类：新建主题、沿用已有主题、保留用户改名', async () => {
    const repo = fresh();
    const [t1] = await repo.org.topics.applyAuto([{ members: ['a', 'b', 'c'], keywords: ['tmux', '鼠标'] }]);
    let topics = await repo.org.topics.list();
    expect(topics).toHaveLength(1);
    expect(topics[0]).toMatchObject({ id: t1, name: 'tmux · 鼠标', created_by: 'auto', name_source: 'auto' });
    await repo.org.topics.rename(t1!, '终端复用');
    // 成员略有变化：沿用原主题（ID 与用户名称不变），关键词更新
    const [t1b] = await repo.org.topics.applyAuto([{ members: ['a', 'b', 'c', 'd'], keywords: ['tmux', '会话'] }]);
    expect(t1b).toBe(t1);
    topics = await repo.org.topics.list();
    expect(topics[0]).toMatchObject({ name: '终端复用', name_source: 'user', keywords: ['tmux', '会话'] });
    expect(await inOf(repo, t1!)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('用户移出的不再自动加回；用户加入的不被自动移除', async () => {
    const repo = fresh();
    const [t] = await repo.org.topics.applyAuto([{ members: ['a', 'b', 'c'], keywords: [] }]);
    await repo.org.topics.exclude(t!, 'a');
    await repo.org.topics.add(t!, 'x');
    await repo.org.topics.applyAuto([{ members: ['a', 'b', 'c'], keywords: [] }]);
    expect(await inOf(repo, t!)).toEqual(['b', 'c', 'x']);
    // 聚类结果不再包含该主题：自动成员移除，用户加入的保留，主题因有用户成员而保留
    await repo.org.topics.applyAuto([]);
    expect(await inOf(repo, t!)).toEqual(['x']);
    expect(await repo.org.topics.list()).toHaveLength(1);
  });

  it('自动建立且无人改动的主题，失去成员后自动清理；用户新建的保留', async () => {
    const repo = fresh();
    await repo.org.topics.applyAuto([{ members: ['a', 'b'], keywords: ['x'] }]);
    const mine = await repo.org.topics.create('我的主题');
    await repo.org.topics.applyAuto([]);
    expect((await repo.org.topics.list()).map((t) => t.id)).toEqual([mine]);
  });

  it('多对多：一个会话可属于多个主题；删除主题同时删除成员关系；领域同样适用', async () => {
    const repo = fresh();
    const t1 = await repo.org.topics.create('A');
    const t2 = await repo.org.topics.create('B');
    await repo.org.topics.add(t1, 's');
    await repo.org.topics.add(t2, 's');
    expect((await repo.org.topics.listMembers()).filter((m) => m.source_id === 's')).toHaveLength(2);
    const d = await repo.org.domains.create('运维');
    await repo.org.domains.add(d, t1);
    await repo.org.domains.add(d, t2);
    await repo.org.domains.exclude(d, t2);
    expect((await repo.org.domains.listMembers()).filter((m) => m.state === 'in').map((m) => m.topic_id)).toEqual([t1]);
    await repo.org.topics.remove(t1);
    expect((await repo.org.topics.list()).map((t) => t.name)).toEqual(['B']);
    expect((await repo.org.topics.listMembers()).map((m) => m.topic_id)).toEqual([t2]);
  });

  it('用户删除的自动主题，之后自动整理不再重建；明显不同的分组照常建立', async () => {
    const repo = fresh();
    const [t] = await repo.org.topics.applyAuto([{ members: ['a', 'b', 'c'], keywords: ['x'] }]);
    await repo.org.topics.remove(t!);
    // 大体相同（重合 3/4）：不重建
    expect(await repo.org.topics.applyAuto([{ members: ['a', 'b', 'c', 'd'], keywords: ['x'] }])).toEqual([null]);
    expect(await repo.org.topics.list()).toEqual([]);
    // 完全不同的一组：正常建立
    const [t2] = await repo.org.topics.applyAuto([{ members: ['p', 'q', 'r'], keywords: ['y'] }]);
    expect(t2).toBeTruthy();
    expect((await repo.org.topics.list()).map((x) => x.name)).toEqual(['y']);
  });
});
