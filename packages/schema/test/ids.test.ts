import { describe, expect, it } from 'vitest';
import { uuidv7, uuidv7Time } from '../src/ids';

describe('uuidv7', () => {
  it('格式正确、带版本与变体位', () => {
    const id = uuidv7();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
  it('可还原时间戳，且按时间排序', () => {
    const a = uuidv7(1_700_000_000_000);
    const b = uuidv7(1_700_000_000_001);
    expect(uuidv7Time(a)).toBe(1_700_000_000_000);
    expect(a < b).toBe(true);
  });
  it('同一毫秒内不重复', () => {
    const set = new Set(Array.from({ length: 1000 }, () => uuidv7(1)));
    expect(set.size).toBe(1000);
  });
});
