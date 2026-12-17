import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BEAN_RULES, fmtBeans, perUseCents } from '@meshwiki/schema';
import { beanService } from '../src/beans';
import { openDb, type Db } from '../src/db';

let db: Db;
const clock = 1_700_000_000_000;
beforeAll(async () => {
  db = await openDb();
});
afterAll(() => db.close());

const beans = () => beanService(db, () => clock, () => [], { rules: () => ({ ...BEAN_RULES }), shop: () => [], planBeans: () => 0, notices: async () => [] });

describe('按单价扣豆（精确到 0.01 豆）', () => {
  it('单价四舍五入到分，最少 0.01；显示两位小数', () => {
    expect(perUseCents({ beans: 1, uses: 10 })).toBe(10);
    expect(perUseCents({ beans: 1, uses: 3 })).toBe(33);
    expect(perUseCents({ beans: 2, uses: 3 })).toBe(67);
    expect(perUseCents({ beans: 1, uses: 1000 })).toBe(1);
    expect([fmtBeans(0.1), fmtBeans(2), fmtBeans(1.005 + 0.3), fmtBeans(0.1 + 0.2)]).toEqual(['0.10', '2', '1.31', '0.30']);
  });

  it('每次直接扣；不够一次时什么都不扣；失败退回且只退一次', async () => {
    const b = beans();
    await b.credit('u1', 1, 'admin');
    // 1 豆可以同时用不同的付费功能：0.33 + 0.10
    const c1 = await b.use({ accountId: 'u1', item: 'model:a', price: { beans: 1, uses: 3 }, units: 1, note: 'A' });
    expect(c1).toBeTruthy();
    expect(await b.use({ accountId: 'u1', item: 'tts:x', price: { beans: 1, uses: 10 }, units: 2, note: 'X' })).toBeTruthy();
    expect(await b.own('u1')).toBe(0.47);
    // 每次 0.67，余额 0.47：不够，不扣
    expect(await b.use({ accountId: 'u1', item: 'model:b', price: { beans: 2, uses: 3 }, units: 1 })).toBeNull();
    expect(await b.own('u1')).toBe(0.47);
    expect(await b.shortfall({ accountId: 'u1', price: { beans: 2, uses: 3 }, units: 1 })).toEqual({ left: 0.47, need: 0.67 });
    // 调用失败：退回 0.33，重复退回无效
    await b.refund(c1);
    await b.refund(c1);
    expect(await b.own('u1')).toBe(0.8);
    // 正好够：扣到 0
    for (let i = 0; i < 8; i++) expect(await b.use({ accountId: 'u1', item: 'tts:x', price: { beans: 1, uses: 10 }, units: 1 })).toBeTruthy();
    expect(await b.own('u1')).toBe(0);
    expect(await b.use({ accountId: 'u1', item: 'tts:x', price: { beans: 1, uses: 10 }, units: 1 })).toBeNull();
  });

  it('旧版次数包：启动时把剩余次数按单价折算成豆退回，只做一次', async () => {
    const b = beans();
    const pack = (kind: string, id: string, item: string, remaining: number, price: [number, number] | null) =>
      db.query(`INSERT INTO bean_packs (wallet_kind, wallet_id, item, remaining, updated_at, price_beans, price_uses, name) VALUES ($1, $2, $3, $4, 0, $5, $6, $7)`, [
        kind,
        id,
        item,
        remaining,
        price?.[0] ?? null,
        price?.[1] ?? null,
        price ? '旧模型' : null,
      ]);
    // 记下了买包价格：3 × 0.40 = 1.20
    await pack('account', 'p1', 'model:old', 3, [2, 5]);
    // 没记下价格：按配置里现在的价格 4 × 0.33 = 1.32
    await pack('account', 'p1', 'tts:x', 4, null);
    // 价格都不知道：退回最近一次买包花的豆（组织退组织套餐豆）
    await db.query(`INSERT INTO bean_ledger (id, wallet_kind, wallet_id, bucket, delta, reason, item, created_at) VALUES ('old-buy', 'org', 'o1', 'plan', -2, 'pack', 'model:gone', 5)`);
    await pack('org', 'o1', 'model:gone', 7, null);
    await pack('account', 'p2', 'model:old', 0, [2, 5]); // 用完的不处理

    expect(await b.convertPacks([{ item: 'tts:x', price: { beans: 1, uses: 3 } }])).toEqual({ packs: 3, beans: 4.52 });
    expect(await b.own('p1')).toBe(2.52);
    const org = (await db.query<{ delta: string; bucket: string }>(`SELECT delta, bucket FROM bean_ledger WHERE wallet_id = 'o1' AND reason = 'pack_refund'`)).rows;
    expect(org.map((r) => [Number(r.delta), r.bucket])).toEqual([[2, 'plan']]);
    // 再次启动：不会重复退
    expect(await b.convertPacks([])).toEqual({ packs: 0, beans: 0 });
    expect(await b.own('p1')).toBe(2.52);
  });
});
