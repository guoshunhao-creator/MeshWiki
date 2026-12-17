import { loadConfig } from '../../../scripts/config.mjs';

/**
 * 授予指定 Mesh ID（靓号、镇站号、系统号）；账号原来的编号作废、不再分配。需与服务器相同的 ADMIN_TOKEN。
 *   ADMIN_TOKEN=… pnpm --filter @meshwiki/server set-mesh-id <邮箱> <编号>
 */
const [email, id] = process.argv.slice(2);
const token = process.env.ADMIN_TOKEN;
if (!email || !id || !token) {
  console.error('用法：ADMIN_TOKEN=… pnpm --filter @meshwiki/server set-mesh-id <邮箱> <编号>');
  process.exit(1);
}
const port = Number(process.env.PORT ?? loadConfig().server?.port ?? 8787);
const r = await fetch(`http://127.0.0.1:${port}/v1/admin/mesh-id`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-mw-admin': token },
  body: JSON.stringify({ email, mesh_id: Number(id) }),
});
console.log(r.status, await r.text());
process.exit(r.ok ? 0 : 1);
