import type { Context, Hono } from 'hono';
import {
  DEFAULT_ROLE_SEED,
  GROUP_ROLES_MAX,
  ROLE_DESC_MAX,
  ROLE_PROMPT_MAX,
  ROLE_SEEDS,
  roleNameOk,
  roleNames,
  rolePromptOf,
  type AdminAiRole,
  type AdminAiRoleLog,
  type AdminAiRoles,
  type AiRoleDetail,
  type AiRoleSeed,
  type ChatAiRole,
  type Lang,
  type MyAiRoles,
} from '@meshwiki/schema';
import { authOf, type CloudCtx } from './cloud';
import { shareId } from './crypto';
import type { Db } from './db';
import { MINUTE } from './limit';
import { accountPlan, overLimit } from './plans';

/**
 * AI 角色（规则见 packages/schema/src/roles.ts）：
 * - 系统角色：owner_id 为空；出厂角色启动时写入（管理员没改过的随出厂内容升级）；管理员增删改查，改角色设定时版本号加 1；
 * - 个人角色：owner_id 为账号；定制系统角色为 base_id 指向它的个人行（只存角色设定，群主的群自动改用）；
 * - 群：chat_groups.ai_roles 为开启的角色 ID（空为只开启系统缺省角色），ai_default_role 为 @AI 时回答的角色。
 */

interface RoleRow {
  id: string;
  owner_id: string | null;
  seed_key: string | null;
  seed_rev: number | null;
  edited: boolean;
  base_id: string | null;
  base_version: number | null;
  copied_from: string | null;
  name_zh: string;
  name_en: string;
  desc_zh: string;
  desc_en: string;
  prompt_zh: string;
  prompt_en: string;
  color: string;
  version: number;
  status: 'active' | 'disabled';
  is_default: boolean;
  sort: number;
  copy_count: number;
  created_at: string | number;
  updated_at: string | number;
  updated_by: string | null;
}

/** 群里与角色有关的字段 */
export interface GroupRoleFields {
  created_by: string;
  ai_roles?: unknown;
  ai_default_role?: string | null;
}

/** 回答时用的角色：名称（按 AI 语言）与角色设定 */
export interface ResolvedRole {
  id: string;
  name: string;
  color: string;
  setting: string;
}

type Fail = { ok: false; error: string; status?: 400 | 402 | 403 | 404 };
type Result<T = object> = ({ ok: true } & T) | Fail;
const bad = (error: string, status: Fail['status'] = 400): Fail => ({ ok: false, error, status });

const COLOR = /^#[0-9a-fA-F]{6}$/;
const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max) : '');
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const toChat = (r: RoleRow, customized = false): ChatAiRole => ({
  id: r.id,
  name: r.name_zh,
  name_en: r.name_en,
  desc: r.desc_zh,
  desc_en: r.desc_en,
  color: r.color,
  kind: r.owner_id ? 'personal' : 'system',
  customized,
});

