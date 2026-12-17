import { loadConfig } from '../../../scripts/config.mjs';

/**
 * 调整套餐（暂无在线支付，由运营手动开通）。调用本机运行中的服务器的管理接口，需与服务器相同的 ADMIN_TOKEN。
 *   ADMIN_TOKEN=… pnpm --filter @meshwiki/server set-plan <邮箱 | org:组织ID> <free|pro|ultra|max> [天数] [备注]
 * 天数缺省为不过期；过期后自动按 FREE 计算。
 */
const [who, tier, days, ...note] = process.argv.slice(2);
const token = process.env.ADMIN_TOKEN;
if (!who || !tier || !token) {
  console.error('用法：ADMIN_TOKEN=… pnpm --filter @meshwiki/server set-plan <邮箱 | org:组织ID> <free|pro|ultra|max> [天数] [备注]');
  process.exit(1);
}
const cfg = loadConfig().server ?? {};
const port = Number(process.env.PORT ?? cfg.port ?? 8787);
const body = {
  ...(who.startsWith('org:') ? { kind: 'org', org_id: who.slice(4) } : { kind: 'account', email: who }),
  tier,
  expires_at: days ? Date.now() + Number(days) * 86_400_000 : null,
  reason: note.join(' ') || 'set-plan',
};
const r = await fetch(`http://127.0.0.1:${port}/v1/admin/plan`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-mw-admin': token }, body: JSON.stringify(body) });
console.log(r.status, await r.text());
process.exit(r.ok ? 0 : 1);
