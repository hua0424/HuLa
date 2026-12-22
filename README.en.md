<p align="center">
  <img width="350px" height="150px" src="public/hula.png"/>
</p>

<p align="center">A cross-platform instant messaging client built with Tauri v2, Vite 7, Vue 3, and TypeScript</p>

<p align="center">
  <a href="README.md">中文</a> | English
</p>

## Supported Platforms

| Platform | Notes |
| --- | --- |
| Windows | Windows 10 / 11 (Tauri v2 desktop) |
| macOS | macOS 10.15+ (Tauri v2 desktop) |
| Linux | Ubuntu 22.04+ (Tauri v2 desktop) |
| Android | Android 8.0+ / API 26+ (mobile capability and configuration retained) |
| iOS | iOS 13.0+ (mobile capability and configuration retained) |
| Web / H5 | Modern desktop and mobile browsers (`TAURI_ENV_PLATFORM=web`) |

## Architecture Overview

- **Frontend (`src/`)**: Vue 3 (`<script setup>`), TypeScript, Pinia, Vue Router, and UnoCSS. Platform ports (`auth`, `http`, `ws`, `storage`, `file`, `window`) live under `src/platform/` with Native (`native/`), Web/H5 (`web/`), and Mock (`mock/`) implementations.
- **Backend (`src-tauri/src/`)**: Rust, Tauri v2, Tokio, Reqwest, `tokio-tungstenite`, and SeaORM over SQLite (`src-tauri/entity/` and `src-tauri/migration/`), providing deployment- and account-isolated session management, local persistence, attachment transfers, and desktop/mobile shell integration.
- **Compatibility**: Preserves `/v2/login`, `/v2/chat` (`/` redirects to `/v2/login`), HTTP `/api/v2`, WebSocket `/ws/chat` (`v:2`), Tauri `v2_*` invoke commands, and existing isolated SQLite / IndexedDB schemas.

## Quick Start

See [docs/project_guide.md](docs/project_guide.md) and [docs/agent-reference.md](docs/agent-reference.md) for detailed setup and architecture notes.

```bash
# Install dependencies
pnpm install

# Run desktop development mode
pnpm run tauri:dev

# Run Web/H5 development mode
pnpm run web:dev

# Build Web/H5 bundle
pnpm run web:build

# Build desktop installer
pnpm run tauri:build
```

## Verification

```bash
# Lint and format check
pnpm run check

# TypeScript / Vue typecheck
pnpm exec vue-tsc --noEmit

# Frontend unit tests
pnpm run test:run

# Rust check and library tests
cd src-tauri && cargo check && cargo test --lib
```

## License

Licensed under the [Apache-2.0](LICENSE) License.
