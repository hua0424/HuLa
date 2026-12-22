# Frontend Guide

## Default Stack

- Vue 3 Composition API with `<script setup>`
- Vite 7 + TypeScript
- Pinia for state management
- Vue Router for routing
- UnoCSS + Sass for styling

## File Placement

- Views: `src/views/` (`V2AuthView.vue`, `V2ShellView.vue`, `V2DiagnosticsView.vue`)
- Components: `src/components/`
- Routes: `src/router/index.ts`
- Pinia entry: `src/stores/index.ts`
- Feature stores: `src/core/stores/` (`session.ts`, `chat.ts`, `contacts.ts`, `aiclaw.ts`)
- Core logic & API: `src/core/`
- Deployment & diagnostics config: `src/config/`
- Cross-platform ports: `src/platform/{contracts,native,web,mock}/`
- Unit & regression tests: `src/__tests__/`

## Pinia Patterns

- Use setup-style stores with `createV2StoreOptions()` (`persist: false`) so account data never leaks to shared `localStorage`: `defineStore('v2-example', () => { ... }, createV2StoreOptions())`.
- Keep imperative logic inside store actions.
- Use `storeToRefs` when destructuring state in components.

## Styling

- Prefer UnoCSS utilities for simple styling.
- Use `src/styles/scss/global/variable.scss` for shared semantic tokens.
- Consume tokens via `bg-[--token]`, `text-[--token]`, `border-[--token]`.

## Routing and Views

- Preserve `/v2/login`, `/v2/chat`, `/` redirect to `/v2/login`, and gated `/v2/diagnostics` in `src/router/index.ts`.
- Use `@/` for `src/` imports and `~/` for repo-root imports.
- Keep stable kebab-case `data-testid` and `aria-label` attributes on controls targeted by automated tests.
