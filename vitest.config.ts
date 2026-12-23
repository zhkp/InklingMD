// Vitest 配置
// 复用 Vite 的 React 插件转译管线，单元/组件测试零额外配置。
// E2E 走 Playwright 独立配置（playwright.config.ts），不在此处。

import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    // happy-dom 比 jsdom 轻量快速，足够覆盖组件测试
    environment: "happy-dom",
    globals: true,
    setupFiles: ["./tests/setup.ts"],
    include: ["tests/**/*.{test,spec}.{ts,tsx}"],
    // tests/perf 走独立 Playwright 配置与 npm run benchmark，不能被 Vitest 收走
    exclude: ["tests/e2e/**", "tests/perf/**", "node_modules/**"],
    // #479：偏好层样式以 `preferences.css?raw` 原文导入（真实 Vite 构建/dev 同款路径）。
    // Vitest 默认把 CSS 模块短路成空串（含 ?raw）→ 仅对这一个文件开启 CSS 管线，
    // 让 `import preferencesCss from "./preferences.css?raw"` 能拿到真实文本（单测对账注入产物）。
    css: { include: [/src[\\/]theme[\\/]preferences\.css/] },
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/main.tsx", "src/**/*.d.ts", "src-tauri/**"],
    },
  },
});
