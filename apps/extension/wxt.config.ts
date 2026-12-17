import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';
import { loadConfig } from '../../scripts/config.mjs';

/**
 * 分享服务器地址：环境变量 WXT_SHARE_SERVER 优先，否则取 meshwiki.config.json 的 server.publicUrl。
 * 写入：扩展默认设置（src/lib/settings.ts 通过 import.meta.env 读取）、访问权限、分享页桥接脚本的匹配范围。
 */
const shareServer = (process.env.WXT_SHARE_SERVER || loadConfig().server?.publicUrl || '').replace(/\/+$/, '');
if (shareServer && !/^https?:\/\//.test(shareServer)) throw new Error(`分享服务器地址无效：${shareServer}`);
process.env.WXT_SHARE_SERVER = shareServer; // 供 import.meta.env 读取
// 检索配置（向量模型、混合排序权重）：构建时写入，扩展通过 import.meta.env.WXT_SEARCH_CONFIG 读取
const searchConfig = loadConfig().search ?? {};
process.env.WXT_SEARCH_CONFIG = JSON.stringify(searchConfig);
// 知识组织配置（主题 / 领域成组阈值与数量）
process.env.WXT_ORGANIZE_CONFIG = JSON.stringify(loadConfig().organize ?? {});

/**
 * 检索相关的打包文件（不放进项目目录，构建时直接从依赖与模型缓存拷入，避免 mutagen 同步大文件）：
 * - ONNX 运行时 wasm（transformers.js 默认从 CDN 加载，扩展不允许远程代码，必须内置）；
 * - 本地向量模型（来自 ~/.cache/meshwiki/models，由 pnpm --filter @meshwiki/search fetch-model 下载）。
 */
const transformersDist = dirname(createRequire(new URL('../../packages/search/package.json', import.meta.url)).resolve('@huggingface/transformers'));
const ORT_FILES = ['ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm'];
const MODEL_FILE = { fp32: 'model.onnx', fp16: 'model_fp16.onnx', q8: 'model_quantized.onnx', q4: 'model_q4.onnx' } as const;

function modelFiles(): Array<{ absoluteSrc: string; relativeDest: string }> {
  const e = searchConfig.embedder ?? { provider: 'transformers', model: 'Xenova/multilingual-e5-small', dtype: 'q8' as const };
  if (e.provider !== 'transformers') return [];
  const root = join(process.env.MESHWIKI_MODEL_CACHE ?? join(homedir(), '.cache', 'meshwiki', 'models'), e.model);
  const onnx = `onnx/${MODEL_FILE[e.dtype ?? 'q8']}`;
  if (!existsSync(join(root, onnx))) {
    console.warn(`[MeshWiki] 未找到本地模型 ${root}/${onnx}，扩展将在首次使用时从网络下载。可先运行：pnpm --filter @meshwiki/search fetch-model`);
    return [];
  }
  const files = (readdirSync(root, { recursive: true }) as string[])
    .map((f) => f.split('\\').join('/'))
    .filter((f) => f.endsWith('.json') || f === onnx);
  return files.map((f) => ({ absoluteSrc: join(root, f), relativeDest: `models/${e.model}/${f}` }));
}
const bundledModel = modelFiles();
if (bundledModel.length) process.env.WXT_SEARCH_MODEL_BUNDLED = '1';
const shareUrl = shareServer ? new URL(shareServer) : null;
/** match pattern 不能带端口（Chrome 匹配任意端口） */
const sharePattern = shareUrl ? `${shareUrl.protocol}//${shareUrl.hostname}` : null;
const isLocal = !shareUrl || ['localhost', '127.0.0.1'].includes(shareUrl.hostname);

export default defineConfig({
  srcDir: 'src',
  // 原样复制到扩展包的文件（_locales：商店与扩展管理页的说明按浏览器语言显示）
  publicDir: 'src/public',
  // 默认输出到 .output（隐藏目录），Mac 的文件选择框看不到；改为可见的 dist
  outDir: 'dist',
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    plugins: [
      tailwindcss(),
      {
        // transformers.js 引用了 ONNX 运行时 wasm，Vite 会自动再打包一份（约 21 MB）；
        // 扩展实际从 ort/ 目录加载（见 src/lib/search-config.ts 的 wasmPaths），这份副本用不到，删除以减小安装包
        name: 'meshwiki-drop-duplicate-ort-wasm',
        generateBundle(_opts: unknown, bundle: Record<string, unknown>) {
          for (const name of Object.keys(bundle)) if (/^assets\/ort-wasm.*\.wasm$/.test(name)) delete bundle[name];
        },
      },
    ],
  }),
  hooks: {
    'build:publicAssets': (_wxt, files) => {
      for (const f of ORT_FILES) files.push({ absoluteSrc: join(transformersDist, f), relativeDest: `ort/${f}` });
      files.push(...bundledModel);
    },
    // 分享页桥接脚本：加上公网分享服务器
    'build:manifestGenerated': (_wxt, manifest) => {
      if (!sharePattern || isLocal) return;
      for (const cs of manifest.content_scripts ?? []) {
        if (cs.matches?.includes('http://localhost/s/*')) cs.matches.push(`${sharePattern}/s/*`);
      }
    },
  },
  manifest: {
    name: 'MeshWiki',
    // 商店与扩展管理页的说明按浏览器语言显示（src/public/_locales）；扩展内界面语言由用户在扩展里切换
    description: '__MSG_extDescription__',
    default_locale: 'zh_CN',
    permissions: ['storage', 'unlimitedStorage', 'sidePanel', 'tabs', 'scripting', 'contextMenus', 'activeTab', 'offscreen'],
    // 普通网页不预先申请权限：右键菜单借助 activeTab；侧边栏按钮首次使用时按站点向用户申请
    optional_host_permissions: ['https://*/*', 'http://*/*'],
    host_permissions: [
      'https://chatgpt.com/*',
      'https://chat.openai.com/*',
      'https://gemini.google.com/*',
      'https://claude.ai/*',
      ...(sharePattern && !isLocal ? [`${sharePattern}/*`] : []),
    ],
    action: { default_title: 'MeshWiki' },
    // 语义检索的 ONNX 运行时是 WebAssembly：扩展页面需允许编译 wasm（只放开 wasm，不允许 eval）
    content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';" },
  },
});
