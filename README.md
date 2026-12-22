<p align="center">
  <img width="350px" height="150px" src="public/hula.png"/>
</p>

<p align="center">基于 Tauri v2、Vite 7、Vue 3 和 TypeScript 构建的跨平台即时通讯客户端</p>

<p align="center">
  中文 | <a href="README.en.md">English</a>
</p>

## 支持平台

| 平台 | 说明 |
| --- | --- |
| Windows | Windows 10 / 11（Tauri v2 桌面端） |
| macOS | macOS 10.15+（Tauri v2 桌面端） |
| Linux | Ubuntu 22.04+（Tauri v2 桌面端） |
| Android | Android 8.0+ / API 26+（保留移动端能力与配置） |
| iOS | iOS 13.0+（保留移动端能力与配置） |
| Web / H5 | 支持现代浏览器与移动端响应式视口（`TAURI_ENV_PLATFORM=web`） |

## 架构概览

- **前端 (`src/`)**：Vue 3 (`<script setup>`) + TypeScript + Pinia + Vue Router + UnoCSS。通过 `src/platform/` 抽象 Auth、HTTP、WS、Storage、File、Window 端口，分别适配原生 Tauri（`src/platform/native/`）与浏览器 Web/H5（`src/platform/web/`）。
- **后端 (`src-tauri/src/`)**：Rust + Tauri v2 + Tokio + Reqwest + `tokio-tungstenite` + SeaORM/SQLite（`src-tauri/entity/` 与 `src-tauri/migration/`），实现按部署与账号隔离的会话管理、本地消息存储、文件传输与桌面/移动端集成。
- **兼容性**：默认路由保留 `/v2/login`、`/v2/chat`（`/` 重定向至 `/v2/login`），通信协议保留 HTTP `/api/v2`、WS `/ws/chat`（`v:2`）与既有 Tauri `v2_*` 命令及隔离存储 schema。

## 快速开始

详细环境配置与目录说明见 [项目入门手册](docs/project_guide.md) 与 [技术参考](docs/agent-reference.md)。

```bash
# 安装依赖
pnpm install

# 启动桌面端开发模式
pnpm run tauri:dev

# 启动 Web/H5 开发模式
pnpm run web:dev

# 构建 Web/H5 产物
pnpm run web:build

# 构建桌面端安装包
pnpm run tauri:build
```

## 验证命令

```bash
# 代码规范与格式化检查
pnpm run check

# TypeScript / Vue 类型检查
pnpm exec vue-tsc --noEmit

# 前端单元测试
pnpm run test:run

# Rust 检查与单测
cd src-tauri && cargo check && cargo test --lib
```

## 开源许可

本项目遵循 [Apache-2.0](LICENSE) 开源许可协议。
