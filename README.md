# @raiton/search — Search

**English** | [Français](./README.fr.md)

> Full-text, hybrid and vector search, facets, synonyms and zero-downtime reindexing.

**Family**: Application Services & DX  
**Target framework**: Raiton `6.22.0-beta.48`

## Role

`@raiton/search` provides product search for the Raiton framework: a typed,
ORM-agnostic index contract, deterministic in-memory full-text search with
relevance, highlighting and pagination, hybrid text + vector search driven by
injected embedding providers, facet aggregations, per-index synonyms and stop
words, ranking profiles and zero-downtime reindexing with cursor resume.

It powers interfaces and business kits and shares its vector field contract
with `@raiton/knowledge` when RAG needs embeddings. It is not a RAG engine, a
database or an analytics engine.

## Capabilities

| Capability | Description | Depends on |
|---|---|---|
| `foundation` | Kernel, validated config, adapter contract, plugin, health and CLI. | — |
| `full-text` | Inverted index, analyzers, relevance, highlighting, pagination and filters. | `foundation` |
| `hybrid` | Weighted text + vector combination with optional rerank and trace. | `full-text` |
| `vector` | Cosine similarity search over injected or deterministic hash embeddings. | `hybrid` |
| `facets` | Term and numeric-range aggregations over the filtered result set. | `full-text` |
| `synonyms` | Synonym sets per index and locale, expansion at query time. | `full-text` |
| `reindex` | Full or incremental reindexing, cursor resume, atomic version switch. | `full-text` |

`foundation` is always included. Capabilities accept canonical names, 3-digit
codes (`001`–`007`) and aliases; missing dependencies are refused fail-closed
with `SEARCH_CAPABILITY_DEPENDENCY`.

## Quick start

```ts
import {
  createSearchKernel,
  MemorySearchAdapter,
} from "@raiton/search"

const kernel = createSearchKernel({
  capabilities: ["foundation", "full-text", "facets", "synonyms", "reindex"],
  maxPageSize: 50,
}, {
  adapter: new MemorySearchAdapter(),
  validateSecrets: false, // set SEARCH_SIGNING_KEY / SEARCH_ENCRYPTION_KEY when required
})

await kernel.indexes.create({
  name: "products",
  fields: [
    { name: "title", type: "text", searchable: true, weight: 2 },
    { name: "category", type: "keyword", filterable: true, facetable: true },
    { name: "price", type: "number", filterable: true, facetable: true },
  ],
})

await kernel.documents.index("products", {
  documentId: "p1",
  fields: { title: "Wireless Bluetooth Headphones", category: "audio", price: 199 },
  acl: ["*"], // default inside the tenant
})

const result = await kernel.search.query({
  index: "products",
  q: "wireless headphones",
  filters: [{ field: "category", op: "eq", value: "audio" }],
  facets: ["category", "price"],
})
console.log(result.hits[0].highlights.title) // ["<mark>Wireless</mark> ..."]
```

In a Raiton application, mount the Bolt through the Artifact Bridge
(`package.json#raiton.artifacts` points to `source/artifacts.ts`); do not
register routes, jobs or MCP tools manually. Configure it under
`raiton.config.*` (`search` section) or `raiton-search.config.json`.

## Surfaces

- **REST**: `/search/*` routes generated from schema-first contracts, guarded by
  `@Authenticate("jwt")` and scopes (`search:read`, `search:index`,
  `search:query`, `search:reindex`, `search:synonyms`, `search:ranking`).
- **GraphQL**: optional `SearchQuery` resolver and mutations delegating to the
  same kernel services.
- **CQRS**: one command/query contract and handler per action.
- **MCP**: `search.query` (`search:query`), `search.index` (`search:index`),
  `search.reindex` (`search:reindex`), `search.status` (`search:read`).
- **CLI**: `raiton search init|index|query|reindex|doctor|capabilities|generate`.
- **Studio**: resources generated from the CQRS contracts.

## Search behavior

- **Analyzer**: lowercase, punctuation split, configurable French/English stop
  words and simple stemming. Analyzers are declared globally and per index.
- **Scoring**: term frequency × field weight × ranking profile weights, exact
  phrase boost and additive boost rules. Ties sort by `updatedAt` then
  `documentId`.
- **Filters**: `eq`, `in`, `range`, `boolean` on declared `filterable` fields;
  `ownerId` and `organizationId` metadata filters are also supported.
- **Facets**: computed over the accessible documents matching the query and
  **all active filters** (including combined facet filters), before pagination.
  Term counts are sorted by count then value. Numeric ranges use `[from, to)`.
- **Highlights**: matched tokens are wrapped in `<mark>` in searchable,
  unmasked fields. Masked fields never appear in results, highlights or facets.
