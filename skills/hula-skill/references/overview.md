# HuLa Overview

## Stack

- Tauri v2 + Rust (edition 2024)
- Vue 3 (Composition API, `<script setup>`) + Vite 7 + TypeScript
- Pinia (setup stores; V2 stores opt out of persistence via `createV2StoreOptions()`)
- Vue Router (preserving `/v2/login`, `/v2/chat`, gated `/v2/diagnostics`)
- UnoCSS + Sass
- SeaORM + bundled SQLite (`libsqlite3-sys`, unencrypted local DB `aichat_v2.sqlite` isolated per deployment and account)
- `dompurify` + `crypto-js`

## Repo Layout

- `src/` frontend source
  - `views/`, `components/`, `config/`, `core/` (including `core/stores/`), `platform/` (`contracts/`, `native/`, `web/`, `mock/`), `router/`, `stores/`, `styles/`, `typings/`, `__tests__/`
- `src-tauri/` Rust backend
  - `src/` application entry (`lib.rs`, `main.rs`), core modules (`session.rs`, `scope.rs`, `storage.rs`, `http.rs`, `ws.rs`, `file.rs`, `network_log.rs`, `diagnostics.rs`), platform modules (`common/`, `desktops/`, `mobiles/`, `utils/`, `webview_helper/`)
  - `entity/` SeaORM/serde record models (`src/models.rs`, re-exported at crate root `entity::*`)
  - `migration/` SeaORM SQLite migrations (`src/lib.rs` `V2Migrator`, `src/m20261210_000001_v2_init.rs`, `src/m20261212_000002_v2_room_join_after_seq.rs`)
  - `capabilities/`, `configuration/`, `gen/` (`android/`, `apple/`, `schemas/`), `icons/`, `tray/`
- `tauri-plugin-hula/` local Tauri mobile plugin (retained)

## Aliases

- `@/` -> `src/`
- `~/` -> repo root

## Conventions

- Use 2-space indent and LF line endings.
- Prefer `<script setup>` and the Composition API.
- Prefer UnoCSS utilities; use `src/styles/scss/global/variable.scss` for shared tokens.
- Use `storeToRefs` when destructuring Pinia state.
- Do not change `.rules` unless asked.
- Do not add secrets to tracked files; use `.env.local` or git-ignored `src-tauri/configuration/local.yaml`.

## Common Files

- Router: `src/router/index.ts`
- Pinia entry: `src/stores/index.ts`
- Platform container: `src/platform/index.ts` and `src/platform/runtime.ts`
- Native invoke bridge: `src/platform/native/tauriInvoke.ts`
- Native ports: `src/platform/native/tauri{Auth,File,Http,Storage,Window,Ws}Port.ts`
- Theme tokens: `src/styles/scss/global/variable.scss`
