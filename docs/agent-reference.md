# HuLa 技术参考

构建、平台接口、测试钩子或单测故障排查时按章节读取。项目规范入口为 [AGENTS.md](../AGENTS.md)，在伞仓开发时质量要求见 `../../docs/agents/verification.md`。

## Overview

HuLa 是跨平台即时通讯（IM）客户端，应用容器为 **Tauri v2**（Rust 后端），前端 UI 为 **Vue 3 + TypeScript**（Vite 7 构建）。作为 `aichatoverview` 伞仓子模块运行时，通过 HTTP `/api/v2` 与 WebSocket `/ws/chat`（`v:2` 线协议）与后端服务通信。

支持目标：**Desktop**（Windows / macOS / Linux）、**Mobile**（Android / iOS，保留 `src-tauri/src/mobiles/*` 与 `src-tauri/gen/*`）以及 **Web/H5**（`TAURI_ENV_PLATFORM=web`）。

## Tech Stack

**Frontend:** Vue 3 (Composition API, `<script setup>`), TypeScript, Vite 7, Pinia (setup stores, V2 store 默认 `persist: false`), Vue Router, UnoCSS + Sass, `dompurify`, `crypto-js`。

**Backend (Rust / Tauri v2):** Tokio async runtime, Reqwest (HTTP), `tokio-tungstenite` (WebSocket), **SeaORM over SQLite** (`libsqlite3-sys` bundled, 按部署与账号隔离存储在 `aichat_v2.sqlite`)。注意：本地 SQLite 当前未加密，不能按加密存储假定安全。

## Build and test operations

### Prerequisites (enforced by `scripts/check-dependencies.js` on `pnpm install`)

- Node.js `^20.19.0 || >=22.12.0`
- pnpm `>=11`
- Rust `>=1.88.0` (`src-tauri/Cargo.toml` uses `edition = "2024"`)
- Windows: MSVC Build Tools 2022 + WebView2 Runtime
- Android Studio / Xcode for mobile builds

Linux 下 Tauri 需要系统依赖：`libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libasound2-dev`, `libssl-dev`。

### Key commands

| Action | Command | Notes |
|---|---|---|
| Install deps | `pnpm install` | 运行环境检查与 `src-tauri/configuration/local.yaml` 检查 |
| Desktop dev | `pnpm tauri:dev` (`pnpm td`) | 编译 Rust 并启动 Tauri 桌面窗口 |
| Frontend-only dev | `pnpm dev` | Vite 开发服务器 |
| Web/H5 dev/build | `pnpm web:dev` / `pnpm web:build` | 通过 `scripts/run-web-vite.mjs` 设置 `TAURI_ENV_PLATFORM=web` |
| Mobile dev | `pnpm adev` (android) / `pnpm idev` (ios) | 需本机安装对应移动端 SDK |
| Build desktop | `pnpm tauri:build` (`pnpm tb`) | 交互式打包（`scripts/interactive-build-inquirer.js`） |
| Windows debug NSIS | `pnpm exec tauri build --bundles nsis --debug` | 未配置 `TAURI_SIGNING_PRIVATE_KEY` 时仅后置 `.sig` 签名步骤报非零退出码 |
| Lint/format check | `pnpm check` | Biome 只读检查 |
| Typecheck | `pnpm exec vue-tsc --noEmit` | TypeScript / Vue 模板类型检查 |
| Auto-fix | `pnpm check:write` / `pnpm format:all` | Biome + Prettier (`.vue`) |
| Unit tests | `pnpm test:run` (`test:ui`, `coverage`) | Vitest + happy-dom (`src/__tests__/*.spec.ts`) |
| Rust check / test | `cargo check` / `cargo test --lib` | 在 `src-tauri/` 下执行；无本地工具链时可用 `docker/cargo-check/run.sh`（仅覆盖 Linux 目标） |

## Coding Style & Conventions

- 2-space indent, LF, trim whitespace (`.editorconfig`). Biome + Prettier (`.vue`).
- Import aliases (`vite.config.ts` / `tsconfig.json`): `@` -> `src/`, `~` -> repo root.
- Components use `PascalCase.vue`, Pinia setup stores live under `src/core/stores/`, Pinia entry is `src/stores/index.ts`.
- Prefer `<script setup>` and UnoCSS utilities; shared semantic CSS variables live in `src/styles/scss/global/variable.scss`.
- Delete unused variables instead of prefixing `_`. Do not use emojis in commits, logs, or docs.

