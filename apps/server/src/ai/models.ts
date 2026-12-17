import type { Context, Hono } from 'hono';
import { isIP } from 'node:net';
import { AI_MODELS_MAX, AI_PRESETS, NOTES_MODEL_CHAT, NOTES_MODEL_PLATFORM, platformIdOf, type AiModelInfo, type BeanPrice, type ChatAiModel, type ModelPreset, type PlatformModelInfo } from '@meshwiki/schema';
import type { PlatformModel } from './index';
import { authOf, type CloudCtx } from '../cloud';
import { shareId } from '../crypto';
import { HOUR } from '../limit';
import type { Sealer } from '../secret';
import { chainLlm, openAiLlm, type LlmProvider } from './llm';

/**
 * 用户自备的大模型（BYOK）：账号下保存若干套“地址 + 模型 + API Key”，群主为群选择其中一套。
 * - API Key 加密保存，接口只返回末 4 位；
 * - 地址须为 https，且不能指向本机或内网（防止借服务器访问内部网络）；
 * - 用自备模型的 AI 回复与纪要不计入套餐次数。
 */

export interface ModelRow {
  id: string;
  account_id: string;
  name: string;
  preset: string;
  base_url: string;
  model: string;
  api_key_enc: string;
  key_hint: string;
  extra_body: Record<string, unknown> | string | null;
  last_test: AiModelInfo['last_test'] | string | null;
  created_at: string | number;
  updated_at: string | number;
}

export type MakeLlm = (cfg: { baseUrl: string; apiKey: string; model: string; extraBody?: Record<string, unknown> }) => LlmProvider;
export const defaultMakeLlm: MakeLlm = (cfg) => openAiLlm({ ...cfg, timeoutMs: 60_000 });

const json = <T,>(v: T | string | null): T | null => (typeof v === 'string' ? (JSON.parse(v) as T) : v);

/** 地址检查：https，且主机不是本机、内网或链路本地地址 */
export function checkBaseUrl(raw: unknown): { ok: true; url: string } | { ok: false; error: string } {
  if (typeof raw !== 'string' || !raw.trim()) return { ok: false, error: '请填写接口地址' };
  // 预设地址中的占位符（如 Cloudflare 的 <ACCOUNT_ID>）未替换
  const placeholder = /<[^>]*>/.exec(raw)?.[0];
  if (placeholder) return { ok: false, error: `请把接口地址中的 ${placeholder} 换成你自己的信息` };
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { ok: false, error: '接口地址格式不正确' };
  }
  if (u.protocol !== 'https:') return { ok: false, error: '接口地址须以 https:// 开头' };
  if (u.username || u.password) return { ok: false, error: '接口地址不能包含用户名或密码' };
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.') && !isIP(host)) {
    return { ok: false, error: '接口地址不能指向本机或内网' };
  }
  const v = isIP(host);
  if (v === 4) {
    const [a, b] = host.split('.').map(Number) as [number, number];
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224) {
      return { ok: false, error: '接口地址不能指向本机或内网' };
    }
  } else if (v === 6) {
    if (host === '::1' || host === '::' || /^f[cd]/.test(host) || /^fe[89ab]/.test(host) || host.startsWith('::ffff:')) return { ok: false, error: '接口地址不能指向本机或内网' };
  }
  return { ok: true, url: u.toString().replace(/\/$/, '') };
}

const keyHint = (k: string) => (k.length <= 8 ? '****' : `…${k.slice(-4)}`);

/** 群的模型设置：群主自备模型（ai_model_id），否则为平台模型（platform_model，空为平台缺省） */
export interface GroupModelRef {
  ai_model_id?: string | null;
  platform_model?: string | null;
  created_by: string;
  /** 组织群按组织套餐取模型组合 */
  org_id?: string | null;
}

/** 生成纪要时按哪个模型设置解析：未单独设置时与对话一致 */
export function notesModelOf(group: { ai_model_id?: string | null; platform_model?: string | null; notes_model_id: string; created_by: string; org_id?: string | null }): GroupModelRef {
  const id = group.notes_model_id;
  const base = { created_by: group.created_by, org_id: group.org_id ?? null };
  if (id === NOTES_MODEL_CHAT) return { ...base, ai_model_id: group.ai_model_id, platform_model: group.platform_model };
  if (id === NOTES_MODEL_PLATFORM) return { ...base, ai_model_id: null, platform_model: null };
  const pid = platformIdOf(id);
  return pid ? { ...base, ai_model_id: null, platform_model: pid } : { ...base, ai_model_id: id, platform_model: null };
}

