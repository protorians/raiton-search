**English** | [Français](./errors.fr.md)

# Error catalogue — @raiton/search

Every error has a stable code, an HTTP status, a French default message and a
documentation anchor. Codes never reveal whether a record or tenant exists.

| Code | Status | Meaning | Remediation |
|---|---|---|---|
| `SEARCH_CONFIG_INVALID` | 500 | Configuration is invalid. | Fix the reported fields; run `raiton search doctor`. |
| `SEARCH_CONTRACT_INCOMPATIBLE` | 500 | Config or contract version is incompatible. | Use the supported config version (`configVersion: 1`). |
| `SEARCH_CAPABILITY_UNKNOWN` | 500 | Unknown capability. | Use an id, 3-digit code or alias from `CAPABILITIES`. |
| `SEARCH_CAPABILITY_DEPENDENCY` | 500 | A capability dependency is missing. | Enable the required capability (e.g. `full-text` before `facets`). |
| `SEARCH_CAPABILITY_DISABLED` | 403 | Capability is disabled. | Enable it in configuration. |
| `SEARCH_SECRET_MISSING` | 500 | A required secret environment variable is absent. | Define `SEARCH_SIGNING_KEY` / `SEARCH_ENCRYPTION_KEY` or disable the requirement. |
| `SEARCH_ADAPTER_MISSING` | 500 | No search adapter configured. | Provide `MemorySearchAdapter` or a generated adapter. |
| `SEARCH_ADAPTER_INCOMPLETE` | 500 | Adapter misses operations or capabilities. | Implement the named operations/capabilities. |
| `SEARCH_TENANT_REQUIRED` | 403 | Multi-tenant operation without tenant. | Resolve the tenant server-side. |
| `SEARCH_TENANT_FORBIDDEN` | 403 | Cross-tenant access refused. | Use the effective tenant context only. |
| `SEARCH_PERMISSION_DENIED` | 403 | Permission refused (including unauthenticated surfaces). | Authenticate and grant the required scope. |
| `SEARCH_INDEX_NOT_FOUND` | 404 | Index unknown for this tenant. | Create the index or check its name/tenant. |
| `SEARCH_INDEX_EXISTS` | 409 | An active index already has this name. | Update it or choose another name. |
| `SEARCH_INDEX_INVALID` | 422 | Index schema, name, analyzer or field is invalid. | Fix the reported fields/analyzer. |
| `SEARCH_DOCUMENT_NOT_FOUND` | 404 | Document unknown or not accessible. | Check the document id, tenant and ACL. |
| `SEARCH_DOCUMENT_INVALID` | 422 | Document violates the index schema. | Fix missing/typed fields; see `issues`. |
| `SEARCH_QUERY_INVALID` | 422 | Query, mode, filters, facets or pagination are invalid. | Fix the reported parameter. |
| `SEARCH_QUERY_EMPTY` | 422 | Query is empty. | Provide `q` or set `browse: true`. |
| `SEARCH_QUERY_TOO_LONG` | 422 | Query exceeds `maxQueryLength`. | Shorten the query or raise the limit. |
| `SEARCH_SYNONYM_INVALID` | 422 | Synonym set is malformed, empty, duplicated or cyclic. | Use groups of at least two unique terms. |
| `SEARCH_SYNONYM_NOT_FOUND` | 404 | Synonym set unknown for this tenant. | Check the set id. |
| `SEARCH_RANKING_PROFILE_INVALID` | 422 | Ranking profile is invalid. | Fix weights, boosts or field names. |
| `SEARCH_RANKING_PROFILE_NOT_FOUND` | 404 | Ranking profile unknown for this tenant. | Create it or check its name/id. |
| `SEARCH_REINDEX_NOT_FOUND` | 404 | Reindex job unknown for this tenant. | Check the job id. |
| `SEARCH_REINDEX_CONFLICT` | 409 | A reindex is already active for this index. | Resume or finish the existing job. |
| `SEARCH_REINDEX_FAILED` | 409 | Reindex failed; the old index stays active. | Inspect the job error and resume from cursor. |
| `SEARCH_REINDEX_NOT_READY` | 409 | Reindex job is not completed. | Process remaining batches before switching. |
| `SEARCH_EMBEDDINGS_MISSING` | 422 | Vectors, dimensions or provider are missing. | Index vectors, configure `embeddingProvider` or enable `embeddings.fallbackHash`. |
| `SEARCH_QUOTA_EXCEEDED` | 429 | Index, document, page or facet quota exceeded. | Reduce the request or raise the quota in configuration. |
| `SEARCH_VALIDATION_FAILED` | 422 | Request payload is invalid. | Fix the reported field. |
| `SEARCH_IDEMPOTENCY_CONFLICT` | 409 | Operation conflicts with existing state. | Use `--force` or update the existing resource. |
| `SEARCH_NOT_IMPLEMENTED` | 501 | Operation is not implemented. | Check the module version and capabilities. |