## Architecture: Platform Ports & Session Isolation

三端通过 `src/platform/runtime.ts`（`getPlatformContext()`）与 `src/platform/index.ts`（`createPlatformContainer()`）统一装配五类端口：

- **Contracts (`src/platform/contracts/`)**: `auth`, `http`, `ws`, `storage`, `file`, `window`
- **Native (`src/platform/native/`)**: `tauriAuthPort`, `tauriHttpPort`, `tauriWsPort`, `tauriStoragePort`, `tauriFilePort`, `tauriWindowPort`, `tauriInvoke`
- **Web/H5 (`src/platform/web/`)**: `webAuthPort`, `webHttpPort`, `webWsPort`, `webStoragePort`, `webFilePort`, `objectUrlRegistry`
- **Mock (`src/platform/mock/mockPlatform.ts`)**: 供 Vitest 集成与回归测试使用

### Compatibility Invariants

- 路由：`src/router/index.ts` 保留 `/v2/login`、`/v2/chat`、根路径 `/` 重定向至 `/v2/login` 及受控诊断路由 `/v2/diagnostics`（`VITE_ENABLE_V2_DIAGNOSTICS=true`）。
- 协议与命令：保留全部 Tauri 命令名（`v2_*`）、Tauri 事件名（`v2-session-changed` 等）、HTTP `/api/v2` 与 WS `/ws/chat`（`v:2`）。
- 存储隔离与会话恢复：
  - 原生端数据目录：`HULA_V2_DATA_DIR`（测试覆写）或 `$APPDATA/aichat_v2/accounts/<deploymentHash>_<safeAccountKey>/aichat_v2.sqlite`（表名 `v2_*`，由 `migration::V2Migrator` 管理）。
  - Web/H5 IndexedDB：`aichat_v2_<segment>_history` 与 `aichat_v2_<segment>_blobs`。

## Frontend Structure (`src/`)

- `src/main.ts` / `src/App.vue`: 应用入口与根容器
- `src/router/index.ts`: 路由定义与守卫
- `src/stores/index.ts`: Pinia 实例入口
- `src/views/`: `V2AuthView.vue`, `V2ShellView.vue`, `V2DiagnosticsView.vue`
- `src/components/`: `V2AiclawPanel.vue`, `V2ChatPane.vue`, `V2ContactsPane.vue`, `V2NotificationsPane.vue`, `V2ProfilePane.vue`, `V2RoomList.vue`, `V2RoomSettingsPanel.vue`
- `src/core/`: API 客户端、核心上下文、Pinia stores (`src/core/stores/{session,chat,contacts,aiclaw}.ts`)、Markdown/IME/序列号工具与类型定义
- `src/config/`: 部署地址规范化与诊断开关
- `src/platform/`: 跨端契约、Native/Web/Mock 实现与会话代次控制 (`sessionEpoch.ts`)
- `src/__tests__/`: Vitest 单元与回归测试

## Rust Backend Structure (`src-tauri/src/`)

- `src-tauri/src/lib.rs`: Tauri 应用初始化、模块声明与 `get_invoke_handlers()` 命令注册
- `src-tauri/src/main.rs`: 桌面端入口与 runtime guards
- `src-tauri/src/{session,scope,storage,http,ws,file,network_log,diagnostics}.rs`: 会话隔离、SQLite 存储读写、HTTP/WS 桥接、附件传输、网络日志与隔离诊断命令
- `src-tauri/src/common/`, `src-tauri/src/desktops/`, `src-tauri/src/mobiles/`, `src-tauri/src/utils/`, `src-tauri/src/webview_helper/`: 公共插件初始化、桌面端两窗/托盘管理、移动端启动/安全区/键盘辅助与平台守卫
- `src-tauri/entity/` 与 `src-tauri/migration/`: SeaORM 记录结构（`src-tauri/entity/src/models.rs`，导出 `entity::*`）与 SQLite 迁移（`src-tauri/migration/src/`，`migration::V2Migrator`）

## Security & Configuration

- 凭据与个人配置放入 ignored 本地文件（`.env.local`、`src-tauri/configuration/local.yaml`），禁止提交到 Git。
- 自动化测试使用的控件保持稳定 kebab-case `data-testid` 与 `aria-label`；更名时需同步测试选择器。