/** 模型用于哪项功能（各自定价） */
export type ModelUse = 'chat' | 'notes';

/** 平台提供的模型（服务器配置） */
export interface PlatformModels {
  models: PlatformModel[];
  defaultId: string | null;
}

/**
 * 群用的模型：解析为可调用的大模型（带缓存），以及群成员可见的说明。
 * presetOf：群所属套餐的模型组合（见 schema 的 ModelPreset）；没有时按平台缺省模型。
 * - 群主没选（平台默认）或选的模型不在本档可选范围里：用组合的缺省对话模型，出错或限流时依次换组合里的备用；
 *   组合里的模型对本档用户不扣豆（平台承担），纪要为平台默认时用组合的重活模型；
 * - 群主选了付费平台模型：按价扣豆，豆不够时降级到组合的缺省模型。
 */
export function modelResolver(
  db: CloudCtx['db'],
  seal: Sealer,
  platform: PlatformModels,
  makeLlm: MakeLlm,
  presetOf?: (group: GroupModelRef) => Promise<ModelPreset | null>,
) {
  const cache = new Map<string, { stamp: number; llm: LlmProvider }>();
  const byId = (id: string | null | undefined) => (id ? platform.models.find((m) => m.id === id) : undefined);
  /** 平台缺省模型（没有组合时） */
  const platformDefault = () => byId(platform.defaultId) ?? platform.models[0];
  /** 平台模型用于某项功能的价格：对话（@AI）或生成纪要，两者分别定价 */
  const priceFor = (p: PlatformModel, use: ModelUse) => (use === 'notes' && p.notesPrice !== undefined ? p.notesPrice : p.price) ?? null;
  const presetFor = async (group: GroupModelRef): Promise<ModelPreset> => (await presetOf?.(group)) ?? { chat: platform.defaultId ? [platform.defaultId] : [], plan: null, vision: [], polish: null, allowed: [] };
  /** 组合的对话模型（缺省在前，其余为备用） */
  const chainOf = (preset: ModelPreset) => {
    const list = preset.chat.map(byId).filter((m): m is PlatformModel => !!m);
    const d = platformDefault();
    return list.length ? list : d ? [d] : [];
  };
  const allows = (preset: ModelPreset, id: string) => !preset.allowed.length || preset.allowed.includes(id);
  /** 群选的平台模型（在本档可选范围里才算）；没选或不可用为 undefined */
  const chosenOf = (preset: ModelPreset, id: string | null | undefined) => {
    const m = byId(id);
    return m && allows(preset, m.id) ? m : undefined;
  };
  /** 按组合的平台模型：主模型 + 备用（同一个只出现一次） */
  const chained = (main: PlatformModel, rest: PlatformModel[]) => chainLlm([main, ...rest.filter((m) => m !== main)].map((m) => m.llm));

  async function rowFor(group: GroupModelRef): Promise<ModelRow | undefined> {
    if (!group.ai_model_id) return undefined;
    // 只认群创建者（群主）自己的模型
    return (await db.query<ModelRow>(`SELECT * FROM ai_models WHERE id = $1 AND account_id = $2`, [group.ai_model_id, group.created_by])).rows[0];
  }

  /** 平台模型的选择：群选的（付费的按价）或组合给的（不扣豆）；纪要为平台默认时用重活模型 */
  async function pick(group: GroupModelRef, use: ModelUse) {
    const preset = await presetFor(group);
    const chain = chainOf(preset);
    // 群主选的正好是组合的缺省模型：与平台默认相同（不扣豆）
    const picked = chosenOf(preset, group.platform_model);
    const chosen = picked && picked !== chain[0] ? picked : undefined;
    const heavy = use === 'notes' && !chosen ? byId(preset.plan) : undefined;
    const main = chosen ?? heavy ?? chain[0];
    return { preset, chain, chosen, picked, main };
  }

  return {
    /** 平台提供的模型列表（账号页展示） */
    list(): PlatformModelInfo[] {
      return platform.models.map((m) => ({ id: m.id, name: m.name, model: m.llm.model, default: m.id === platform.defaultId, price: m.price ?? null, notes_price: priceFor(m, 'notes') }));
    },
    /** 某个群可选的平台模型（按群所属套餐的组合：可选范围、缺省模型；缺省模型不扣豆） */
    async listFor(group: GroupModelRef): Promise<PlatformModelInfo[]> {
      const preset = await presetFor(group);
      const def = chainOf(preset)[0];
      return platform.models
        .filter((m) => allows(preset, m.id))
        .map((m) => ({ id: m.id, name: m.name, model: m.llm.model, default: m === def, price: m === def ? null : (m.price ?? null), notes_price: m === def ? null : priceFor(m, 'notes') }));
    },
    /** 平台模型是否存在、并且在这个群所属套餐的可选范围里（群设置校验） */
    async allowed(group: GroupModelRef, id: string): Promise<boolean> {
      return !!byId(id) && allows(await presetFor(group), id);
    },
    /** 平台缺省模型（未接入模型选择的地方使用） */
    defaultLlm: (): LlmProvider | undefined => platformDefault()?.llm,
    /** use：价格按哪项功能（对话 / 纪要） */
    async info(group: GroupModelRef, use: ModelUse = 'chat'): Promise<ChatAiModel> {
      const r = await rowFor(group);
      if (r) return { source: 'owner', name: r.name, model: r.model, id: r.id, platform_id: null };
      const { chosen, picked, main } = await pick(group, use);
      if (!main) return { source: 'platform', name: '平台默认', model: '未配置', id: null, platform_id: null, is_default: true };
      return { source: 'platform', name: main.name, model: main.llm.model, id: null, platform_id: main.id, is_default: !picked, price: chosen ? priceFor(main, use) : null };
    },
    /**
     * 群当前应使用的大模型；byok 为 true 时不计入套餐次数。
     * 群主选的付费平台模型带 price 与 item（扣豆项目：对话 model:<ID>，纪要 notes:<ID>）以及降级用的 fallback（组合的缺省模型）
     */
    async resolve(group: GroupModelRef, use: ModelUse = 'chat'): Promise<ResolvedModel | null> {
      const r = await rowFor(group);
      if (!r) {
        const { chain, chosen, main } = await pick(group, use);
        if (!main) return null;
        const price = chosen ? priceFor(chosen, use) : null;
        const item = `${use === 'notes' ? 'notes' : 'model'}:${main.id}`;
        if (price) {
          const d = chain[0]!;
          return { llm: main.llm, byok: false, label: main.llm.model, name: main.name, price, item, fallback: { llm: chained(d, chain), byok: false, label: d.llm.model, name: d.name } };
        }
        return { llm: chained(main, chain), byok: false, label: main.llm.model, name: main.name, price: null, item };
      }
      const stamp = Number(r.updated_at);
      let c = cache.get(r.id);
      if (!c || c.stamp !== stamp) {
        c = { stamp, llm: makeLlm({ baseUrl: r.base_url, apiKey: seal.open(r.api_key_enc), model: r.model, extraBody: json<Record<string, unknown>>(r.extra_body) ?? undefined }) };
        cache.set(r.id, c);
      }
      return { llm: c.llm, byok: true, label: `${r.name}（${r.model}）`, name: r.name };
    },
    /** 重活（PPT 的提纲与大纲）用的模型：组合的重活模型，出错时换组合的对话模型 */
    async planFor(group: GroupModelRef): Promise<LlmProvider | undefined> {
      const preset = await presetFor(group);
      const chain = chainOf(preset);
      const main = byId(preset.plan) ?? chain[0];
      return main ? chained(main, chain) : undefined;
    },
    /** 识图模型（按顺序尝试）：组合指定的在前，其余按平台的识图顺序 */
    async visionFor(group: GroupModelRef, base: LlmProvider[]): Promise<LlmProvider[]> {
      const first = (await presetFor(group)).vision.map(byId).filter((m): m is PlatformModel => !!m && m.llm.vision !== false).map((m) => m.llm);
      return [...new Set([...first, ...base])];
    },
    /** 会议校对用的模型：组合指定的；没指定时为 undefined（用服务器配置的） */
    async polishFor(group: GroupModelRef): Promise<LlmProvider | undefined> {
      return byId((await presetFor(group)).polish)?.llm;
    },
  };
}

