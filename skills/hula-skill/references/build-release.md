# Build and Release Guide

## Common Commands

- Install deps: `pnpm install` (runs `scripts/check-all.js` and checks `src-tauri/configuration/local.yaml`)
- Desktop dev: `pnpm tauri:dev`
- Web/H5 dev: `pnpm web:dev`
- Web/H5 build: `pnpm web:build` (or in PowerShell: `$env:TAURI_ENV_PLATFORM = "web"; pnpm exec vite build`)
- Desktop build (interactive): `pnpm tauri:build`
- Windows debug binary (unsigned): `pnpm exec tauri build --debug --no-bundle`
- Windows debug NSIS installer: `pnpm exec tauri build --bundles nsis --debug` (requires `TAURI_SIGNING_PRIVATE_KEY` only for updater `.sig` signing)
- Lint/format check: `pnpm check`
- Auto-fix: `pnpm check:write`
- Vue formatting: `pnpm format:vue` or `pnpm format:all`
- Typecheck: `pnpm exec vue-tsc --noEmit`
- Frontend tests: `pnpm test:run`
- Rust check & tests: `cd src-tauri && cargo check --workspace && cargo test --workspace --lib`
- Commit helper: `pnpm commit`

## Notes

- Use the registry configured in `.npmrc`. Override locally only if needed.
- Avoid committing secrets; use `.env.local` and git-ignored `src-tauri/configuration/local.yaml`.
