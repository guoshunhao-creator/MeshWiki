import { loadConfig } from '../../../scripts/config.mjs';

/**
 * 运营发放MESH豆（活动、补偿、贡献奖励；负数为扣回）。调用本机运行中的服务器的管理接口，需与服务器相同的 ADMIN_TOKEN。
 *   ADMIN_TOKEN=… pnpm --filter @meshwiki/server grant-beans <邮箱> <豆数> [原因]
 */
const [email, beans, ...note] = process.argv.slice(2);
const token = process.env.ADMIN_TOKEN;
if (!email || !beans || !token) {
  console.error('用法：ADMIN_TOKEN=… pnpm --filter @meshwiki/server grant-beans <邮箱> <豆数> [原因]');
  process.exit(1);
}
const port = Number(process.env.PORT ?? loadConfig().server?.port ?? 8787);
const r = await fetch(`http://127.0.0.1:${port}/v1/admin/beans`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-mw-admin': token },
  body: JSON.stringify({ email, beans: Number(beans), reason: note.join(' ') || '运营发放' }),
});
console.log(r.status, await r.text());
process.exit(r.ok ? 0 : 1);
