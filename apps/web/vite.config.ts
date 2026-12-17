import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * 分享页前端（M3d）。构建产物 dist/ 由 apps/server 提供：
 * 服务器读取 dist/index.html，在标记处注入页面数据、链接预览信息与纯文字预渲染内容。
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: '/',
  // 主包含 React、Markdown、KaTeX、Shiki 核心（gzip 约 220 KB）；各语言语法按需加载
  build: { outDir: 'dist', emptyOutDir: true, assetsInlineLimit: 0, chunkSizeWarningLimit: 1000 },
});
