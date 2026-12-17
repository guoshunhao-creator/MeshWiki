import {
  MESH_ID_FIRST,
  monthStart,
  nextMeshId,
  parsePersonalRef,
  perUseCents,
  type BeanBucket,
  type BeanLedgerEntry,
  type BeanPrice,
  type BeanPriceItem,
  type BeansSummary,
  DEFAULT_CONFIRM_BEANS,
} from '@meshwiki/schema';
import type { Db } from './db';
import { shareId } from './crypto';
import { accountPlan, orgPlan } from './plans';
import type { PricingService } from './pricing';

/**
 * MESH豆（规则见 docs/mesh_mesh_id.md）：
 * - 钱包：账号（自有豆 own + 套餐豆 plan）、组织（只有套餐豆）。余额由流水 bean_ledger 汇总；套餐豆每月按套餐赠送额度重新计算，不累积；
 * - 豆精确到小数点后 2 位（流水 delta 为 NUMERIC(14,2)；程序里用“分”的整数计算）；
 * - 付费功能每次按单价直接扣豆：单价 = X 豆 / N 次，四舍五入到分（perUseCents）；
 *   组织群里先由组织套餐豆整笔支付，不够时由使用者支付（先个人套餐豆、再自有豆，可以合起来）；余额不够一次时什么都不扣，调用方降级并提示；
 * - 旧版的次数包（bean_packs）在启动时按买包价格把剩余次数折算成豆退回（convertPacks）；
 * - 邀请奖励与每日上限（referrals）、Mesh ID 分配。
 * 所有改动豆的操作排队依次执行，避免并发时重复扣减。
 */
export type BeanWallet = { kind: 'account' | 'org'; id: string };

const DAY = 86_400_000;
const dayStart = (t: number) => t - (t % DAY);
const num = (v: unknown) => Number(v ?? 0) || 0;
/** 数据库里的豆数（NUMERIC 字符串）→ 分 */
const cents = (v: unknown) => Math.round(num(v) * 100);
/** 分 → 写入数据库的豆数（字符串，避免浮点误差） */
const dec = (c: number) => (c / 100).toFixed(2);

