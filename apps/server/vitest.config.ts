import { defineConfig } from 'vitest/config';

// PGlite（WASM 版 PostgreSQL）启动较慢；所有包并行测试时可能超过默认 10 秒
export default defineConfig({ test: { hookTimeout: 30_000, testTimeout: 30_000 } });
