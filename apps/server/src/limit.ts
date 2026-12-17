/**
 * 简单的固定窗口限流（进程内存）。单进程部署足够；以后多实例时换成数据库或 Redis。
 */
export class RateLimiter {
  private hits = new Map<string, { count: number; reset: number }>();

  /** 记一次访问；超过上限返回 false */
  hit(key: string, limit: number, windowMs: number, now: number): boolean {
    let e = this.hits.get(key);
    if (!e || e.reset <= now) {
      if (this.hits.size > 50_000) this.prune(now);
      e = { count: 0, reset: now + windowMs };
      this.hits.set(key, e);
    }
    e.count++;
    return e.count <= limit;
  }

  private prune(now: number) {
    for (const [k, v] of this.hits) if (v.reset <= now) this.hits.delete(k);
    if (this.hits.size > 50_000) this.hits.clear();
  }
}

/** 各项上限（每个窗口内的次数） */
export interface Limits {
  /** 每台设备每小时创建分享数 */
  createPerDevice: number;
  /** 每个 IP 每小时创建分享数（设备身份可以随意生成，所以同时按 IP 限制） */
  createPerIp: number;
  /** 每台设备每小时修改 / 撤销次数 */
  writePerDevice: number;
  /** 每个 IP 每分钟读取次数（分享页、接口） */
  readPerIp: number;
  /** 每个 IP 每 10 分钟计数事件（浏览、继续追问、保存）；超出后静默不计 */
  eventPerIp: number;
  /** 每台设备最多保留的有效分享数 */
  sharesPerDevice: number;
  /** 每个 IP 每小时注册账号数 */
  registerPerIp: number;
}

export const DEFAULT_LIMITS: Limits = {
  createPerDevice: 30,
  createPerIp: 60,
  writePerDevice: 200,
  readPerIp: 300,
  eventPerIp: 200,
  sharesPerDevice: 1000,
  registerPerIp: 10,
};

export const HOUR = 3_600_000;
export const MINUTE = 60_000;
