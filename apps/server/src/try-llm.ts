import { loadConfig } from '../../../scripts/config.mjs';
import { createPlatformModels } from './ai';

/**
 * 试调配置里的平台对话模型（会产生少量真实费用）：每个发一句中文，打印耗时、回复开头与 token 数。
 * 用法：pnpm --filter @meshwiki/server try-llm [模型 id…]（不写时试全部）
 */
const ids = process.argv.slice(2);
const p = createPlatformModels(loadConfig().ai);
console.log(p.notes.join('；'));
for (const m of p.models.filter((x) => !ids.length || ids.includes(x.id))) {
  const t0 = Date.now();
  process.stdout.write(`\n== ${m.id}（${m.llm.model}）… `);
  try {
    const r = await m.llm.generate([{ role: 'user', content: '用一句话说明格密码为什么被认为能抵抗量子计算攻击。' }], { maxTokens: 300 });
    console.log(`成功，${((Date.now() - t0) / 1000).toFixed(1)} 秒，输入 ${r.tokens_in ?? '?'} / 输出 ${r.tokens_out ?? '?'} token\n   ${r.text.slice(0, 120).replace(/\n/g, ' ')}`);
  } catch (e) {
    console.log(`失败，${((Date.now() - t0) / 1000).toFixed(1)} 秒：${e instanceof Error ? e.message.slice(0, 200) : e}`);
  }
}
