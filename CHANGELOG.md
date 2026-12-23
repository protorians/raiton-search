# Changelog

All notable changes to `@raiton/search` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses SemVer.

## 0.1.0-beta.2 — 2026-12-23

### Added

- Decorated mountable artifacts (controllers, CQRS handlers, GraphQL resolvers, MCP servers, schedulers and queue processors) with `@Hookable()` so host applications can observe them with `@HookFor` hooks, plus `tests/hookable.test.ts`.

### Changed

- Raised the Raiton target framework range to `6.23.2-beta.51` across the manifest, configuration and documentation.
- Aligned bilingual documentation with English as the default version.

## [0.1.0-beta.1] — 2026-12-17

### Added

- Foundation: capability normalization (names, aliases, 3-digit codes),
  fail-closed dependency and configuration validation, config file helpers,
  optional/required secret validation, kernel runtime, plugin, health report
  and lifecycle events.
- ORM-agnostic `SearchAdapter` contract with six repositories and serialized
  transactional rollback, in-memory `MemorySearchAdapter` and fail-closed
  `validateSearchAdapter`.
- Versioned index management with field types (`text`, `keyword`, `number`,
  `boolean`, `date`, `vector`), analyzers, configurable stop words and schema
  validation.
- Document indexing and atomic batch indexing with validation, idempotent
  upsert, version increments, masked fields, blind indexes and vault hooks.
- Deterministic in-memory full-text search with relevance scoring, exact phrase
  boost, ranking profiles, highlighting, pagination, filters (`eq`, `in`,
  `range`, `boolean`) and facet aggregations with numeric ranges.
- Hybrid and vector search with cosine similarity, injected or deterministic
  hash embeddings, configurable weighting, rerank hook and trace.
- Synonym sets per index and locale with loop/duplicate validation and query
  expansion.
- Ranking profiles with field weights, boost rules, phrase boost and hybrid
  weights.
- Full and incremental reindexing with cursor resume, batch pause, failure
  recovery, audit/events and atomic active-version switch preserving old
  versions.
- Multi-tenant isolation, ACL/principal/organization fail-closed filtering,
  capability gating, quotas and audit trail with sanitization.
- Surfaces: schema-first CQRS contracts and handlers, REST contracts and
  controller, GraphQL resolver, MCP tools (`search.query`, `search.index`,
  `search.reindex`, `search.status`), agent tools, Studio resources, job
  descriptors and CLI (`init`, `index`, `query`, `reindex`, `doctor`,
  `capabilities`, `generate`).
- Canonical persistence model, multi-dialect SQL, models and adapter skeleton
  generator.
- Bilingual documentation (English/French), error catalogue, `llms.txt`,
  `AGENTS.md` and deterministic tests.
