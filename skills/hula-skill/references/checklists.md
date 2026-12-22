# Checklists

## Frontend Changes

- Confirm platform (desktop, mobile, or web/H5) and target view/component.
- Reuse existing view/component patterns from `src/views/` and `src/components/`.
- Preserve existing `/v2/login`, `/v2/chat`, and gated `/v2/diagnostics` routes in `src/router/index.ts`.
- Use UnoCSS utilities and shared tokens from `src/styles/scss/global/variable.scss`.
- Keep `data-testid` and `aria-label` hooks stable for automated tests.

## Backend Changes

- Add `#[tauri::command]` under `src-tauri/src/` and register it in `get_invoke_handlers()` inside `src-tauri/src/lib.rs`.
- Preserve `v2_*` command names, Tauri event names, and isolated `aichat_v2.sqlite` paths.
- Update `src-tauri/entity/src/models.rs` and `src-tauri/migration/src/` when schema changes without altering existing `seaql_migrations` version names.

## Fullstack Changes

- Update TypeScript port contracts in `src/platform/contracts/`.
- Update `src/platform/native/`, `src/platform/web/`, and `src/platform/mock/mockPlatform.ts` consistently.
- Guard async native calls with `sessionEpoch` to prevent cross-account stale callbacks.
- Validate payload and response types end-to-end with Vitest and `cargo test --workspace --lib`.

## Build/Release Work

- Run `pnpm check`, `pnpm exec vue-tsc --noEmit`, `pnpm test:run`, and `cargo check --workspace`.
- Avoid touching `.rules`, `.husky/`, or committing `dist/` / `src-tauri/configuration/local.yaml`.