- **Hybrid/vector**: cosine similarity over injected `embeddingProvider` or
  deterministic hash embeddings. Hybrid score = normalized text × textWeight +
  clamped cosine × vectorWeight. Weights come from the ranking profile or
  configuration. An optional `rerank` hook can reorder hits and is traced.
- **Synonyms**: groups of at least two terms; duplicates and terms shared across
  groups (loops) are rejected. Expansion adds synonym stems at
  `synonyms.expansionWeight`; locale filters apply when provided.
- **Reindexing**: builds a new inactive index version in batches, persists the
  cursor after each transactional batch, leaves the old version serving, and
  switches atomically only after completion. Incremental mode carries over
  unchanged documents and processes the delta after `since` (defaults to the
  active version's `lastReindexedAt`). Old versions are archived by default or
  removed when `reindex.keepOldVersions` is false.

## Security & multi-tenancy

- In `multiTenant` mode every operation requires a server-resolved tenant; the
  tenant is never taken from a client filter.
- Cross-tenant reads/writes return the same not-found refusal as missing
  resources. Audit entries are tenant-scoped.
- Documents are filtered fail-closed before scoring or facets:
  1. tenant equality;
  2. ACL `"*"` or the actor principal/role appearing in `acl`;
  3. organization-scoped documents require the actor organization or ownership.
- `acl` defaults to `["*"]` only when neither `acl` nor `principals` is
  supplied; pass explicit ACLs for restricted documents.
- Optional hooks: `vault.encrypt`, `vault.sign`, `vault.blindIndex` (filtering
  masked fields via blind indexes), `compliance.evidence`, `compliance.erase`,
  `agents.resources`, `embeddingProvider`, `rerank` and `beforeReindexBatch`.
- Secrets `SEARCH_SIGNING_KEY` and `SEARCH_ENCRYPTION_KEY` are optional unless
  `secrets.requireSigningKey` / `secrets.requireEncryptionKey` is enabled;
  startup and diagnostics then fail closed.

## Configuration

`raiton-search.config.json` (version 1) is validated at startup:

- `capabilities`, `multiTenant`, `defaultIndex` (`"default"`).
- `analyzers`, `defaultAnalyzer` (`"standard"`), `tokenizer`, `stopWords`,
  `stemming`.
- `maxPageSize` (100), `defaultPageSize` (10), `maxQueryLength` (512).
- `hybrid` (`0.7` / `0.3`), `embeddings` (`dimensions: 16`, `fallbackHash:
  true`), `facets.maxFacets` / `maxValues`, `ranking.phraseBoost`,
  `synonyms.expansionWeight`.
- `reindex` (`batchSize: 50`, `keepOldVersions: true`, `staleAfterSeconds`).
- `quotas` (`maxIndexes`, `maxDocumentsPerIndex`, `maxReindexJobs`).
- `persistence` (`orm`, `dialect`, `directory`, `tablePrefix`, `manifest`),
  `secrets`, `observability`, `audit`.

## Migrations & persistence

Persistence is ORM-agnostic: the core never imports an ORM. `SearchAdapter`
exposes six repositories (`indices`, `documents`, `synonyms`,
`rankingProfiles`, `reindexJobs`, `audit`) and a serialized `transaction`.
`raiton search generate` writes multi-dialect SQL (`schema.sql`), table maps,
TypeScript models and an adapter skeleton, plus `raiton-search.persistence.json`.
Diagnostics report pending migrations without applying them automatically.

## CLI

```bash
bun run source/bin/index.ts search init --capabilities full-text,facets
bun run source/bin/index.ts search index --index products --schema schema.json --document doc.json --json
bun run source/bin/index.ts search query --index products --query "wireless" --facets category --json
bun run source/bin/index.ts search reindex --index products --mode full --json
bun run source/bin/index.ts search doctor --json
bun run source/bin/index.ts search capabilities --json
bun run source/bin/index.ts search generate --orm drizzle --dialect postgres
```

Exit codes are stable: `0` success, `1` usage/validation/refusal (including
missing `--force` confirmation for destructive `index --delete`), `2`
configuration/prerequisite/diagnostic failure.

## Jobs

`planSearchJobs(config)` returns descriptors filtered by active capabilities:
reindex processing/recovery (`search-reindex` queue), synonym refresh and index
optimize/cleanup (`search-maintenance` queue), each with deduplication keys,
retry policy and DLQ.

## Testing

```bash
bun install
bun run typecheck
bun test tests
```

All tests are deterministic: inject an `now` clock, use
`MemorySearchAdapter`, deterministic hash embeddings or a fake provider, and
never call the network.

## Errors

Every public error exposes a stable `SEARCH_*` code, an HTTP status, a French
default message and a documentation link. See [docs/errors.md](./docs/errors.md)
(English) and [docs/errors.fr.md](./docs/errors.fr.md) (French).

## License

MIT