export function beanService(db: Db, now: () => number, catalog: () => BeanPriceItem[], pricing: Pick<PricingService, 'rules' | 'shop' | 'planBeans' | 'notices'>) {
  let chain: Promise<unknown> = Promise.resolve();
  /** 依次执行（单进程服务器，足以避免并发扣减） */
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const r = chain.then(fn, fn);
    chain = r.catch(() => {});
    return r;
  }

  /** 记一笔流水；delta 为分（整数） */
  async function ledger(w: BeanWallet, bucket: BeanBucket, delta: number, reason: string, extra: { item?: string; ref?: string; note?: string; actor?: string; group?: string; id?: string } = {}) {
    await db.query(
      `INSERT INTO bean_ledger (id, wallet_kind, wallet_id, bucket, delta, reason, item, ref, note, actor_id, group_id, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [extra.id ?? shareId(16), w.kind, w.id, bucket, dec(delta), reason, extra.item ?? null, extra.ref ?? null, extra.note ?? null, extra.actor ?? null, extra.group ?? null, now()],
    );
  }

  const ownCents = async (accountId: string) =>
    cents((await db.query<{ n: string }>(`SELECT sum(delta) AS n FROM bean_ledger WHERE wallet_kind = 'account' AND wallet_id = $1 AND bucket = 'own'`, [accountId])).rows[0]?.n);
  /** 自有豆余额（豆，两位小数） */
  const own = async (accountId: string) => (await ownCents(accountId)) / 100;

  async function planMonthly(w: BeanWallet): Promise<number> {
    const s = w.kind === 'org' ? await orgPlan(db, w.id, now()) : await accountPlan(db, w.id, now());
    return s ? pricing.planBeans(s.scope, s.tier) : 0;
  }
  /** 本月剩余的套餐豆（分） */
  async function planLeftCents(w: BeanWallet): Promise<number> {
    const spent = -cents(
      (await db.query<{ n: string }>(`SELECT sum(delta) AS n FROM bean_ledger WHERE wallet_kind = $1 AND wallet_id = $2 AND bucket = 'plan' AND created_at >= $3`, [w.kind, w.id, monthStart(now())])).rows[0]?.n,
    );
    return Math.max(0, (await planMonthly(w)) * 100 - spent);
  }
  /** 本月剩余的套餐豆（豆，两位小数） */
  const planLeft = async (w: BeanWallet) => (await planLeftCents(w)) / 100;

  /** 发放自有豆（注册礼、邀请奖励、运营发放）；delta 为豆，可带两位小数 */
  const credit = (accountId: string, delta: number, reason: string, extra: { ref?: string; note?: string; id?: string } = {}) =>
    ledger({ kind: 'account', id: accountId }, 'own', Math.round(delta * 100), reason, extra);

  /** 一次付费调用的价格（分）：单价 × 次数 */
  const costOf = (price: BeanPrice, units: number) => perUseCents(price) * Math.max(0, Math.ceil(units));

  /**
   * 使用 units 次付费功能（item 如 tts:flash25、model:deepseek），按单价直接扣豆。
   * 组织群：组织套餐豆够整笔就由组织付；否则由使用者付（先个人套餐豆、再自有豆，可以合起来）。
   * 余额不够时什么都不扣，返回 null（调用方降级为免费方案并提示）；成功返回这笔扣费的编号（调用失败时用 refund 退回）。
   */
  function use(o: { accountId: string; orgId?: string | null; item: string; price: BeanPrice; units: number; note?: string; group?: string }): Promise<string | null> {
    return serial(async () => {
      const cost = costOf(o.price, o.units);
      const charge = shareId(16);
      if (cost <= 0) return charge;
      const extra = { item: o.item, note: o.note, group: o.group, ref: charge, actor: o.accountId };
      if (o.orgId) {
        const org: BeanWallet = { kind: 'org', id: o.orgId };
        if ((await planLeftCents(org)) >= cost) {
          await ledger(org, 'plan', -cost, 'use', extra);
          return charge;
        }
      }
      const acct: BeanWallet = { kind: 'account', id: o.accountId };
      const fromPlan = Math.min(await planLeftCents(acct), cost);
      if (fromPlan + (await ownCents(o.accountId)) < cost) return null;
      if (fromPlan) await ledger(acct, 'plan', -fromPlan, 'use', extra);
      if (cost - fromPlan) await ledger(acct, 'own', -(cost - fromPlan), 'use', extra);
      return charge;
    });
  }

  /** 豆不够时的提示数字：使用者能用的余额与这次需要的豆（组织群里组织的套餐豆也算） */
  async function shortfall(o: { accountId: string; orgId?: string | null; price: BeanPrice; units: number }) {
    const acct: BeanWallet = { kind: 'account', id: o.accountId };
    const mine = (await planLeftCents(acct)) + (await ownCents(o.accountId));
    const org = o.orgId ? await planLeftCents({ kind: 'org', id: o.orgId }) : 0;
    return { left: Math.max(mine, org) / 100, need: costOf(o.price, o.units) / 100 };
  }

  /** 退回一笔扣费（调用失败不收费）：原路退回各钱包，同一笔只退一次 */
  const refund = (charge: string | null | undefined) =>
    serial(async () => {
      if (!charge) return;
      const rows = (
        await db.query<{ wallet_kind: 'account' | 'org'; wallet_id: string; bucket: BeanBucket; delta: string; reason: string; item: string | null; note: string | null; actor_id: string | null; group_id: string | null }>(
          `SELECT wallet_kind, wallet_id, bucket, delta, reason, item, note, actor_id, group_id FROM bean_ledger WHERE ref = $1 AND reason IN ('use', 'refund')`,
          [charge],
        )
      ).rows;
      if (rows.some((r) => r.reason === 'refund')) return;
      for (const r of rows)
        await ledger({ kind: r.wallet_kind, id: r.wallet_id }, r.bucket, -cents(r.delta), 'refund', { item: r.item ?? undefined, note: r.note ?? undefined, actor: r.actor_id ?? undefined, group: r.group_id ?? undefined, ref: charge });
    });

  /** 兑换永久权益（目前只有群聊槽位） */
  function buy(accountId: string, item: string): Promise<{ ok: true } | { ok: false; error: string }> {
    return serial(async () => {
      const s = pricing.shop().find((x) => x.item === item);
      if (!s || !s.available) return { ok: false, error: '该权益暂未开放兑换' };
      const acct: BeanWallet = { kind: 'account', id: accountId };
      const price = s.beans * 100;
      const plan = await planLeftCents(acct);
      if (plan + (await ownCents(accountId)) < price) return { ok: false, error: `MESH豆不足：需要 ${s.beans} 豆` };
      const fromPlan = Math.min(plan, price);
      if (fromPlan) await ledger(acct, 'plan', -fromPlan, 'shop', { item });
      if (price - fromPlan) await ledger(acct, 'own', -(price - fromPlan), 'shop', { item });
      if (item === 'chat_group_slot') await db.query(`UPDATE accounts SET extra_chat_groups = extra_chat_groups + 1 WHERE id = $1`, [accountId]);
      return { ok: true };
    });
  }

  // ---------------- Mesh ID ----------------
  /** 顺序发放下一个编号：跳过保留号、已被使用（授予）和已作废的编号 */
  async function allocMeshId(): Promise<number> {
    let n = nextMeshId(num((await db.query<{ v: string }>(`SELECT value AS v FROM meta WHERE key = 'mesh_id_last'`)).rows[0]?.v) || MESH_ID_FIRST - 1);
    while ((await db.query(`SELECT 1 FROM accounts WHERE mesh_id = $1 UNION ALL SELECT 1 FROM meta WHERE key = $2`, [n, `mesh_id_retired:${n}`])).rows.length) n = nextMeshId(n);
    await db.query(`INSERT INTO meta (key, value) VALUES ('mesh_id_last', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [String(n)]);
    return n;
  }

  /** 给账号分配 Mesh ID（已有的不变） */
  const assignMeshId = (accountId: string) =>
    serial(async () => {
      const has = (await db.query<{ mesh_id: number | null }>(`SELECT mesh_id FROM accounts WHERE id = $1`, [accountId])).rows[0];
      if (!has || has.mesh_id) return has?.mesh_id ?? null;
      const n = await allocMeshId();
      await db.query(`UPDATE accounts SET mesh_id = $1 WHERE id = $2`, [n, accountId]);
      return n;
    });

  /** 启动时给还没有编号的账号按注册先后补发 */
  async function assignMeshIds() {
    for (const r of (await db.query<{ id: string }>(`SELECT id FROM accounts WHERE mesh_id IS NULL ORDER BY created_at, id`)).rows) await assignMeshId(r.id);
  }

  /** 授予指定编号（靓号、系统号）；原编号作废 */
  const grantMeshId = (accountId: string, n: number) =>
    serial(async () => {
      if (!Number.isInteger(n) || n < 1) return { ok: false as const, error: '编号无效' };
      const taken = (await db.query<{ id: string }>(`SELECT id FROM accounts WHERE mesh_id = $1`, [n])).rows[0];
      if (taken && taken.id !== accountId) return { ok: false as const, error: '该编号已被使用' };
      const old = (await db.query<{ mesh_id: number | null }>(`SELECT mesh_id FROM accounts WHERE id = $1`, [accountId])).rows[0];
      if (!old) return { ok: false as const, error: '账号不存在' };
      await db.query(`UPDATE accounts SET mesh_id = $1 WHERE id = $2`, [n, accountId]);
      // 原编号作废：记下来，不再分配
      if (old.mesh_id) await db.query(`INSERT INTO meta (key, value) VALUES ($1, 'retired') ON CONFLICT (key) DO NOTHING`, [`mesh_id_retired:${old.mesh_id}`]);
      return { ok: true as const, from: old.mesh_id, to: n };
    });

  // ---------------- 注册与邀请 ----------------
  /** 今天已获得的邀请奖励次数 */
  const rewardsToday = async (inviterId: string) =>
    num(
      (await db.query<{ n: string }>(`SELECT count(*) AS n FROM bean_ledger WHERE wallet_id = $1 AND reason IN ('invite_signup', 'invite_first_ai') AND created_at >= $2`, [inviterId, dayStart(now())]))
        .rows[0]?.n,
    );

  /** 新账号：Mesh ID、注册礼；带邀请码时记录邀请关系并奖励邀请人（受每日上限） */
  async function onRegister(accountId: string, displayName: string, inviteCode: string | null) {
    await assignMeshId(accountId);
    const gift = pricing.rules().signup;
    if (gift > 0) await serial(() => credit(accountId, gift, 'signup', { id: `signup-${accountId}` }));
    if (!inviteCode) return;
    // 个人邀请链接（mesh-<Mesh ID>）或群邀请链接（群邀请码）
    const personal = parsePersonalRef(inviteCode);
    const inv =
      personal !== null
        ? (await db.query<{ account_id: string | null; group_id: string | null }>(`SELECT id AS account_id, NULL AS group_id FROM accounts WHERE mesh_id = $1`, [personal])).rows[0]
        : (
            await db.query<{ account_id: string | null; group_id: string | null }>(`SELECT m.account_id, i.group_id FROM chat_invites i JOIN chat_members m ON m.id = i.created_by WHERE i.code = $1`, [inviteCode])
          ).rows[0];
    if (!inv?.account_id || inv.account_id === accountId) return;
    await serial(async () => {
      const capped = (await rewardsToday(inv.account_id!)) >= pricing.rules().inviteRewardsPerDay;
      await db.query(`INSERT INTO referrals (invitee_id, inviter_id, invite_code, group_id, created_at, signup_reward) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`, [
        accountId,
        inv.account_id,
        inviteCode,
        inv.group_id,
        now(),
        capped ? 'capped' : 'granted',
      ]);
      if (!capped && pricing.rules().inviteSignup > 0) await credit(inv.account_id!, pricing.rules().inviteSignup, 'invite_signup', { ref: accountId, note: displayName });
    });
  }

  /** 被邀请人首次得到 AI 的正常回复：奖励邀请人（每位被邀请人一次，受每日上限） */
  function onFirstAi(accountId: string) {
    return serial(async () => {
      const r = (await db.query<{ inviter_id: string }>(`SELECT inviter_id FROM referrals WHERE invitee_id = $1 AND first_ai_at IS NULL`, [accountId])).rows[0];
      if (!r) return;
      const capped = (await rewardsToday(r.inviter_id)) >= pricing.rules().inviteRewardsPerDay;
      await db.query(`UPDATE referrals SET first_ai_at = $2, ai_reward = $3 WHERE invitee_id = $1`, [accountId, now(), capped ? 'capped' : 'granted']);
      if (capped) return;
      const name = (await db.query<{ display_name: string }>(`SELECT display_name FROM accounts WHERE id = $1`, [accountId])).rows[0]?.display_name;
      if (pricing.rules().inviteFirstAi > 0) await credit(r.inviter_id, pricing.rules().inviteFirstAi, 'invite_first_ai', { ref: accountId, note: name });
    });
  }

  /**
   * 旧版次数包折算退回（启动时执行，做完后表里不再有剩余次数）：剩余次数 × 单价（四舍五入到分）。
   * 单价按最近一次买包的价格；没记下时按配置里现在的价格；都没有时退回最近一次买这个包花的豆。
   * 个人的退回自有豆，组织的退回组织套餐豆。items 为配置里现有的付费项目。
   */
  function convertPacks(items: { item: string; price: BeanPrice | null }[]) {
    return serial(async () => {
      const known = new Map(items.map((i) => [i.item, i.price]));
      const rows = (
        await db.query<{ wallet_kind: 'account' | 'org'; wallet_id: string; item: string; remaining: number; name: string | null; price_beans: number | null; price_uses: number | null }>(
          `SELECT wallet_kind, wallet_id, item, remaining, name, price_beans, price_uses FROM bean_packs WHERE remaining > 0`,
        )
      ).rows;
      let total = 0;
      for (const r of rows) {
        const key = [r.wallet_kind, r.wallet_id, r.item];
        const price = r.price_beans && r.price_uses ? { beans: r.price_beans, uses: r.price_uses } : known.get(r.item);
        let back: number;
        if (price) back = r.remaining * perUseCents(price);
        else {
          const last = (
            await db.query<{ n: string }>(
              `SELECT -sum(delta) AS n FROM bean_ledger WHERE wallet_kind = $1 AND wallet_id = $2 AND item = $3 AND reason = 'pack'
                 AND created_at = (SELECT max(created_at) FROM bean_ledger WHERE wallet_kind = $1 AND wallet_id = $2 AND item = $3 AND reason = 'pack')`,
              key,
            )
          ).rows[0];
          back = Math.max(1, cents(last?.n));
        }
        await ledger({ kind: r.wallet_kind, id: r.wallet_id }, r.wallet_kind === 'org' ? 'plan' : 'own', back, 'pack_refund', { item: r.item, note: r.name ? `${r.name} ×${r.remaining}` : `×${r.remaining}` });
        await db.query(`UPDATE bean_packs SET remaining = 0, updated_at = $4 WHERE wallet_kind = $1 AND wallet_id = $2 AND item = $3`, [...key, now()]);
        total += back;
      }
      return { packs: rows.length, beans: total / 100 };
    });
  }

  // ---------------- 查询 ----------------
  async function summary(accountId: string): Promise<BeansSummary> {
    const acct: BeanWallet = { kind: 'account', id: accountId };
    const a = (await db.query<{ mesh_id: number | null; extra_chat_groups: number; confirm_beans: string | null }>(`SELECT mesh_id, extra_chat_groups, confirm_beans FROM accounts WHERE id = $1`, [accountId])).rows[0];
    const prices = catalog();
    const nameOf = (item: string) => prices.find((p) => p.item === item)?.name ?? item;
    const ledgerRows = (
      await db.query<{ id: string; wallet_kind: 'account' | 'org'; bucket: BeanBucket; delta: string; reason: string; item: string | null; note: string | null; created_at: string }>(
        `SELECT * FROM bean_ledger WHERE (wallet_kind = 'account' AND wallet_id = $1) OR (wallet_kind = 'org' AND actor_id = $1) ORDER BY created_at DESC, seq DESC LIMIT 50`,
        [accountId],
      )
    ).rows.map(
      (r): BeanLedgerEntry => ({ id: r.id, wallet: r.wallet_kind, bucket: r.bucket, delta: cents(r.delta) / 100, reason: r.reason, item: r.item, note: r.note ?? (r.item ? nameOf(r.item) : null), created_at: Number(r.created_at) }),
    );
    const inv = (await db.query<{ n: string; a: string }>(`SELECT count(*) AS n, count(first_ai_at) AS a FROM referrals WHERE inviter_id = $1`, [accountId])).rows[0];
    return {
      mesh_id: a?.mesh_id ?? null,
      own: await own(accountId),
      plan: { monthly: await planMonthly(acct), left: await planLeft(acct) },
      ledger: ledgerRows,
      invite: { invited: num(inv?.n), activated: num(inv?.a), today: await rewardsToday(accountId), per_day: pricing.rules().inviteRewardsPerDay },
      rules: pricing.rules(),
      prices,
      shop: pricing.shop(),
      extra_chat_groups: a?.extra_chat_groups ?? 0,
      notices: await pricing.notices((await accountPlan(db, accountId, now())).tier),
      confirm_beans: a?.confirm_beans === null || a?.confirm_beans === undefined ? DEFAULT_CONFIRM_BEANS : Number(a.confirm_beans),
    };
  }

  /** 运营发放（豆，可为负数，用于扣回） */
  const grant = (accountId: string, delta: number, note: string, operatorId?: string) =>
    serial(() => ledger({ kind: 'account', id: accountId }, 'own', Math.round(delta * 100), 'admin', { note, actor: operatorId }));
  /** 管理员调整：扣减后余额不能为负（整个检查与写入在同一队列里完成） */
  const adjust = (accountId: string, delta: number, note: string, operatorId: string) =>
    serial(async () => {
      const cur = await ownCents(accountId);
      const d = Math.round(delta * 100);
      if (cur + d < 0) return { ok: false as const, own: cur / 100 };
      await ledger({ kind: 'account', id: accountId }, 'own', d, 'admin', { note, actor: operatorId });
      return { ok: true as const, own: (cur + d) / 100 };
    });

  return { use, refund, shortfall, convertPacks, buy, credit, grant, adjust, onRegister, onFirstAi, assignMeshId, assignMeshIds, grantMeshId, summary, own, planLeft };
}

export type BeanService = ReturnType<typeof beanService>;