export function roleService(db: Db, now: () => number) {
  /** 写入 / 升级出厂角色；没有缺省角色时把出厂缺省角色设为缺省 */
  async function seed() {
    // 一次读出已有的出厂角色，缺的一条语句批量写入（建库、测试时启动更快）
    const rows = (await db.query<RoleRow>(`SELECT * FROM ai_roles WHERE seed_key IS NOT NULL OR id = ANY($1)`, [ROLE_SEEDS.map((s) => s.key)])).rows;
    const bySeed = new Map(rows.filter((r) => r.seed_key).map((r) => [r.seed_key!, r]));
    const taken = new Set(rows.map((r) => r.id));
    const missing = ROLE_SEEDS.map((s, i) => ({ s, i })).filter(({ s }) => !bySeed.has(s.key));
    if (missing.length) {
      const params: unknown[] = [];
      const values = missing.map(({ s, i }) => {
        const v = [taken.has(s.key) ? shareId(12) : s.key, s.key, s.rev, s.name.zh, s.name.en, s.desc.zh, s.desc.en, s.prompt.zh, s.prompt.en, s.color, i, now()];
        const at = params.length;
        params.push(...v);
        return `(${v.map((_, k) => `$${at + k + 1}`).join(', ')}, $${at + 12})`;
      });
      await db.query(`INSERT INTO ai_roles (id, seed_key, seed_rev, name_zh, name_en, desc_zh, desc_en, prompt_zh, prompt_en, color, sort, created_at, updated_at) VALUES ${values.join(', ')}`, params);
    }
    for (const s of ROLE_SEEDS) {
      const row = bySeed.get(s.key);
      if (row && !row.edited && (row.seed_rev ?? 0) < s.rev) await applySeed(row, s);
    }
    if (!(await db.query(`SELECT 1 FROM ai_roles WHERE owner_id IS NULL AND is_default AND status = 'active'`)).rows.length)
      await db.query(`UPDATE ai_roles SET is_default = (seed_key = $1) WHERE owner_id IS NULL`, [DEFAULT_ROLE_SEED]);
  }

  async function applySeed(row: RoleRow, s: AiRoleSeed) {
    const changed = row.prompt_zh !== s.prompt.zh || row.prompt_en !== s.prompt.en;
    await db.query(
      `UPDATE ai_roles SET name_zh = $2, name_en = $3, desc_zh = $4, desc_en = $5, prompt_zh = $6, prompt_en = $7, color = $8, seed_rev = $9, edited = false,
              version = version + $10, updated_at = $11 WHERE id = $1`,
      [row.id, s.name.zh, s.name.en, s.desc.zh, s.desc.en, s.prompt.zh, s.prompt.en, s.color, s.rev, changed ? 1 : 0, now()],
    );
  }

  const ready = seed().catch((e) => console.error('[roles]', e));

  const get = async (id: string) => (typeof id === 'string' && id.length <= 40 ? (await db.query<RoleRow>(`SELECT * FROM ai_roles WHERE id = $1`, [id])).rows[0] : undefined);
  const systemRows = async () => {
    await ready;
    return (await db.query<RoleRow>(`SELECT * FROM ai_roles WHERE owner_id IS NULL ORDER BY sort, created_at`)).rows;
  };
  async function systemDefault(): Promise<RoleRow> {
    const rows = (await systemRows()).filter((r) => r.status === 'active');
    return rows.find((r) => r.is_default) ?? rows[0]!;
  }
  /** 账号定制过的系统角色（base_id → 定制行） */
  async function customsOf(accountId: string) {
    const rows = (await db.query<RoleRow>(`SELECT * FROM ai_roles WHERE owner_id = $1 AND base_id IS NOT NULL`, [accountId])).rows;
    return new Map(rows.map((r) => [r.base_id!, r]));
  }
  const personalRows = async (accountId: string) => (await db.query<RoleRow>(`SELECT * FROM ai_roles WHERE owner_id = $1 AND base_id IS NULL ORDER BY created_at`, [accountId])).rows;

  const groupIds = (g: GroupRoleFields): string[] | null => (Array.isArray(g.ai_roles) ? (g.ai_roles as unknown[]).filter((x): x is string => typeof x === 'string') : typeof g.ai_roles === 'string' ? (JSON.parse(g.ai_roles) as string[]) : null);

  /** 群里开启的角色（按开启顺序；停用、删除的跳过）与 @AI 时回答的角色；至少有系统缺省角色 */
  async function groupRoles(g: GroupRoleFields): Promise<{ roles: (ChatAiRole & { row: RoleRow; custom?: RoleRow })[]; defaultId: string }> {
    const def = await systemDefault();
    const ids = groupIds(g) ?? [def.id];
    const rows = ids.length ? (await db.query<RoleRow>(`SELECT * FROM ai_roles WHERE id = ANY($1)`, [ids])).rows : [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    const customs = await customsOf(g.created_by);
    const roles: (ChatAiRole & { row: RoleRow; custom?: RoleRow })[] = [];
    for (const id of ids) {
      const r = byId.get(id);
      if (!r || r.base_id) continue;
      if (r.owner_id === null ? r.status !== 'active' : r.owner_id !== g.created_by) continue;
      const custom = r.owner_id === null ? customs.get(r.id) : undefined;
      roles.push({ ...toChat(r, !!custom), row: r, custom });
    }
    if (!roles.length) roles.push({ ...toChat(def, customs.has(def.id)), row: def, custom: customs.get(def.id) });
    const defaultId = roles.find((r) => r.id === g.ai_default_role)?.id ?? roles.find((r) => r.id === def.id)?.id ?? roles[0]!.id;
    return { roles, defaultId };
  }

  /** 群详情用：开启的角色（不含提示词）与缺省角色 */
  async function groupView(g: GroupRoleFields): Promise<{ ai_roles: ChatAiRole[]; ai_default_role: string }> {
    const { roles, defaultId } = await groupRoles(g);
    return { ai_roles: roles.map(({ row: _r, custom: _c, ...x }) => x), ai_default_role: defaultId };
  }

  const settingOf = (r: RoleRow, custom: RoleRow | undefined, lang: Lang) => (custom ? custom.prompt_zh : r.owner_id ? r.prompt_zh : lang === 'en' && r.prompt_en ? r.prompt_en : r.prompt_zh);
  const nameOf = (r: RoleRow, lang: Lang) => (lang === 'en' && r.name_en ? r.name_en : r.name_zh);

  /** 回答时用的角色：target 为角色 ID（不在群里开启时用缺省角色）或 'ai'（缺省角色） */
  async function resolve(g: GroupRoleFields, target: string | null | undefined, lang: Lang): Promise<ResolvedRole> {
    const { roles, defaultId } = await groupRoles(g);
    const r = roles.find((x) => x.id === target) ?? roles.find((x) => x.id === defaultId)!;
    return { id: r.id, name: nameOf(r.row, lang), color: r.row.color, setting: settingOf(r.row, r.custom, lang) };
  }

  /** 角色详情（mine：查看者自己的角色；custom：查看者对系统角色的定制） */
  async function detail(r: RoleRow, viewer: string | null, custom?: RoleRow): Promise<AiRoleDetail> {
    const base = { ...toChat(r, !!custom) };
    if (r.owner_id === null)
      return {
        ...base,
        prompt: custom ? custom.prompt_zh : r.prompt_zh,
        prompt_en: custom ? '' : r.prompt_en,
        default_prompt: r.prompt_zh,
        default_prompt_en: r.prompt_en,
        outdated: custom ? (custom.base_version ?? 0) < r.version : false,
      };
    const author = (await db.query<{ display_name: string }>(`SELECT display_name FROM accounts WHERE id = $1`, [r.owner_id])).rows[0]?.display_name ?? '';
    const from = r.copied_from ? await get(r.copied_from) : undefined;
    return { ...base, prompt: r.prompt_zh, prompt_en: '', author, copy_count: r.copy_count, mine: r.owner_id === viewer, copied_from: from ? from.name_zh : r.copied_from ? '' : null };
  }

  /** 群成员查看本群开启的角色（含提示词，群主的定制版本） */
  async function groupDetails(g: GroupRoleFields, viewer: string | null): Promise<AiRoleDetail[]> {
    const { roles } = await groupRoles(g);
    return Promise.all(roles.map((r) => detail(r.row, viewer, r.custom)));
  }

  /** 我的角色库：系统角色（含我的定制）与我的个人角色 */
  async function mine(accountId: string): Promise<MyAiRoles> {
    const customs = await customsOf(accountId);
    const system = await Promise.all((await systemRows()).filter((r) => r.status === 'active').map((r) => detail(r, accountId, customs.get(r.id))));
    const own = await Promise.all((await personalRows(accountId)).map((r) => detail(r, accountId)));
    const plan = await accountPlan(db, accountId, now());
    return { system, mine: own, limit: { used: own.length, max: plan.def.limits.aiRoles } };
  }

  /** 个人角色的名称：可识别、不与系统角色重名、不与自己的其他角色重名 */
  async function checkName(accountId: string, name: string, self?: string): Promise<string | null> {
    if (!roleNameOk(name)) return `角色名称应为 1–24 个字，不能包含 @，也不能叫 AI`;
    const sys = (await systemRows()).filter((r) => r.status === 'active');
    if (sys.some((r) => roleNames({ name: r.name_zh, name_en: r.name_en }).some((n) => sameName(n, name)))) return `“${name}”是系统角色的名称，请换一个`;
    if ((await personalRows(accountId)).some((r) => r.id !== self && sameName(r.name_zh, name))) return `你已经有名为“${name}”的角色`;
    return null;
  }

  async function overRoleLimit(accountId: string) {
    return overLimit(await accountPlan(db, accountId, now()), 'aiRoles', (await personalRows(accountId)).length);
  }

  function fieldsOf(j: Record<string, unknown>) {
    return { name: clean(j.name, 40), desc: clean(j.desc, ROLE_DESC_MAX), prompt: clean(j.prompt, ROLE_PROMPT_MAX + 1), color: typeof j.color === 'string' && COLOR.test(j.color) ? j.color : null };
  }

  async function createPersonal(accountId: string, j: Record<string, unknown>): Promise<Result<{ role: AiRoleDetail }> | (ReturnType<typeof overLimit> & object)> {
    const over = await overRoleLimit(accountId);
    if (over) return over;
    const f = fieldsOf(j);
    const e = (await checkName(accountId, f.name)) ?? checkPrompt(f.prompt);
    if (e) return bad(e);
    const id = shareId(12);
    await db.query(`INSERT INTO ai_roles (id, owner_id, name_zh, desc_zh, prompt_zh, color, created_at, updated_at, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $2)`, [
      id,
      accountId,
      f.name,
      f.desc,
      f.prompt,
      f.color ?? '#475569',
      now(),
    ]);
    return { ok: true, role: await detail((await get(id))!, accountId) };
  }

  const checkPrompt = (p: string) => (!p ? '请填写角色设定' : p.length > ROLE_PROMPT_MAX ? `角色设定最多 ${ROLE_PROMPT_MAX} 字` : null);

  async function updatePersonal(accountId: string, id: string, j: Record<string, unknown>): Promise<Result<{ role: AiRoleDetail }>> {
    const r = await get(id);
    if (!r || r.owner_id !== accountId || r.base_id) return bad('角色不存在', 404);
    const f = fieldsOf(j);
    const name = j.name === undefined ? r.name_zh : f.name;
    const prompt = j.prompt === undefined ? r.prompt_zh : f.prompt;
    const e = (await checkName(accountId, name, id)) ?? checkPrompt(prompt);
    if (e) return bad(e);
    await db.query(`UPDATE ai_roles SET name_zh = $2, desc_zh = $3, prompt_zh = $4, color = $5, version = version + $6, updated_at = $7, updated_by = $8 WHERE id = $1`, [
      id,
      name,
      j.desc === undefined ? r.desc_zh : f.desc,
      prompt,
      f.color ?? r.color,
      prompt !== r.prompt_zh ? 1 : 0,
      now(),
      accountId,
    ]);
    return { ok: true, role: await detail((await get(id))!, accountId) };
  }

  async function deletePersonal(accountId: string, id: string): Promise<Result> {
    const r = await get(id);
    if (!r || r.owner_id !== accountId || r.base_id) return bad('角色不存在', 404);
    await db.query(`DELETE FROM ai_roles WHERE id = $1`, [id]);
    return { ok: true };
  }

  /** 定制系统角色（只改角色设定）；prompt 为 null 时恢复默认（删除定制） */
  async function customize(accountId: string, sysId: string, prompt: string | null): Promise<Result<{ role: AiRoleDetail }>> {
    const r = await get(sysId);
    if (!r || r.owner_id !== null || r.status !== 'active') return bad('角色不存在', 404);
    if (prompt === null) {
      await db.query(`DELETE FROM ai_roles WHERE owner_id = $1 AND base_id = $2`, [accountId, sysId]);
    } else {
      const p = clean(prompt, ROLE_PROMPT_MAX + 1);
      const e = checkPrompt(p);
      if (e) return bad(e);
      await db.query(
        `INSERT INTO ai_roles (id, owner_id, base_id, base_version, prompt_zh, created_at, updated_at, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $6, $2)
         ON CONFLICT (owner_id, base_id) WHERE base_id IS NOT NULL DO UPDATE SET prompt_zh = $5, base_version = $4, updated_at = $6`,
        [shareId(12), accountId, sysId, r.version, p, now()],
      );
    }
    return { ok: true, role: await detail(r, accountId, (await customsOf(accountId)).get(sysId)) };
  }

  /** 收藏（复制）一个角色到我的角色库：系统角色或别人的个人角色；名称重复时加序号 */
  async function copy(accountId: string, id: string, lang: Lang): Promise<Result<{ role: AiRoleDetail }> | (ReturnType<typeof overLimit> & object)> {
    const r = await get(id);
    if (!r || r.base_id || (r.owner_id === null && r.status !== 'active')) return bad('角色不存在', 404);
    const over = await overRoleLimit(accountId);
    if (over) return over;
    const baseName = (r.owner_id === null ? (lang === 'en' && r.name_en ? r.name_en : r.name_zh) : r.name_zh).slice(0, 14);
    let name = baseName;
    for (let i = 2; (await checkName(accountId, name)) && i < 100; i++) name = `${baseName}${i}`;
    if (await checkName(accountId, name)) return bad('角色名称重复，请先修改已有角色的名称');
    const nid = shareId(12);
    await db.query(
      `INSERT INTO ai_roles (id, owner_id, copied_from, name_zh, desc_zh, prompt_zh, color, created_at, updated_at, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $2)`,
      [nid, accountId, r.id, name, r.owner_id === null && lang === 'en' && r.desc_en ? r.desc_en : r.desc_zh, r.owner_id === null ? rolePromptOf({ prompt: r.prompt_zh, prompt_en: r.prompt_en }, lang) : r.prompt_zh, r.color, now()],
    );
    if (r.owner_id && r.owner_id !== accountId) await db.query(`UPDATE ai_roles SET copy_count = copy_count + 1 WHERE id = $1`, [r.id]);
    return { ok: true, role: await detail((await get(nid))!, accountId) };
  }

  /** 查看任一角色（分享链接）：系统角色、个人角色；定制行不可直接查看 */
  async function view(id: string, viewer: string | null): Promise<AiRoleDetail | null> {
    const r = await get(id);
    if (!r || r.base_id || (r.owner_id === null && r.status !== 'active')) return null;
    return detail(r, viewer, r.owner_id === null && viewer ? (await customsOf(viewer)).get(r.id) : undefined);
  }

  /** 校验群主为群选择的角色：系统角色（启用）或群主自己的个人角色；名称不能重复；缺省角色须在其中 */
  async function checkGroup(g: GroupRoleFields, ids: unknown, def: unknown): Promise<Result<{ ids: string[]; def: string; names: string[]; defName: string }>> {
    if (!Array.isArray(ids) || !ids.length || ids.some((x) => typeof x !== 'string')) return bad('请至少开启一个 AI 角色');
    const list = [...new Set(ids as string[])];
    if (list.length > GROUP_ROLES_MAX) return bad(`一个群最多开启 ${GROUP_ROLES_MAX} 个 AI 角色`);
    const rows = (await db.query<RoleRow>(`SELECT * FROM ai_roles WHERE id = ANY($1)`, [list])).rows;
    const byId = new Map(rows.map((r) => [r.id, r]));
    const seen: string[] = [];
    const names: string[] = [];
    for (const id of list) {
      const r = byId.get(id);
      if (!r || r.base_id || (r.owner_id === null ? r.status !== 'active' : r.owner_id !== g.created_by)) return bad('角色不存在或不可用');
      const ns = roleNames({ name: r.name_zh, name_en: r.name_en });
      const dup = ns.find((n) => seen.some((x) => sameName(x, n)));
      if (dup) return bad(`有两个角色都叫“${dup}”，请先改名`);
      seen.push(...ns);
      names.push(r.name_zh);
    }
    const d = typeof def === 'string' && list.includes(def) ? def : list[0]!;
    return { ok: true, ids: list, def: d, names, defName: byId.get(d)!.name_zh };
  }

  // ---------------- 管理后台 ----------------

  async function adminView(): Promise<AdminAiRoles> {
    const rows = await systemRows();
    const groupsUsing = new Map<string, number>();
    const nullGroups = Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM chat_groups WHERE dissolved_at IS NULL AND ai_roles IS NULL`)).rows[0]?.n ?? 0);
    for (const r of (
      await db.query<{ id: string; n: string }>(`SELECT e.id, count(*) AS n FROM chat_groups g, jsonb_array_elements_text(g.ai_roles) AS e(id) WHERE g.dissolved_at IS NULL AND g.ai_roles IS NOT NULL GROUP BY e.id`)
    ).rows)
      groupsUsing.set(r.id, Number(r.n));
    const customs = new Map((await db.query<{ base_id: string; n: string }>(`SELECT base_id, count(*) AS n FROM ai_roles WHERE base_id IS NOT NULL GROUP BY base_id`)).rows.map((r) => [r.base_id, Number(r.n)]));
    const calls = new Map(
      (
        await db.query<{ role: string; n: string }>(`SELECT props->>'role' AS role, count(*) AS n FROM events WHERE name = 'group_ai_mention' AND created_at >= $1 AND props ? 'role' GROUP BY 1`, [now() - 30 * 86_400_000])
      ).rows.map((r) => [r.role, Number(r.n)]),
    );
    const roles: AdminAiRole[] = rows.map((r) => ({
      id: r.id,
      seed_key: r.seed_key,
      name_zh: r.name_zh,
      name_en: r.name_en,
      desc_zh: r.desc_zh,
      desc_en: r.desc_en,
      prompt_zh: r.prompt_zh,
      prompt_en: r.prompt_en,
      color: r.color,
      version: r.version,
      status: r.status,
      is_default: r.is_default,
      edited: !!r.seed_key && r.edited,
      groups: (groupsUsing.get(r.id) ?? 0) + (r.is_default ? nullGroups : 0),
      customs: customs.get(r.id) ?? 0,
      calls_30d: calls.get(r.id) ?? 0,
      updated_at: Number(r.updated_at),
    }));
    const log: AdminAiRoleLog[] = (
      await db.query<{ role_id: string; name: string; action: AdminAiRoleLog['action']; reason: string; operator: string | null; created_at: string }>(
        `SELECT l.role_id, l.name, l.action, l.reason, a.email AS operator, l.created_at FROM ai_role_log l LEFT JOIN accounts a ON a.id = l.operator ORDER BY l.seq DESC LIMIT 50`,
      )
    ).rows.map((r) => ({ ...r, created_at: Number(r.created_at) }));
    return { roles, log };
  }

  const snapshot = (r: RoleRow) => ({ name_zh: r.name_zh, name_en: r.name_en, desc_zh: r.desc_zh, desc_en: r.desc_en, prompt_zh: r.prompt_zh, prompt_en: r.prompt_en, color: r.color, status: r.status, is_default: r.is_default });
  async function log(r: RoleRow, action: AdminAiRoleLog['action'], reason: string, operator: string, after: RoleRow | null) {
    await db.query(`INSERT INTO ai_role_log (role_id, name, action, reason, operator, before, after, created_at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8)`, [
      r.id,
      (after ?? r).name_zh,
      action,
      reason,
      operator,
      JSON.stringify(snapshot(r)),
      after ? JSON.stringify(snapshot(after)) : null,
      now(),
    ]);
  }

  /** 系统角色的内容：中文名称和角色设定必填；名称不能与其他系统角色重名 */
  async function adminFields(j: Record<string, unknown>, cur: RoleRow | null): Promise<Result<{ f: Pick<RoleRow, 'name_zh' | 'name_en' | 'desc_zh' | 'desc_en' | 'prompt_zh' | 'prompt_en' | 'color'> }>> {
    const pick = (k: keyof RoleRow, max: number) => (j[k] === undefined ? ((cur?.[k] as string | undefined) ?? '') : clean(j[k], max));
    const f = {
      name_zh: pick('name_zh', 40),
      name_en: pick('name_en', 40),
      desc_zh: pick('desc_zh', ROLE_DESC_MAX),
      desc_en: pick('desc_en', ROLE_DESC_MAX),
      prompt_zh: pick('prompt_zh', ROLE_PROMPT_MAX + 1),
      prompt_en: pick('prompt_en', ROLE_PROMPT_MAX + 1),
      color: typeof j.color === 'string' && COLOR.test(j.color) ? j.color : (cur?.color ?? '#7c3aed'),
    };
    if (!roleNameOk(f.name_zh) || (f.name_en && !roleNameOk(f.name_en))) return bad('角色名称应为 1–24 个字，不能包含 @，也不能叫 AI');
    const e = checkPrompt(f.prompt_zh) ?? (f.prompt_en.length > ROLE_PROMPT_MAX ? `角色设定最多 ${ROLE_PROMPT_MAX} 字` : null);
    if (e) return bad(e);
    const mine = roleNames({ name: f.name_zh, name_en: f.name_en });
    for (const r of await systemRows()) {
      if (r.id === cur?.id) continue;
      const dup = mine.find((n) => roleNames({ name: r.name_zh, name_en: r.name_en }).some((x) => sameName(x, n)));
      if (dup) return bad(`已有名为“${dup}”的系统角色`);
    }
    return { ok: true, f };
  }

  async function adminCreate(j: Record<string, unknown>, reason: string, operator: string): Promise<Result> {
    const v = await adminFields(j, null);
    if (!v.ok) return v;
    const id = shareId(12);
    const sort = Number((await db.query<{ n: number | null }>(`SELECT max(sort) AS n FROM ai_roles WHERE owner_id IS NULL`)).rows[0]?.n ?? 0) + 1;
    const f = v.f;
    await db.query(
      `INSERT INTO ai_roles (id, name_zh, name_en, desc_zh, desc_en, prompt_zh, prompt_en, color, sort, created_at, updated_at, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10, $11)`,
      [id, f.name_zh, f.name_en, f.desc_zh, f.desc_en, f.prompt_zh, f.prompt_en, f.color, sort, now(), operator],
    );
    const r = (await get(id))!;
    await log(r, 'create', reason, operator, r);
    return { ok: true };
  }

  /** 修改系统角色：内容（改角色设定时版本加 1）、启用 / 停用、设为缺省 */
  async function adminUpdate(id: string, j: Record<string, unknown>, reason: string, operator: string): Promise<Result> {
    const r = await get(id);
    if (!r || r.owner_id !== null) return bad('角色不存在', 404);
    const content = ['name_zh', 'name_en', 'desc_zh', 'desc_en', 'prompt_zh', 'prompt_en', 'color'].some((k) => j[k] !== undefined);
    if (content) {
      const v = await adminFields(j, r);
      if (!v.ok) return v;
      const f = v.f;
      const promptChanged = f.prompt_zh !== r.prompt_zh || f.prompt_en !== r.prompt_en;
      await db.query(
        `UPDATE ai_roles SET name_zh = $2, name_en = $3, desc_zh = $4, desc_en = $5, prompt_zh = $6, prompt_en = $7, color = $8, version = version + $9, edited = (seed_key IS NOT NULL), updated_at = $10, updated_by = $11 WHERE id = $1`,
        [id, f.name_zh, f.name_en, f.desc_zh, f.desc_en, f.prompt_zh, f.prompt_en, f.color, promptChanged ? 1 : 0, now(), operator],
      );
      await log(r, 'update', reason, operator, (await get(id))!);
    }
    if (j.status === 'active' || j.status === 'disabled') {
      const cur = (await get(id))!;
      if (j.status !== cur.status) {
        if (j.status === 'disabled' && cur.is_default) return bad('新群缺省角色不能停用，请先把别的角色设为缺省');
        await db.query(`UPDATE ai_roles SET status = $2, updated_at = $3, updated_by = $4 WHERE id = $1`, [id, j.status, now(), operator]);
        await log(cur, j.status === 'disabled' ? 'disable' : 'enable', reason, operator, (await get(id))!);
      }
    }
    if (j.is_default === true) {
      const cur = (await get(id))!;
      if (!cur.is_default) {
        if (cur.status !== 'active') return bad('请先启用这个角色');
        await db.query(`UPDATE ai_roles SET is_default = (id = $1) WHERE owner_id IS NULL`, [id]);
        await log(cur, 'default', reason, operator, (await get(id))!);
      }
    }
    return { ok: true };
  }

  /** 出厂角色恢复出厂内容 */
  async function adminReset(id: string, reason: string, operator: string): Promise<Result> {
    const r = await get(id);
    const s = r?.seed_key ? ROLE_SEEDS.find((x) => x.key === r.seed_key) : undefined;
    if (!r || !s) return bad('只有出厂角色可以恢复出厂提示词', 404);
    await applySeed(r, s);
    await db.query(`UPDATE ai_roles SET updated_by = $2 WHERE id = $1`, [id, operator]);
    await log(r, 'reset', reason, operator, (await get(id))!);
    return { ok: true };
  }

  /** 删除系统角色：没有群开启、没有用户定制才能删除，否则只能停用 */
  async function adminDelete(id: string, reason: string, operator: string): Promise<Result> {
    const r = await get(id);
    if (!r || r.owner_id !== null) return bad('角色不存在', 404);
    if (r.is_default) return bad('新群缺省角色不能删除');
    const v = (await adminView()).roles.find((x) => x.id === id)!;
    if (v.groups || v.customs) return bad(`还有 ${v.groups} 个群开启、${v.customs} 位用户定制了这个角色，只能停用`);
    await db.query(`DELETE FROM ai_roles WHERE id = $1`, [id]);
    await log(r, 'delete', reason, operator, null);
    return { ok: true };
  }

  return { ready, groupRoles, groupView, groupDetails, resolve, checkGroup, mine, view, createPersonal, updatePersonal, deletePersonal, customize, copy, adminView, adminCreate, adminUpdate, adminReset, adminDelete };
}

export type RoleService = ReturnType<typeof roleService>;

/** 我的 AI 角色（/v1/chat/roles）：查看、新建、修改、删除、定制系统角色、收藏 */
export function registerRoleRoutes(app: Hono, ctx: CloudCtx) {
  const { db, now, limiter } = ctx;
  const roles = ctx.roles;
  const send = (c: Context, r: { ok: true } | { ok: false; error: string; status?: number } | { code: 'plan_limit' }, ok: () => unknown) => {
    if ('code' in r) return c.json(r, 402);
    if (!r.ok) return c.json({ error: r.error }, (r.status ?? 400) as 400);
    return c.json(ok());
  };
  const signedIn = async (c: Context, mutating: boolean) => {
    const a = await authOf(db, now(), c, mutating);
    if (!a) return c.json({ error: '请先登录' }, 401);
    if (mutating && !limiter.hit(`roles:${a.account_id}`, 60, MINUTE, now())) return ctx.tooMany(c);
    return a;
  };
  const langOf = (v: unknown): Lang => (v === 'en' ? 'en' : 'zh');

  app.get('/v1/chat/roles', async (c) => {
    const a = await signedIn(c, false);
    if (a instanceof Response) return a;
    return c.json(await roles.mine(a.account_id));
  });
  app.post('/v1/chat/roles', async (c) => {
    const a = await signedIn(c, true);
    if (a instanceof Response) return a;
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const r = await roles.createPersonal(a.account_id, body.json);
    return send(c, r, () => ('role' in r ? { role: r.role } : {}));
  });
  /** 查看一个角色（分享链接；不需要登录） */
  app.get('/v1/chat/roles/:id', async (c) => {
    const a = await authOf(db, now(), c, false);
    const r = await roles.view(c.req.param('id'), a?.account_id ?? null);
    return r ? c.json({ role: r }) : c.json({ error: '角色不存在' }, 404);
  });
  app.put('/v1/chat/roles/:id', async (c) => {
    const a = await signedIn(c, true);
    if (a instanceof Response) return a;
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const r = await roles.updatePersonal(a.account_id, c.req.param('id'), body.json);
    return send(c, r, () => ('role' in r ? { role: r.role } : {}));
  });
  app.delete('/v1/chat/roles/:id', async (c) => {
    const a = await signedIn(c, true);
    if (a instanceof Response) return a;
    const r = await roles.deletePersonal(a.account_id, c.req.param('id'));
    return send(c, r, () => ({ ok: true }));
  });
  /** 定制系统角色（prompt）；DELETE 为恢复默认 */
  app.put('/v1/chat/roles/:id/custom', async (c) => {
    const a = await signedIn(c, true);
    if (a instanceof Response) return a;
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const r = await roles.customize(a.account_id, c.req.param('id'), typeof body.json.prompt === 'string' ? body.json.prompt : '');
    return send(c, r, () => ('role' in r ? { role: r.role } : {}));
  });
  app.delete('/v1/chat/roles/:id/custom', async (c) => {
    const a = await signedIn(c, true);
    if (a instanceof Response) return a;
    const r = await roles.customize(a.account_id, c.req.param('id'), null);
    return send(c, r, () => ('role' in r ? { role: r.role } : {}));
  });
  /** 收藏到我的角色（复制一份；lang 决定复制系统角色的哪种语言版本） */
  app.post('/v1/chat/roles/:id/copy', async (c) => {
    const a = await signedIn(c, true);
    if (a instanceof Response) return a;
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const r = await roles.copy(a.account_id, c.req.param('id'), langOf(body.json.lang));
    return send(c, r, () => ('role' in r ? { role: r.role } : {}));
  });
}
