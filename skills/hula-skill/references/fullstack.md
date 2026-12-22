# Fullstack Flow Guide

## Add or Update a Tauri Command End-to-End

1. Implement a `#[tauri::command]` in `src-tauri/src/` (e.g., `session.rs`, `storage.rs`, `http.rs`, `ws.rs`, `file.rs`, `diagnostics.rs`) and register it in `get_invoke_handlers()` inside `src-tauri/src/lib.rs`.
2. Update any shared record structs in `src-tauri/entity/src/models.rs` and TypeScript contracts in `src/platform/contracts/`.
3. Invoke the command from the corresponding native port in `src/platform/native/tauri*Port.ts` via `NativeBridge.invoke` (`src/platform/native/tauriInvoke.ts`) or `callScoped` (`src/platform/native/tauriStoragePort.ts`).
4. Keep the matching Web/H5 implementation (`src/platform/web/`) and mock implementation (`src/platform/mock/mockPlatform.ts`) aligned with the contract.
5. Add or update unit tests in `src/__tests__/` and `src-tauri/src/`.

## Typical Touch Points

- Rust commands & registration: `src-tauri/src/{session,storage,http,ws,file,diagnostics}.rs`, `src-tauri/src/lib.rs`
- Rust entities & migrations: `src-tauri/entity/src/models.rs`, `src-tauri/migration/src/lib.rs`
- Frontend contracts: `src/platform/contracts/`
- Native bridge & ports: `src/platform/native/tauriInvoke.ts`, `src/platform/native/tauri*Port.ts`
- Web & mock ports: `src/platform/web/`, `src/platform/mock/mockPlatform.ts`
