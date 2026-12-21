# AGENTS.md — @raiton/search

## Purpose

Product search for Raiton: full-text, hybrid and vector search, facets,
synonyms, ranking profiles and zero-downtime reindexing. The module
orchestrates the host Raiton runtime and never reimplements auth, queues,
events, scheduler or schema-first contracts.

## Commands

```bash
bun install
bun run typecheck
bun test tests
bun run source/bin/index.ts search doctor
```

## Invariants

- Each capability is independently enableable; disabled capabilities fail with
  `SEARCH_CAPABILITY_DISABLED` and mount no route, command, MCP tool or consumer.
- Configuration is validated at startup and fails closed: unknown capabilities,
  missing dependencies, invalid values, incomplete adapters and required
  missing secrets throw actionable `SEARCH_*` errors.
- ORM-agnostic core: never import Prisma, Drizzle, TypeORM, Kysely, Sequelize or
  a concrete SQL client from `source/`. Persistence goes through `SearchAdapter`.
- Tenant isolation: in multi-tenant mode the tenant is resolved server-side;
  absent, unknown or foreign resources return the same not-found refusal.
- ACL, principal, organization and tenant filters apply fail-closed before
  scoring, facets and highlights; masked fields are never exposed.
- Every action has one CQRS contract and handler reused by REST, GraphQL, MCP,
  Studio and the CLI.
- Reindexing builds a new inactive version, persists its cursor per batch, keeps
  the old index serving, and switches atomically only after completion.
- No secret in logs, events, errors, fixtures or snapshots.
- `specs/` and `.specify/` are local only and never committed.
- Documentation is bilingual: `README.md` / `docs/*.md` in English,
  `README.fr.md` / `docs/*.fr.md` in French. Never create `README.en.md`.

## Key files

- `source/types.ts` — capabilities, entities, filters, config and adapter contract.
- `source/config.ts` — defaults, capability resolution, validation and config file helpers.
- `source/adapters/memory.ts` — `MemoryRepository`, `MemorySearchAdapter`, `validateSearchAdapter`.
- `source/services/` — analyzer/embeddings, access control, indexing, documents,
  search (full-text/hybrid/vector/facets), synonyms, rankings, reindex, audit,
  metrics and hooks.
- `source/kernel.ts` — `SearchKernel`, `SearchRuntime`, health and event publishing.
- `source/plugin.ts` — idempotent Raiton plugin and `searchHealth()`.
- `source/cqrs/`, `source/http/`, `source/controllers/`, `source/mcp/`,
  `source/graphql/`, `source/studio/`, `source/agents/` — surfaces.
- `source/jobs.ts` — job descriptors and `planSearchJobs(config)`.
- `source/persistence/` — canonical model, multi-dialect SQL and ORM skeletons.
- `source/cli/`, `source/commands/`, `source/bin/`, `main.console.ts` — CLI.
