# Backend Guide (Tauri + Rust)

## Module Locations

- Core Tauri commands & runtime modules: `src-tauri/src/{session,scope,storage,http,ws,file,network_log,diagnostics}.rs`
- Common plugin initialization: `src-tauri/src/common/`
- Desktop-specific logic (two-window lifecycle, tray, macOS events): `src-tauri/src/desktops/`
- Mobile-specific logic (Android/iOS init, splash, keyboard, safe area): `src-tauri/src/mobiles/` and `src-tauri/src/webview_helper/`
- Runtime environment guards: `src-tauri/src/utils/`

## Add a New Command

1. Define a `#[tauri::command]` function in the appropriate module under `src-tauri/src/` (or add a new module and export `pub mod ...;` in `src-tauri/src/lib.rs`).
2. Register the command in `get_invoke_handlers()` (`tauri::generate_handler![...]`) inside `src-tauri/src/lib.rs`.
3. Keep signatures `async` when IO, network, or SQLite access is involved, and validate `session_epoch` where session isolation applies.

## Database

- Record structs live in `src-tauri/entity/src/models.rs` (re-exported at crate root `entity::*`).
- SQLite migrations live in `src-tauri/migration/src/` (`V2Migrator` in `lib.rs`, preserving existing migration file names and `seaql_migrations` version identifiers).
- Databases are isolated per deployment and account under `$APPDATA/aichat_v2/accounts/<deploymentHash>_<safeAccountKey>/aichat_v2.sqlite` (overridable via `HULA_V2_DATA_DIR`).

## Shared State

- Access shared session and DB state via `tauri::State<'_, crate::AppData>` (`state.v2_session`).
- Keep long operations async to avoid blocking the runtime.
