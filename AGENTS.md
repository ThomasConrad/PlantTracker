# AGENTS.md

This file provides repository guidance for working on Planty.

## Architecture Overview

Planty is a full-stack Progressive Web Application:

- **Frontend**: SolidJS + TypeScript + Tailwind CSS + Vite (PWA with service worker)
- **Backend**: Rust/Axum REST API with SQLite (SQLx) and session-based auth (axum-login)
- **Codegen**: OpenAPI spec generated from backend → TypeScript types for frontend
- **Dev ports**: Vite on `:3000` (proxies `/api` → `:3001`), Axum on `:3001`
- **Production**: Backend serves built frontend from `frontend/dist`

## Essential Commands

Use `just` (see `justfile` for full list):

| Task | Command |
|------|---------|
| Dev (both) | `just dev` |
| Backend only (cargo-watch) | `just backend` |
| Frontend only | `just frontend` |
| Build all | `just build` |
| Run tests (backend + E2E) | `just test` |
| Backend unit tests | `just test-backend` |
| E2E tests (pytest, parallel) | `just test-e2e` |
| E2E with filter | `just test-e2e-filter "keyword"` |
| Lint (ESLint + clippy) | `just lint` |
| Format (Prettier + rustfmt) | `just format` |
| Typecheck frontend | `just typecheck` |
| Generate OpenAPI + TS types | `just generate` |
| Generate TS types only | `just generate-types` |
| Run migrations | `just migrate` |
| New migration | `just migrate-new <name>` |

## Codegen Workflow

After changing backend API schemas or response structs:
1. `just generate` — rebuilds `generate-openapi` binary, outputs `frontend/src/api/openapi.json`, then generates `frontend/src/types/api-generated.ts`
2. Never hand-edit `api-generated.ts` or `openapi.json`

## Backend Gotchas

- **Binary name is `planty-api`** (not the default target): use `cargo run --bin planty-api` or `SQLX_OFFLINE=true cargo build --bin planty-api`
- **Second binary**: `generate-openapi` (in `src/bin/generate-openapi.rs`) — used only for codegen
- **SQLx offline mode**: The `.sqlx/` directory caches query metadata. Set `SQLX_OFFLINE=true` to build/check without a live database.
- **After modifying any SQL query** (including in tests): `DATABASE_URL="sqlite:planty.db" cargo sqlx prepare -- --tests` (run from `backend/`)
- **LLM providers**: OpenAI, Anthropic, Ollama, Mock — configured via env vars (see `backend/.env.example`)
- **Coach prompt**: `backend/src/llm/mod.rs` (`COACH_SYSTEM_PROMPT`) — responds JSON only (text + suggestions + input_requests + extracted_facts). No markdown.
- **Identify prompt**: `backend/src/handlers/identify.rs` (`IDENTIFY_SYSTEM_PROMPT`)

## Database Rules

- **NEVER delete `planty.db`**. It contains user data. If migrations are out of sync, fix by inserting into `_sqlx_migrations` or making the migration idempotent.
- Fix unrecorded migrations: `INSERT INTO _sqlx_migrations (version, description, installed_on, success, checksum, execution_time) VALUES (<version>, '<name>', datetime('now'), 1, X'00', 0);`
- **All new migrations must be idempotent**: use `CREATE TABLE IF NOT EXISTS`, or the CREATE→INSERT→DROP→RENAME pattern for ALTER TABLE in SQLite.
- Migrations live in `backend/migrations/` (numbered `001_` through `019_` currently).

## Frontend Notes

- SolidJS stores for state (`frontend/src/stores/`)
- Path alias: `@` → `frontend/src`
- Frontend does NOT use markdown rendering for coach messages — plain text with `whitespace-pre-wrap`
- Tests run via Vitest with jsdom environment

## Testing

- **Backend**: `cargo test` (in `backend/`). When adding fields to response structs (e.g. `PlantResponse`), check test files that manually construct them (e.g. `src/utils/calendar.rs` tests) — they won't compile with missing fields.
- **E2E**: Python pytest in `backend/test_e2e_pytest.py`. Runs with `-n 4` (parallel). Auto-creates `venv-e2e/` from `requirements-e2e.txt`.
- **Frontend**: `vitest run` (in `frontend/`)
- **CI** (`.github/workflows/ci.yml`): lint → test → build on PRs/pushes to `main`

## Key File Locations

- `frontend/src/types/api-generated.ts` — auto-generated types (do not edit)
- `frontend/src/api/openapi.json` — generated OpenAPI spec (do not edit)
- `backend/src/handlers/` — all API route handlers
- `backend/src/llm/` — AI coach providers (openai, anthropic, ollama, mock)
- `backend/migrations/` — SQLite migrations
- `backend/.sqlx/` — offline query cache
