#!/usr/bin/env node
// 把扩展里的占位服务器地址换成实际地址（安装时执行）。
//   node patch-extension.mjs <解压后的扩展目录> <服务器地址，如 https://wiki.example.com 或 http://localhost:8787>
// 发布包里的扩展用占位地址 PLACEHOLDER 构建（release.sh 不带 --url 时），同一个扩展包个人与团队都能用：
// - manifest.json 的访问权限与分享页桥接脚本的匹配范围：换成 协议://主机名（match pattern 不能带端口）；
// - 其余文件（扩展的默认设置）：换成完整地址。
// 已经换过的目录再执行不会出错（找不到占位地址时不改）。
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PLACEHOLDER = 'https://meshwiki-server.invalid';

const [dir, raw] = process.argv.slice(2);
if (!dir || !raw) {
  console.error('用法：node patch-extension.mjs <扩展目录> <服务器地址>');
  process.exit(2);
}
let url;
try {
  url = new URL(raw);
} catch {
  console.error(`服务器地址无效：${raw}`);
  process.exit(2);
}
if (url.protocol !== 'https:' && url.protocol !== 'http:') {
  console.error('服务器地址需要以 http:// 或 https:// 开头');
  process.exit(2);
}
const full = url.origin;
const pattern = `${url.protocol}//${url.hostname}`;

let changed = 0;
const walk = (d) => {
  for (const name of readdirSync(d)) {
    const p = join(d, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(js|mjs|json|html|css)$/.test(name)) {
      const text = readFileSync(p, 'utf8');
      if (!text.includes(PLACEHOLDER)) continue;
      let out;
      if (name === 'manifest.json' && d === dir) {
        // 换成本机地址时会与已有的 localhost 条目重复，去重
        const m = JSON.parse(text.split(PLACEHOLDER).join(pattern));
        const uniq = (a) => (Array.isArray(a) ? [...new Set(a)] : a);
        m.host_permissions = uniq(m.host_permissions);
        for (const cs of m.content_scripts ?? []) cs.matches = uniq(cs.matches);
        out = JSON.stringify(m);
      } else out = text.split(PLACEHOLDER).join(full);
      writeFileSync(p, out);
      changed++;
    }
  }
};
walk(dir);
console.log(changed ? `扩展的服务器地址已设为 ${full}（${changed} 个文件）` : '扩展里没有占位地址（已设置过或不是通用包），未改动');
