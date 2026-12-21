import {t} from "raiton/contracts"

const ctx = {
  actorId: t.optional(t.string()),
  tenantId: t.optional(t.string()),
  organizationId: t.optional(t.string()),
  roles: t.optional(t.array(t.string())),
  correlationId: t.optional(t.string()),
}

export const IndexCreateBody = t.object({
  name: t.string().min(1),
  fields: t.array(t.any()),
  analyzer: t.optional(t.any()),
  description: t.optional(t.string()),
  ...ctx,
})

export const IndexUpdateBody = t.object({
  fields: t.optional(t.array(t.any())),
  analyzer: t.optional(t.any()),
  description: t.optional(t.string()),
  ...ctx,
})

export const DocumentBody = t.object({
  documentId: t.string().min(1),
  fields: t.any(),
  ownerId: t.optional(t.string()),
  acl: t.optional(t.array(t.string())),
  principals: t.optional(t.array(t.string())),
  ...ctx,
})

export const DocumentBatchBody = t.object({
  documents: t.array(t.any()),
  ...ctx,
})

export const SearchBody = t.object({
  index: t.optional(t.string()),
  q: t.optional(t.string()),
  mode: t.optional(t.string()),
  filters: t.optional(t.array(t.any())),
  facets: t.optional(t.array(t.string())),
  facetRanges: t.optional(t.any()),
  limit: t.optional(t.number()),
  offset: t.optional(t.number()),
  browse: t.optional(t.boolean()),
  locale: t.optional(t.string()),
  rankingProfile: t.optional(t.string()),
  vector: t.optional(t.array(t.number())),
  highlight: t.optional(t.boolean()),
  ...ctx,
})

export const FacetBody = t.object({
  index: t.optional(t.string()),
  q: t.optional(t.string()),
  mode: t.optional(t.string()),
  filters: t.optional(t.array(t.any())),
  facets: t.array(t.string()),
  facetRanges: t.optional(t.any()),
  browse: t.optional(t.boolean()),
  locale: t.optional(t.string()),
  rankingProfile: t.optional(t.string()),
  ...ctx,
})

export const SynonymsBody = t.object({
  index: t.optional(t.string()),
  indexName: t.optional(t.string()),
  locale: t.string().min(1),
  groups: t.optional(t.any()),
  terms: t.optional(t.any()),
  status: t.optional(t.string()),
  ...ctx,
})

export const SynonymsUpdateBody = t.object({
  locale: t.optional(t.string()),
  groups: t.optional(t.any()),
  terms: t.optional(t.any()),
  status: t.optional(t.string()),
  ...ctx,
})

export const RankingBody = t.object({
  name: t.string().min(1),
  indexName: t.optional(t.string()),
  fieldWeights: t.optional(t.any()),
  boostRules: t.optional(t.any()),
  phraseBoost: t.optional(t.number()),
  textWeight: t.optional(t.number()),
  vectorWeight: t.optional(t.number()),
  ...ctx,
})

export const RankingUpdateBody = t.object({
  name: t.optional(t.string()),
  indexName: t.optional(t.string()),
  fieldWeights: t.optional(t.any()),
  boostRules: t.optional(t.any()),
  phraseBoost: t.optional(t.number()),
  textWeight: t.optional(t.number()),
  vectorWeight: t.optional(t.number()),
  ...ctx,
})

export const ReindexStartBody = t.object({
  index: t.string().min(1),
  mode: t.optional(t.string()),
  since: t.optional(t.string()),
  targetFields: t.optional(t.array(t.any())),
  targetAnalyzer: t.optional(t.any()),
  batchSize: t.optional(t.number()),
  ...ctx,
})

export const ReindexProcessBody = t.object({
  maxBatches: t.optional(t.number()),
  ...ctx,
})

export const IndexOutput = t.object({
  id: t.string(),
  name: t.string(),
  version: t.number(),
  status: t.string(),
  active: t.boolean(),
  fields: t.array(t.any()),
  analyzer: t.string(),
  analyzerConfig: t.any(),
  description: t.optional(t.string()),
  tenantId: t.optional(t.any()),
  createdAt: t.string(),
  updatedAt: t.string(),
})

export const DocumentOutput = t.object({
  documentId: t.string(),
  index: t.string(),
  indexVersion: t.number(),
  version: t.number(),
  fields: t.any(),
  ownerId: t.optional(t.any()),
  organizationId: t.optional(t.any()),
  updatedAt: t.string(),
})

export const QueryOutput = t.object({
  index: t.string(),
  indexVersion: t.number(),
  query: t.string(),
  mode: t.string(),
  total: t.number(),
  tookMs: t.number(),
  hits: t.array(t.any()),
  facets: t.array(t.any()),
  page: t.any(),
  trace: t.any(),
})

export const FacetOutput = t.object({
  index: t.string(),
  indexVersion: t.number(),
  total: t.number(),
  facets: t.array(t.any()),
})

export const SynonymOutput = t.object({
  id: t.string(),
  indexName: t.string(),
  locale: t.string(),
  groups: t.array(t.array(t.string())),
  status: t.string(),
  tenantId: t.optional(t.any()),
  createdAt: t.string(),
  updatedAt: t.string(),
})