export type ModelResolver = ReturnType<typeof modelResolver>;

/** 解析出的模型 */
export interface ResolvedModel {
  llm: LlmProvider;
  byok: boolean;
  label: string;
  name: string;
  /** 付费平台模型的价格与扣豆项目（对话 model:<ID>，纪要 notes:<ID>） */
  price?: BeanPrice | null;
  item?: string;
  /** 豆不够时改用的免费模型 */
  fallback?: { llm: LlmProvider; byok: false; label: string; name: string };
}

export function registerAiModelRoutes(app: Hono, ctx: CloudCtx & { seal: Sealer; makeLlm: MakeLlm; models: ModelResolver }) {
  const { db, now, limiter } = ctx;
  const fail = (c: Context, status: 400 | 401 | 403 | 404 | 409, error: string) => c.json({ error }, status);

  async function toInfo(r: ModelRow): Promise<AiModelInfo> {
    const n = (await db.query<{ n: string }>(`SELECT count(*) AS n FROM chat_groups WHERE (ai_model_id = $1 OR notes_model_id = $1) AND dissolved_at IS NULL`, [r.id])).rows[0]?.n;
    return {
      id: r.id,
      name: r.name,
      preset: r.preset,
      base_url: r.base_url,
      model: r.model,
      extra_body: json(r.extra_body),
      key_hint: r.key_hint,
      created_at: Number(r.created_at),
      updated_at: Number(r.updated_at),
      last_test: json(r.last_test),
      group_count: Number(n ?? 0),
    };
  }

  async function requireAccount(c: Context, mutating: boolean) {
    const a = await authOf(db, now(), c, mutating);
    return a ?? fail(c, 401, '请先登录');
  }

  async function own(c: Context, accountId: string): Promise<ModelRow | Response> {
    const r = (await db.query<ModelRow>(`SELECT * FROM ai_models WHERE id = $1 AND account_id = $2`, [c.req.param('id'), accountId])).rows[0];
    return r ?? fail(c, 404, '模型不存在');
  }

  /** 校验表单：返回要写入的字段 */
  function parse(j: Record<string, unknown>, partial: boolean) {
    const out: { name?: string; preset?: string; base_url?: string; model?: string; api_key?: string; extra_body?: Record<string, unknown> | null } = {};
    if (!partial || j.name !== undefined) {
      const name = typeof j.name === 'string' ? j.name.trim().slice(0, 40) : '';
      if (!name) return { error: '请填写名称' };
      out.name = name;
    }
    if (!partial || j.preset !== undefined) {
      const preset = typeof j.preset === 'string' && AI_PRESETS.some((p) => p.id === j.preset) ? j.preset : 'custom';
      out.preset = preset;
    }
    if (!partial || j.base_url !== undefined) {
      const u = checkBaseUrl(j.base_url);
      if (!u.ok) return { error: u.error };
      out.base_url = u.url;
    }
    if (!partial || j.model !== undefined) {
      const model = typeof j.model === 'string' ? j.model.trim().slice(0, 100) : '';
      if (!model || /\s/.test(model)) return { error: '请填写模型名称（不含空格）' };
      out.model = model;
    }
    if (!partial || j.api_key !== undefined) {
      const key = typeof j.api_key === 'string' ? j.api_key.trim() : '';
      if (key.length < 8 || key.length > 500 || /\s/.test(key)) return { error: '请填写有效的 API Key' };
      out.api_key = key;
    }
    if (j.extra_body !== undefined) {
      if (j.extra_body === null) out.extra_body = null;
      else if (typeof j.extra_body === 'object' && !Array.isArray(j.extra_body) && JSON.stringify(j.extra_body).length <= 2000) {
        // 不允许覆盖核心参数
        const { model: _m, messages: _ms, stream: _s, ...rest } = j.extra_body as Record<string, unknown>;
        out.extra_body = rest;
      } else return { error: '附加参数应为 JSON 对象（最多 2000 字）' };
    }
    return { value: out };
  }

  app.get('/v1/ai/presets', (c) => c.json({ presets: AI_PRESETS }));
  /** 平台提供的模型：所有用户可直接使用（计入套餐次数），在群设置里选择 */
  // ?group=<群 ID>：这个群所属套餐可选的模型（缺省模型按组合标出、不扣豆）；不带时为全部平台模型
  app.get('/v1/ai/platform-models', async (c) => {
    const gid = c.req.query('group');
    const g = gid ? (await db.query<{ created_by: string; org_id: string | null }>(`SELECT created_by, org_id FROM chat_groups WHERE id = $1`, [gid])).rows[0] : undefined;
    return c.json({ models: g ? await ctx.models.listFor(g) : ctx.models.list() });
  });

  app.get('/v1/me/ai-models', async (c) => {
    const a = await requireAccount(c, false);
    if (a instanceof Response) return a;
    const rows = (await db.query<ModelRow>(`SELECT * FROM ai_models WHERE account_id = $1 ORDER BY created_at`, [a.account_id])).rows;
    return c.json({ models: await Promise.all(rows.map(toInfo)) });
  });

  app.post('/v1/me/ai-models', async (c) => {
    const a = await requireAccount(c, true);
    if (a instanceof Response) return a;
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    const p = parse(body.json, false);
    if ('error' in p) return fail(c, 400, p.error!);
    const n = Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM ai_models WHERE account_id = $1`, [a.account_id])).rows[0]?.n ?? 0);
    if (n >= AI_MODELS_MAX) return fail(c, 409, `最多保存 ${AI_MODELS_MAX} 个模型`);
    const v = p.value;
    const id = shareId(12);
    const t = now();
    await db.query(
      `INSERT INTO ai_models (id, account_id, name, preset, base_url, model, api_key_enc, key_hint, extra_body, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $10)`,
      [id, a.account_id, v.name, v.preset, v.base_url, v.model, ctx.seal.seal(v.api_key!), keyHint(v.api_key!), v.extra_body ? JSON.stringify(v.extra_body) : null, t],
    );
    return c.json(await toInfo((await db.query<ModelRow>(`SELECT * FROM ai_models WHERE id = $1`, [id])).rows[0]!), 201);
  });

  app.put('/v1/me/ai-models/:id', async (c) => {
    const a = await requireAccount(c, true);
    if (a instanceof Response) return a;
    const cur = await own(c, a.account_id);
    if (cur instanceof Response) return cur;
    const body = await ctx.readJson(c);
    if (body instanceof Response) return body;
    // API Key 留空表示不修改
    if (body.json.api_key === '' || body.json.api_key === null) delete body.json.api_key;
    const p = parse(body.json, true);
    if ('error' in p) return fail(c, 400, p.error!);
    const v = p.value;
    await db.query(
      `UPDATE ai_models SET name = COALESCE($2, name), preset = COALESCE($3, preset), base_url = COALESCE($4, base_url), model = COALESCE($5, model),
              api_key_enc = COALESCE($6, api_key_enc), key_hint = COALESCE($7, key_hint),
              extra_body = CASE WHEN $8 THEN $9::jsonb ELSE extra_body END, last_test = NULL, updated_at = $10 WHERE id = $1`,
      [
        cur.id,
        v.name ?? null,
        v.preset ?? null,
        v.base_url ?? null,
        v.model ?? null,
        v.api_key ? ctx.seal.seal(v.api_key) : null,
        v.api_key ? keyHint(v.api_key) : null,
        v.extra_body !== undefined,
        v.extra_body ? JSON.stringify(v.extra_body) : null,
        Math.max(now(), Number(cur.updated_at) + 1),
      ],
    );
    return c.json(await toInfo((await db.query<ModelRow>(`SELECT * FROM ai_models WHERE id = $1`, [cur.id])).rows[0]!));
  });

  app.delete('/v1/me/ai-models/:id', async (c) => {
    const a = await requireAccount(c, true);
    if (a instanceof Response) return a;
    const cur = await own(c, a.account_id);
    if (cur instanceof Response) return cur;
    // 使用该模型的群自动改回平台默认（外键 ON DELETE SET NULL）；纪要改回与对话一致
    await db.query(`UPDATE chat_groups SET notes_model_id = $2 WHERE notes_model_id = $1`, [cur.id, NOTES_MODEL_CHAT]);
    await db.query(`DELETE FROM ai_models WHERE id = $1`, [cur.id]);
    return c.json({ ok: true });
  });

  /** 测试连接：用该模型回答一句话，记录结果 */
  app.post('/v1/me/ai-models/:id/test', async (c) => {
    const a = await requireAccount(c, true);
    if (a instanceof Response) return a;
    const cur = await own(c, a.account_id);
    if (cur instanceof Response) return cur;
    if (!limiter.hit(`ai-test:${a.account_id}`, 30, HOUR, now())) return ctx.tooMany(c);
    const t0 = Date.now();
    let result: { ok: boolean; at: number; message: string };
    try {
      const llm = ctx.makeLlm({ baseUrl: cur.base_url, apiKey: ctx.seal.open(cur.api_key_enc), model: cur.model, extraBody: json<Record<string, unknown>>(cur.extra_body) ?? undefined });
      const r = await llm.generate([{ role: 'user', content: '请只回复四个字：连接成功' }], { maxTokens: 50, signal: AbortSignal.timeout(30_000) });
      result = { ok: !!r.text, at: now(), message: r.text ? `${r.text.slice(0, 60)}（${((Date.now() - t0) / 1000).toFixed(1)} 秒，模型 ${r.model}）` : '模型没有返回内容' };
    } catch (e) {
      result = { ok: false, at: now(), message: e instanceof Error ? e.message : String(e) };
    }
    await db.query(`UPDATE ai_models SET last_test = $2::jsonb WHERE id = $1`, [cur.id, JSON.stringify(result)]);
    return c.json(result);
  });
}
