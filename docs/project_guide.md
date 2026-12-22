# HuLa 项目入门手册

<p align="center">
  <img width="350px" height="150px" src="../public/hula.png"/>
</p>

<p align="center">基于 Tauri v2、Vite 7、Vue 3 和 TypeScript 构建的跨平台即时通讯客户端开发指南</p>

---

## 环境要求

| 环境 | 版本要求 | 说明 |
|---|---|---|
| Node.js | `^20.19.0` 或 `>=22.12.0` | JavaScript 运行环境 |
| pnpm | `>=11` | 包管理器，必须使用 pnpm |
| Rust | `>=1.88.0` | Tauri v2 后端编译环境（edition 2024） |
| Git | `2.0+` | 版本控制 |

### 支持平台

| 平台 | 说明 |
|---|---|
| Windows | Windows 10 / 11（需 MSVC Build Tools 与 WebView2 Runtime） |
| macOS | macOS 10.15+ |
| Linux | Ubuntu 22.04+（需 WebKitGTK 4.1 等 Tauri 系统依赖） |
| Android | Android 8.0+ (API 26+) |
| iOS | iOS 13.0+ |
| Web / H5 | 现代浏览器（`TAURI_ENV_PLATFORM=web`） |

---

## 安装与启动

```bash
# 安装依赖（preinstall 会自动校验本地环境与 local.yaml）
pnpm install

# 启动桌面端开发环境
pnpm run tauri:dev

# 启动 Web/H5 开发环境
pnpm run web:dev

# 构建 Web/H5 静态产物（输出到 dist/）
pnpm run web:build

# 构建桌面端安装包（交互式）
pnpm run tauri:build

# Windows 调试版 NSIS 安装包
pnpm exec tauri build --bundles nsis --debug
```

### 质量检查与测试

```bash
# Biome 代码检查
pnpm run check

# TypeScript / Vue 类型检查
pnpm exec vue-tsc --noEmit

# 前端单元测试
pnpm run test:run

# Rust 编译与单元测试
cd src-tauri && cargo check && cargo test --lib
```

---

## 项目目录结构

```text
HuLa/
├── src/                         # Vue 3 + TypeScript 前端源码
│   ├── __tests__/               # Vitest 单元测试与回归测试
│   ├── assets/fonts/            # 字体资源
│   ├── components/              # 界面组件（聊天、联系人、通知、AIClaw、设置等）
│   ├── config/                  # 部署地址解析与诊断门控配置
│   ├── core/                    # API、核心上下文、Pinia stores 与领域工具
│   ├── platform/                # 跨端端口契约及 Native / Web / Mock 实现
│   ├── router/index.ts          # Vue Router 入口（保留 /v2/login、/v2/chat 等路由）
│   ├── stores/index.ts          # Pinia 实例入口
│   ├── styles/scss/global/      # 全局样式与主题变量
│   ├── typings/                 # TypeScript 声明文件
│   ├── views/                   # 页面视图（登录、主壳层、诊断页）
│   ├── App.vue                  # 根组件
│   └── main.ts                  # 应用入口
├── src-tauri/                   # Tauri v2 Rust 后端源码
│   ├── capabilities/            # Tauri 权限配置（default / desktop / mobile）
│   ├── configuration/           # 应用配置模板（local.yaml 为本地忽略文件）
│   ├── entity/                  # SeaORM 实体定义
│   ├── gen/                     # Android / iOS 原生工程与 schema 文件
│   ├── icons/                   # 应用图标
│   ├── migration/               # SQLite 迁移定义（V2Migrator）
│   ├── src/                     # Rust 核心模块（session/scope/storage/http/ws/file/desktops/mobiles 等）
│   ├── tray/                    # 系统托盘图标
│   ├── Cargo.toml               # Rust Workspace 配置
│   └── tauri*.conf.json         # Tauri 基础与各平台配置
├── build/config/                # Vite 构建辅助配置
├── public/                      # 静态资源（favicon 与 Logo）
├── scripts/                     # 环境检查、Web 启动与打包脚本
├── docs/                        # 开发文档
├── package.json
├── tsconfig.json
├── vite.config.ts
├── vitest.config.ts
└── biome.json
```

---

## 联调地址配置

- **Web / H5**：默认使用同源 `/api/v2` 与 `/ws/chat`，开发代理目标可通过环境变量 `VITE_V2_PROXY_TARGET` 配置（默认 `http://localhost:8088`）；也可通过 `.env.local` 覆写 `VITE_V2_API_BASE_URL` / `VITE_V2_WS_URL`。
- **桌面端 / 移动端**：原生端可通过 `VITE_V2_API_BASE_URL` / `VITE_V2_WS_URL` 指向目标后端，并按部署地址与账号 ID 在独立目录 `$APPDATA/aichat_v2/accounts/...` 下隔离存储 `aichat_v2.sqlite` 与附件缓存。`src-tauri/configuration/local.yaml` 由 `pnpm install` 自动初始化并保持 git-ignored，禁止提交真实密钥或本地配置。

---

## 提交规范

项目遵循 Conventional Commits 规范，常用前缀包括 `feat`、`fix`、`refactor`、`docs`、`test`、`chore`。提交前请确保 `pnpm check`、`pnpm exec vue-tsc --noEmit`、`pnpm test:run` 以及 Rust 检查通过。