export const RankingOutput = t.object({
  id: t.string(),
  name: t.string(),
  indexName: t.optional(t.any()),
  fieldWeights: t.any(),
  boostRules: t.array(t.any()),
  phraseBoost: t.number(),
  textWeight: t.optional(t.any()),
  vectorWeight: t.optional(t.any()),
  tenantId: t.optional(t.any()),
  createdAt: t.string(),
  updatedAt: t.string(),
})

export const ReindexOutput = t.object({
  id: t.string(),
  indexName: t.string(),
  mode: t.string(),
  status: t.string(),
  sourceIndexId: t.string(),
  targetIndexId: t.string(),
  sourceVersion: t.number(),
  targetVersion: t.number(),
  cursor: t.optional(t.any()),
  since: t.optional(t.any()),
  total: t.number(),
  processed: t.number(),
  batchSize: t.number(),
  error: t.optional(t.any()),
  switchedAt: t.optional(t.any()),
  createdAt: t.string(),
  updatedAt: t.string(),
})

export const HealthOutput = t.object({
  status: t.string(),
  mode: t.string(),
  adapter: t.string(),
  adapterVersion: t.string(),
  capabilities: t.array(t.string()),
  defaultIndex: t.string(),
  contractVersion: t.string(),
  pendingMigrations: t.array(t.string()),
  migrations: t.any(),
  counts: t.any(),
  metrics: t.array(t.any()),
  checks: t.array(t.any()),
})

export const View = t.any()

export interface SearchHttpContract {
  method: "GET" | "POST" | "PUT" | "DELETE"
  path: string
  scopes: readonly string[]
  body?: unknown
  output?: unknown
}

export const SEARCH_HTTP_CONTRACTS = {
  health: {method: "GET", path: "/search/health", scopes: ["search:read"], output: HealthOutput},
  indexes: {method: "GET", path: "/search/indexes", scopes: ["search:read"], output: t.array(IndexOutput)},
  createIndex: {method: "POST", path: "/search/indexes", scopes: ["search:index"], body: IndexCreateBody, output: IndexOutput},
  getIndex: {method: "GET", path: "/search/indexes/:name", scopes: ["search:read"], output: IndexOutput},
  updateIndex: {method: "PUT", path: "/search/indexes/:name", scopes: ["search:index"], body: IndexUpdateBody, output: IndexOutput},
  deleteIndex: {method: "DELETE", path: "/search/indexes/:name", scopes: ["search:index"]},
  indexDocument: {method: "POST", path: "/search/indexes/:name/documents", scopes: ["search:index"], body: DocumentBody, output: DocumentOutput},
  batchDocuments: {method: "POST", path: "/search/indexes/:name/documents/batch", scopes: ["search:index"], body: DocumentBatchBody, output: t.any()},
  getDocument: {method: "GET", path: "/search/indexes/:name/documents/:documentId", scopes: ["search:read"], output: DocumentOutput},
  deleteDocument: {method: "DELETE", path: "/search/indexes/:name/documents/:documentId", scopes: ["search:index"]},
  query: {method: "POST", path: "/search/query", scopes: ["search:query"], body: SearchBody, output: QueryOutput},
  facets: {method: "POST", path: "/search/facets", scopes: ["search:query"], body: FacetBody, output: FacetOutput},
  synonyms: {method: "GET", path: "/search/indexes/:name/synonyms", scopes: ["search:read"], output: t.array(SynonymOutput)},
  createSynonyms: {method: "POST", path: "/search/indexes/:name/synonyms", scopes: ["search:synonyms"], body: SynonymsBody, output: SynonymOutput},
  updateSynonyms: {method: "PUT", path: "/search/synonyms/:id", scopes: ["search:synonyms"], body: SynonymsUpdateBody, output: SynonymOutput},
  deleteSynonyms: {method: "DELETE", path: "/search/synonyms/:id", scopes: ["search:synonyms"]},
  rankingProfiles: {method: "GET", path: "/search/ranking-profiles", scopes: ["search:read"], output: t.array(RankingOutput)},
  createRanking: {method: "POST", path: "/search/ranking-profiles", scopes: ["search:ranking"], body: RankingBody, output: RankingOutput},
  updateRanking: {method: "PUT", path: "/search/ranking-profiles/:id", scopes: ["search:ranking"], body: RankingUpdateBody, output: RankingOutput},
  deleteRanking: {method: "DELETE", path: "/search/ranking-profiles/:id", scopes: ["search:ranking"]},
  startReindex: {method: "POST", path: "/search/reindex", scopes: ["search:reindex"], body: ReindexStartBody, output: ReindexOutput},
  processReindex: {method: "POST", path: "/search/reindex/:jobId/process", scopes: ["search:reindex"], body: ReindexProcessBody, output: ReindexOutput},
  reindexStatus: {method: "GET", path: "/search/reindex/:jobId", scopes: ["search:read"], output: ReindexOutput},
  listReindex: {method: "GET", path: "/search/reindex", scopes: ["search:read"], output: t.array(ReindexOutput)},
  switchReindex: {method: "POST", path: "/search/reindex/:jobId/switch", scopes: ["search:reindex"], output: t.any()},
} as const satisfies Record<string, SearchHttpContract>
