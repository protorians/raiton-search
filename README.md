# @raiton/search — Search

**English** | [Français](./README.fr.md)

> Full-text, hybrid, vector search, facets, synonyms and reindexing.

**Family** : Application Services & DX  
**Target framework** : Raiton `6.22.0-beta.48`

## Role

`@raiton/search` provides product search: full-text, hybrid text + vector, facets, synonyms, ranking profiles and reindexing. It powers interfaces and business kits, and shares its vector indexes with `@raiton/knowledge` when RAG needs them.

## Capabilities

| Capability | Description | Depends on |
|---|---|---|
| `full-text` | Inverted index, linguistic analysis, relevance and highlighting. | — |
| `hybrid` | Text + vector combination with weighting and reranking. | full-text |
| `vector` | Vector search through `@raiton/ai` embeddings. | hybrid |
| `facets` | Aggregations, facet filters and counts. | full-text |
| `synonyms` | Synonyms, stop words, dictionaries and per-index rules. | full-text |
| `reindex` | Full or incremental reindexing, zero downtime and resume. | full-text |

## Surfaces

- **REST**: routes generated from schema-first contracts.
- **GraphQL**: optional surface delegated to the same handlers and guards.
- **MCP**: `search.query`, `search.index`, `search.reindex`, `search.status`.
- **CLI**: `raiton search init`, `raiton search index`, `raiton search query`, `raiton search reindex`, `raiton search doctor`.
- **Studio**: admin resources generated from contracts.

## Dependencies

- **`@raiton/ai`**: embeddings and reranking.
- **`@raiton/knowledge`**: vector indexes and RAG retrieval.
- **`@raiton/auth`**: principal, tenant and ACL.
- **`@raiton/compliance`**: classification and masking.
- **`@raiton/studio`**: index inspection and reindexing.

## "Raiton Bolt 2026" standard

- [x] Toggleable capabilities and validated configuration.
- [x] Adapter contract + in-memory + ORM generation.
- [x] Schema-first contracts → REST, OpenAPI, client, MCP, structured outputs.
- [x] CQRS, events, queues, outbox and idempotency.
- [x] CLI, diagnostics, migrations and Studio resources.
- [x] Vault, compliance and AI hooks.
- [x] FR/EN documentation, tests and contract snapshots.

## Getting started with SpecKit

> The `.specify/` scaffold and `.agents/skills/` skills are shared from `raiton-auth`. Copy these folders into the module (or run SpecKit from the module repository) before running the commands.

```bash
# From the module directory
$speckit-clarify specs/001-search-foundation/spec.md
$speckit-plan specs/001-search-foundation/spec.md
$speckit-tasks specs/001-search-foundation/spec.md
```
