import { normalizePreset, PRESET_KEYS, type ModelPreset, type PresetKey } from '@meshwiki/schema';
import type { PlatformModel } from './index';

/**
 * 各档套餐模型组合的缺省值：meshwiki.models.json 的 presets（没写的档位沿用同一范围低一档的），
 * 文件里也没有时按配置推出：对话为平台缺省模型（ai.defaultModel），重活与对话相同，识图按平台顺序，校对为 ai.asr.meeting.polish.model，可选全部模型。
 * 引用了配置里没有的模型时去掉并在 note 里说明。
 */
export function defaultPresets(
  file: Record<string, unknown> | undefined,
  models: PlatformModel[],
  defaultId: string | null,
  polishModel?: string,
): { presets: Record<PresetKey, ModelPreset>; note: string } {
  const has = new Set(models.map((m) => m.id));
  const builtin: ModelPreset = { chat: defaultId ? [defaultId] : models[0] ? [models[0].id] : [], plan: null, vision: [], polish: polishModel && has.has(polishModel) ? polishModel : null, allowed: [] };
  const out = {} as Record<PresetKey, ModelPreset>;
  const missing = new Set<string>();
  const last: Partial<Record<string, ModelPreset>> = {};
  for (const key of PRESET_KEYS) {
    const scope = key.split(':')[0]!;
    const raw = file?.[key];
    let p: ModelPreset;
    if (raw && typeof raw === 'object') {
      p = normalizePreset(raw);
      for (const id of [...p.chat, ...p.vision, ...p.allowed, p.plan, p.polish]) if (id && !has.has(id)) missing.add(id);
    } else p = last[scope] ?? builtin;
    out[key] = p;
    last[scope] = p;
  }
  const used = file && Object.keys(file).some((k) => (PRESET_KEYS as readonly string[]).includes(k));
  return {
    presets: out,
    note: `${used ? '模型组合：meshwiki.models.json' : '模型组合：按缺省模型'}${missing.size ? `（配置里没有的模型已忽略：${[...missing].join('、')}）` : ''}`,
  };
}
