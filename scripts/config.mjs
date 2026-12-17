/**
 * 读取项目根目录的 meshwiki.config.json（服务器与扩展构建共用）。
 * 文件不存在时返回空配置；环境变量优先于文件，由调用方处理。
 */
import { readFileSync } from 'node:fs';

export function loadConfig() {
  const url = new URL('../meshwiki.config.json', import.meta.url);
  try {
    return JSON.parse(readFileSync(url, 'utf8'));
  } catch (e) {
    if (e && e.code === 'ENOENT') return {};
    throw new Error(`meshwiki.config.json 格式错误：${e instanceof Error ? e.message : e}`);
  }
}

/**
 * 读取项目根目录的 meshwiki.models.json（按套餐的模型组合缺省值，见 packages/schema/src/modelPresets.ts）。
 * 文件不存在时返回空对象（服务器按 ai.defaultModel 等推出缺省组合）。
 */
export function loadModelPresets() {
  const url = new URL('../meshwiki.models.json', import.meta.url);
  try {
    return JSON.parse(readFileSync(url, 'utf8'));
  } catch (e) {
    if (e && e.code === 'ENOENT') return {};
    throw new Error(`meshwiki.models.json 格式错误：${e instanceof Error ? e.message : e}`);
  }
}
