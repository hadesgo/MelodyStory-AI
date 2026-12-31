import babelParser from "@babel/eslint-parser";
import eslint from "@eslint/js";
import jsxA11y from "eslint-plugin-jsx-a11y-x";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";

const reactFiles = ["apps/desktop/src/**/*.{ts,tsx}"];
const interfaceFiles = [
  "apps/desktop/src/App.tsx",
  "apps/desktop/src/main.tsx",
  "apps/desktop/src/{components,hooks,layout,lib,pages,stores}/**/*.{ts,tsx}",
];
const configFiles = ["apps/desktop/vite.config.ts", "apps/desktop/vitest.config.ts"];

const noNodeOrDatabase = {
  group: ["node:*", "fs", "fs/*", "child_process", "better-sqlite3", "sqlite3", "electron", "@tauri-apps/plugin-fs"],
  message: "前端代码不能直接访问文件系统、数据库或 Electron；文件操作必须经过 Rust/Tauri 边界。",
};
const noForbiddenFramework = {
  group: ["tailwindcss", "@reduxjs/toolkit", "react-redux", "redux", "@qt*", "react-native"],
  message: "仓库技术基线固定为 Sass + Zustand + TanStack Query；不要引入被排除的状态或样式框架。",
};
const noModelSdk = {
  group: ["openai", "@anthropic-ai/*", "@google/generative-ai", "@google/genai", "ollama", "@comfydeploy/*"],
  message: "模型 SDK、endpoint 和凭证只能存在于 Python 适配器；前端必须调用业务 API。",
};
const noZustandOutsideStore = {
  group: ["zustand", "zustand/*"],
  message: "前端状态统一放在 stores/ui-store.ts；页面和服务不得自行创建 Zustand store。",
};
const noTauriOutsideClient = {
  group: ["@tauri-apps/**"],
  message: "只有 services/desktop/client.ts 可以访问 Tauri；界面必须通过 api.ts。",
};
const noDesktopClientInInterface = {
  group: ["**/services/desktop/client", "**/services/desktop/mock-engine"],
  message: "React 界面只能调用 services/desktop/api.ts；不要绕过带 Zod 校验的 API 边界。",
};

function restrictedImports(patterns) {
  return ["error", { patterns }];
}

export default [
  {
    ignores: ["**/node_modules/**", "**/dist/**", "**/target/**", "apps/desktop/src-tauri/**", "services/**", "resources/**", ".runtime/**"],
  },
  eslint.configs.recommended,
  {
    files: ["**/*.{js,mjs,cjs}"],
    languageOptions: { ecmaVersion: "latest", sourceType: "module", globals: globals.node },
  },
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      parser: babelParser,
      parserOptions: {
        requireConfigFile: false,
        babelOptions: {
          babelrc: false,
          configFile: false,
          parserOpts: { plugins: ["typescript"] },
        },
      },
    },
    rules: {
      "no-undef": "off",
      "no-unused-vars": "off",
      "no-restricted-syntax": ["error", { selector: "TSAnyKeyword", message: "不要显式使用 any；请定义具体类型或 unknown 并在边界收窄。" }],
    },
  },
  {
    files: ["**/*.tsx"],
    languageOptions: {
      parserOptions: {
        requireConfigFile: false,
        babelOptions: {
          babelrc: false,
          configFile: false,
          parserOpts: { plugins: ["typescript", "jsx"] },
        },
      },
    },
  },
  {
    files: configFiles,
    languageOptions: { globals: globals.node },
  },
  {
    files: reactFiles,
    languageOptions: { globals: globals.browser },
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.flat.recommended.rules,
      "react-hooks/exhaustive-deps": "error",
      "no-console": ["error", { allow: ["warn", "error"] }],
      "no-debugger": "error",
      "eqeqeq": ["error", "always", { null: "ignore" }],
      "no-restricted-imports": restrictedImports([noNodeOrDatabase, noForbiddenFramework, noModelSdk, noZustandOutsideStore, noTauriOutsideClient]),
    },
  },
  {
    files: ["apps/desktop/src/**/*.tsx"],
    plugins: { "jsx-a11y-x": jsxA11y },
    rules: jsxA11y.configs.recommended.rules,
  },
  {
    files: interfaceFiles,
    rules: {
      "no-restricted-imports": restrictedImports([
        noNodeOrDatabase,
        noForbiddenFramework,
        noModelSdk,
        noZustandOutsideStore,
        noTauriOutsideClient,
        noDesktopClientInInterface,
      ]),
      "no-restricted-globals": [
        "error",
        { name: "fetch", message: "界面层不要直接发网络请求；请使用 api.ts 或现有查询 Hook。" },
        { name: "XMLHttpRequest", message: "界面层不要直接发网络请求；请使用 api.ts 或现有查询 Hook。" },
        { name: "WebSocket", message: "界面层不要直接连接模型或服务；通信必须经过受控 API。" },
        { name: "EventSource", message: "界面层不要直接连接服务；通信必须经过受控 API。" },
      ],
    },
  },
  {
    // These legacy editors copy server snapshots into local draft state inside an
    // effect. Keep enforcing the compiler rule for new files while those forms are
    // migrated to keyed draft state or render-time derivation.
    files: [
      "apps/desktop/src/components/media-surface.tsx",
      "apps/desktop/src/layout/WorkstationShell.tsx",
      "apps/desktop/src/pages/workspace/DependencyImpactPanel.tsx",
      "apps/desktop/src/pages/workspace/EditPage.tsx",
      "apps/desktop/src/pages/workspace/GenerationPage.tsx",
      "apps/desktop/src/pages/workspace/MusicPage.tsx",
      "apps/desktop/src/pages/workspace/StoryboardPage.tsx",
    ],
    rules: { "react-hooks/set-state-in-effect": "off" },
  },
  {
    // These editors play the imported song itself. Its timed lyrics are rendered
    // as a separate track, so an HTML caption track would not be meaningful audio
    // content; muted video previews remain covered by the recommended rule.
    files: ["apps/desktop/src/pages/workspace/EditPage.tsx", "apps/desktop/src/pages/workspace/MusicPage.tsx"],
    rules: { "jsx-a11y-x/media-has-caption": "off" },
  },
  {
    files: ["apps/desktop/src/services/desktop/client.ts", "apps/desktop/src/stores/ui-store.ts"],
    rules: {
      "no-restricted-imports": restrictedImports([noNodeOrDatabase, noForbiddenFramework, noModelSdk]),
    },
  },
  {
    files: ["apps/desktop/src/stores/ui-store.ts"],
    rules: {
      "no-restricted-imports": restrictedImports([noNodeOrDatabase, noForbiddenFramework, noModelSdk, noTauriOutsideClient]),
    },
  },
  {
    files: ["packages/*/src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": restrictedImports([
        noNodeOrDatabase,
        noForbiddenFramework,
        noModelSdk,
        {
          group: ["react", "react-dom", "react-router-dom", "zustand", "@tanstack/react-query", "@tauri-apps/**", "@melodystory/desktop"],
          message: "共享包必须保持为无界面、无运行时依赖的纯 TypeScript 模块。",
        },
      ]),
      "no-restricted-globals": [
        "error",
        { name: "window", message: "共享包不能依赖浏览器全局对象。" },
        { name: "document", message: "共享包不能依赖 DOM。" },
        { name: "localStorage", message: "共享包不能持久化 UI 或业务状态。" },
        { name: "fetch", message: "共享包不能直接访问网络。" },
      ],
    },
  },
];
