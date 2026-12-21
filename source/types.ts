/**
 * Public contracts of @raiton/search.
 *
 * The module provides product search on top of a deterministic, ORM-agnostic
 * adapter contract: indexes, documents, full-text/hybrid/vector queries,
 * facets, synonyms, ranking profiles and zero-downtime reindexing.
 */

// ---------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------

export const CAPABILITIES = [
  "foundation",
  "full-text",
  "hybrid",
  "vector",
  "facets",
  "synonyms",
  "reindex",
] as const

export type CapabilityId = (typeof CAPABILITIES)[number]

export const CAPABILITY_CODES = {
  foundation: "001",
  "full-text": "002",
  hybrid: "003",
  vector: "004",
  facets: "005",
  synonyms: "006",
  reindex: "007",
} as const

export type CapabilityCode = (typeof CAPABILITY_CODES)[CapabilityId]
export type CapabilityInput = CapabilityId | CapabilityCode | string

export interface CapabilityDefinition {
  id: CapabilityId
  code: CapabilityCode
  label: string
  summary: string
  requires: readonly CapabilityId[]
  aliases: readonly string[]
  service: string
  routes: readonly string[]
  commands: readonly string[]
  mcpTools: readonly string[]
  events: readonly string[]
}

export const CAPABILITY_DEFINITIONS: readonly CapabilityDefinition[] = [
  {
    id: "foundation",
    code: "001",
    label: "Socle et configuration",
    summary: "Noyau, configuration validée, adaptateur, plugin Raiton, diagnostic et CLI.",
    requires: [],
    aliases: ["core", "socle", "base"],
    service: "SearchKernel",
    routes: ["/search/health"],
    commands: ["init", "doctor", "capabilities", "generate"],
    mcpTools: [],
    events: ["SearchInstallationCompleted", "SearchStarted"],
  },
  {
    id: "full-text",
    code: "002",
    label: "Recherche plein texte",
    summary: "Index inversé, analyse linguistique, pertinence, highlighting, pagination et filtres.",
    requires: ["foundation"],
    aliases: ["fulltext", "text", "ft"],
    service: "SearchService",
    routes: [
      "/search/indexes",
      "/search/indexes/:name",
      "/search/indexes/:name/documents",
      "/search/indexes/:name/documents/batch",
      "/search/indexes/:name/documents/:documentId",
      "/search/query",
      "/search/ranking-profiles",
      "/search/ranking-profiles/:id",
    ],
    commands: ["index", "query"],
    mcpTools: ["search.query", "search.index", "search.status"],
    events: [
      "IndexCreated", "IndexUpdated", "IndexDeleted", "DocumentIndexed",
      "DocumentDeleted", "QueryExecuted", "RankingProfileUpdated",
    ],
  },
  {
    id: "hybrid",
    code: "003",
    label: "Recherche hybride",
    summary: "Combinaison pondérée texte + vecteurs avec rerank optionnel et traçabilité.",
    requires: ["foundation", "full-text"],
    aliases: ["hybrid-search", "text-vector"],
    service: "SearchService",
    routes: ["/search/query"],
    commands: ["query"],
    mcpTools: ["search.query"],
    events: ["QueryExecuted"],
  },
  {
    id: "vector",
    code: "004",
    label: "Recherche vectorielle",
    summary: "Similarité cosinus sur embeddings fournis ou générés par un hook déterministe.",
    requires: ["foundation", "full-text", "hybrid"],
    aliases: ["vectors", "embeddings", "semantic"],
    service: "SearchService",
    routes: ["/search/query"],
    commands: ["query"],
    mcpTools: ["search.query"],
    events: ["QueryExecuted"],
  },
  {
    id: "facets",
    code: "005",
    label: "Facettes et agrégations",
    summary: "Comptages par terme ou plage cohérents avec les filtres appliqués.",
    requires: ["foundation", "full-text"],
    aliases: ["facet", "aggregations", "counts"],
    service: "SearchService",
    routes: ["/search/facets"],
    commands: ["query"],
    mcpTools: [],
    events: ["QueryExecuted"],
  },
  {
    id: "synonyms",
    code: "006",
    label: "Synonymes et dictionnaires",
    summary: "Ensembles de synonymes par index et locale, stop words et validation au chargement.",
    requires: ["foundation", "full-text"],
    aliases: ["synonym", "dictionary", "thesaurus"],
    service: "SynonymService",
    routes: ["/search/indexes/:name/synonyms", "/search/synonyms/:id"],
    commands: ["query"],
    mcpTools: [],
    events: ["SynonymsUpdated"],
  },
  {
    id: "reindex",
    code: "007",
    label: "Réindexation",
    summary: "Réindexation complète ou incrémentale, reprise par curseur, bascule atomique sans downtime.",
    requires: ["foundation", "full-text"],
    aliases: ["reindexing", "rebuild", "migration"],
    service: "ReindexService",
    routes: ["/search/reindex", "/search/reindex/:jobId", "/search/reindex/:jobId/process", "/search/reindex/:jobId/switch"],
    commands: ["reindex"],
    mcpTools: ["search.reindex", "search.status"],
    events: ["ReindexStarted", "ReindexCompleted", "ReindexSwitched", "ReindexFailed"],
  },
]

export const CAPABILITY_BY_ID: Readonly<Record<CapabilityId, CapabilityDefinition>> = Object.fromEntries(
  CAPABILITY_DEFINITIONS.map(definition => [definition.id, definition]),
) as Record<CapabilityId, CapabilityDefinition>

export const CAPABILITY_BY_CODE: Readonly<Record<string, CapabilityDefinition>> = Object.fromEntries(
  CAPABILITY_DEFINITIONS.map(definition => [definition.code, definition]),
) as Record<string, CapabilityDefinition>

export const IMPLEMENTED_CAPABILITIES: readonly CapabilityId[] = [...CAPABILITIES]

// ---------------------------------------------------------------------------
// Common value objects
// ---------------------------------------------------------------------------

export type SearchMode = "full-text" | "hybrid" | "vector"
export type IndexStatus = "active" | "building" | "archived"
export type FieldType = "text" | "keyword" | "number" | "boolean" | "date" | "vector"
export type ReindexMode = "full" | "incremental"
export type ReindexStatus = "pending" | "running" | "paused" | "completed" | "failed"
export type SynonymStatus = "active" | "disabled"
export type FilterOperator = "eq" | "in" | "range" | "boolean"
export type AuditDecision = "success" | "failure" | "denied" | "allow"

export interface SearchActor {
  actorId?: string | null
  tenantId?: string | null
  organizationId?: string | null
  principals?: readonly string[]
  roles?: readonly string[]
  scopes?: readonly string[]
  correlationId?: string | null
  requestId?: string | null
  ip?: string | null
}

export type SearchOperationContext = SearchActor
export type SearchFilterContext = SearchActor

export interface SearchEventContext {
  tenantId?: string | null
  actorId?: string | null
  correlationId?: string | null
}

// ---------------------------------------------------------------------------
// Analyzer and embeddings contracts
// ---------------------------------------------------------------------------

export interface AnalyzerConfig {
  name?: string
  locale?: string
  lowercase?: boolean
  normalizeDiacritics?: boolean
  tokenizer?: "unicode" | "whitespace"
  stopWords?: string[]
  stemming?: boolean
  minTokenLength?: number
  prefix?: boolean
}

export interface ResolvedAnalyzerConfig {
  name: string
  locale: string
  lowercase: boolean
  normalizeDiacritics: boolean
  tokenizer: "unicode" | "whitespace"
  stopWords: string[]
  stemming: boolean
  minTokenLength: number
  prefix: boolean
}

export interface Token {
  term: string
  position: number
  raw: string
}

export interface EmbeddingProvider {
  readonly name?: string
  readonly dimensions?: number
  embed(texts: string[]): number[][] | Promise<number[][]>
}

export type RerankHook = (input: {
  query: string
  hits: SearchHit[]
  mode: SearchMode
  context?: Record<string, unknown>
}) => SearchHit[] | Promise<SearchHit[]>

// ---------------------------------------------------------------------------
// Entities
// ---------------------------------------------------------------------------

export interface BaseRecord {
  id: string
  createdAt: string
  updatedAt: string
  tenantId?: string | null
}

export interface FieldDefinition {
  name: string
  type: FieldType
  searchable?: boolean
  filterable?: boolean
  facetable?: boolean
  weight?: number
  required?: boolean
  masked?: boolean
  blindIndex?: boolean
  acl?: boolean
  vectorDimensions?: number
  analyzer?: string
}

export interface SearchIndex extends BaseRecord {
  name: string
  version: number
  status: IndexStatus
  active: boolean
  fields: FieldDefinition[]
  analyzer: string
  analyzerConfig: AnalyzerConfig
  description?: string
  lastReindexedAt?: string | null
  tenantId: string | null
}

export interface IndexCreateInput {
  name: string
  fields: FieldDefinition[]
  analyzer?: string | AnalyzerConfig
  description?: string
  tenantId?: string | null
}

export interface IndexUpdateInput {
  fields?: FieldDefinition[]
  analyzer?: string | AnalyzerConfig
  description?: string
}

export interface SearchDocumentRecord extends BaseRecord {
  indexId: string
  indexName: string
  indexVersion: number
  documentId: string
  fields: Record<string, unknown>
  ownerId: string | null
  organizationId: string | null
  acl: string[]
  version: number
  checksum: string
  blindIndexes: Record<string, string>
  tenantId: string | null
}

export interface DocumentInput {
  documentId: string
  fields: Record<string, unknown>
  ownerId?: string | null
  organizationId?: string | null
  acl?: string[]
  principals?: string[]
}

export interface SearchDocumentView {
  documentId: string
  index: string
  indexVersion: number
  version: number
  fields: Record<string, unknown>
  ownerId: string | null
  organizationId: string | null
  updatedAt: string
}

export interface QueryFilter {
  field: string
  op: FilterOperator
  value?: unknown
  values?: unknown[]
  gte?: unknown
  gt?: unknown
  lte?: unknown
  lt?: unknown
}

export interface FacetRange {
  key: string
  from?: number
  to?: number
}

export interface FacetTerm {
  value: string
  count: number
}

export interface FacetRangeCount {
  key: string
  from?: number
  to?: number
  count: number
}

export interface Facet {
  field: string
  values: FacetTerm[]
  ranges?: FacetRangeCount[]
}

export type FacetResult = Facet

export interface QueryRequest {
  index?: string
  q?: string
  mode?: SearchMode
  filters?: QueryFilter[]
  facets?: string[]
  facetRanges?: Record<string, FacetRange[]>
  limit?: number
  offset?: number
  browse?: boolean
  locale?: string
  rankingProfile?: string
  vector?: number[]
  highlight?: boolean
  tenantId?: string
}

export interface SearchHit {
  documentId: string
  score: number
  version: number
  fields: Record<string, unknown>
  highlights: Record<string, string[]>
  ownerId: string | null
  organizationId: string | null
  updatedAt: string
  matchedTerms: string[]
}

export interface QueryTrace {
  mode: SearchMode
  textWeight: number
  vectorWeight: number
  reranked: boolean
  embeddingProvider: string | null
  rankingProfile: string | null
  synonymExpansion: boolean
}

export interface QueryResult {
  index: string
  indexVersion: number
  query: string
  mode: SearchMode
  total: number
  tookMs: number
  hits: SearchHit[]
  facets: FacetResult[]
  page: {limit: number; offset: number; total: number}
  trace: QueryTrace
}

export interface FacetQueryRequest {
  index?: string
  q?: string
  mode?: SearchMode
  filters?: QueryFilter[]
  facets: string[]
  facetRanges?: Record<string, FacetRange[]>
  browse?: boolean
  locale?: string
  rankingProfile?: string
  tenantId?: string
}

export interface SynonymSet extends BaseRecord {
  indexName: string
  locale: string
  groups: string[][]
  status: SynonymStatus
  tenantId: string | null
}

export interface SynonymInput {
  index?: string
  indexName?: string
  locale: string
  groups?: string[][]
  terms?: string[][]
  status?: SynonymStatus
  tenantId?: string | null
}

export interface MaybeSynonymInput {
  index?: string
  indexName?: string
  locale?: string
  groups?: string[][]
  terms?: string[][]
  status?: SynonymStatus
  tenantId?: string | null
}

export interface SynonymsUpdateInput {
  locale?: string
  groups?: string[][]
  terms?: string[][]
  status?: SynonymStatus
}

export interface BoostRule {
  field: string
  value?: unknown
  weight: number
}

export interface RankingProfile extends BaseRecord {
  name: string
  indexName: string | null
  fieldWeights: Record<string, number>
  boostRules: BoostRule[]
  phraseBoost: number
  textWeight: number | null
  vectorWeight: number | null
  tenantId: string | null
}

export interface RankingProfileInput {
  name: string
  indexName?: string | null
  fieldWeights?: Record<string, number>
  boostRules?: BoostRule[]
  phraseBoost?: number
  textWeight?: number | null
  vectorWeight?: number | null
  tenantId?: string | null
}

export interface RankingProfileUpdateInput {
  name?: string
  indexName?: string | null
  fieldWeights?: Record<string, number>
  boostRules?: BoostRule[]
  phraseBoost?: number
  textWeight?: number | null
  vectorWeight?: number | null
}

export interface ReindexError {
  code: string
  message: string
}

export interface ReindexJob extends BaseRecord {
  indexName: string
  mode: ReindexMode
  status: ReindexStatus
  sourceIndexId: string
  targetIndexId: string
  sourceVersion: number
  targetVersion: number
  cursor: string | null
  since: string | null
  total: number
  processed: number
  batchSize: number
  error: ReindexError | null
  startedAt: string | null
  completedAt: string | null
  switchedAt: string | null
  tenantId: string | null
}

export interface ReindexStartInput {
  index: string
  mode?: ReindexMode
  since?: string
  targetFields?: FieldDefinition[]
  targetAnalyzer?: string | AnalyzerConfig
  batchSize?: number
  tenantId?: string | null
}

export interface SearchAudit extends BaseRecord {
  action: string
  actorId: string | null
  correlationId: string | null
  resource: string
  resourceId: string | null
  decision: AuditDecision
  detail?: Record<string, unknown>
  at: string
  tenantId: string | null
}

export interface AuditFilter {
  tenantId?: string | null
  action?: string
  actorId?: string
  resource?: string
  limit?: number
}

export interface IndexMetrics {
  index: string
  queries: number
  failures: number
  totalLatencyMs: number
  averageLatencyMs: number
  maxLatencyMs: number
  lastLatencyMs: number
  lastResultCount: number
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export interface SearchConfigInput {
  multiTenant?: boolean
  capabilities?: CapabilityInput[] | string
  defaultIndex?: string
  analyzers?: Record<string, AnalyzerConfig>
  defaultAnalyzer?: string
  tokenizer?: {lowercase?: boolean; normalizeDiacritics?: boolean}
  stopWords?: Record<string, string[]>
  stemming?: boolean
  maxPageSize?: number
  defaultPageSize?: number
  maxQueryLength?: number
  hybrid?: {textWeight?: number; vectorWeight?: number}
  embeddings?: {enabled?: boolean; dimensions?: number; fallbackHash?: boolean; provider?: string | null}
  facets?: {maxFacets?: number; maxValues?: number}
  ranking?: {phraseBoost?: number}
  synonyms?: {expansionWeight?: number}
  reindex?: {batchSize?: number; keepOldVersions?: boolean; staleAfterSeconds?: number}
  quotas?: {maxIndexes?: number; maxDocumentsPerIndex?: number; maxReindexJobs?: number}
  persistence?: {orm?: string | null; dialect?: string; directory?: string; tablePrefix?: string; manifest?: string}
  secrets?: {
    signingKeyEnv?: string
    encryptionKeyEnv?: string
    requireSigningKey?: boolean
    requireEncryptionKey?: boolean
  }
  observability?: {metrics?: boolean; traces?: boolean; logLevel?: string}
  audit?: {enabled?: boolean}
}

export interface SearchConfig {
  multiTenant: boolean
  capabilities: CapabilityId[]
  defaultIndex: string
  analyzers: Record<string, AnalyzerConfig>
  defaultAnalyzer: string
  tokenizer: {lowercase: boolean; normalizeDiacritics: boolean}
  stopWords: Record<string, string[]>
  stemming: boolean
  maxPageSize: number
  defaultPageSize: number
  maxQueryLength: number
  hybrid: {textWeight: number; vectorWeight: number}
  embeddings: {enabled: boolean; dimensions: number; fallbackHash: boolean; provider: string | null}
  facets: {maxFacets: number; maxValues: number}
  ranking: {phraseBoost: number}
  synonyms: {expansionWeight: number}
  reindex: {batchSize: number; keepOldVersions: boolean; staleAfterSeconds: number}
  quotas: {maxIndexes: number; maxDocumentsPerIndex: number; maxReindexJobs: number}
  persistence: {orm: string | null; dialect: string; directory: string; tablePrefix: string; manifest: string}
  secrets: {
    signingKeyEnv: string
    encryptionKeyEnv: string
    requireSigningKey: boolean
    requireEncryptionKey: boolean
  }
  observability: {metrics: boolean; traces: boolean; logLevel: string}
  audit: {enabled: boolean}
}

// ---------------------------------------------------------------------------
// Adapter contract (ORM-agnostic)
// ---------------------------------------------------------------------------

export interface RepositoryQuery {
  orderBy?: string
  order?: "asc" | "desc"
  limit?: number
  offset?: number
}

export interface Repository<T extends BaseRecord> {
  findById(id: string): Promise<T | null>
  findOne(where: Partial<T>): Promise<T | null>
  findMany(where?: Partial<T>, query?: RepositoryQuery): Promise<T[]>
  count(where?: Partial<T>): Promise<number>
  create(data: Omit<T, "id" | "createdAt" | "updatedAt"> & Partial<Pick<T, "id" | "createdAt" | "updatedAt">>): Promise<T>
  update(id: string, patch: Partial<T>): Promise<T | null>
  delete(id: string): Promise<boolean>
}

export interface SearchAdapter {
  readonly name: string
  readonly version: string
  readonly capabilities: readonly CapabilityId[]
  readonly indices: Repository<SearchIndex>
  readonly documents: Repository<SearchDocumentRecord>
  readonly synonyms: Repository<SynonymSet>
  readonly rankingProfiles: Repository<RankingProfile>
  readonly reindexJobs: Repository<ReindexJob>
  readonly audit: Repository<SearchAudit>
  transaction<T>(fn: (adapter: SearchAdapter) => Promise<T>): Promise<T>
}

// ---------------------------------------------------------------------------
// Hooks, health and diagnostics
// ---------------------------------------------------------------------------

export interface SearchVaultHook {
  sign?: (input: {
    resource: string
    resourceId?: string
    payload: unknown
    tenantId?: string | null
  }) => string | Promise<string>
  encrypt?: (input: {
    field: string
    value: unknown
    indexName: string
    documentId: string
    tenantId?: string | null
  }) => unknown | Promise<unknown>
  blindIndex?: (input: {field: string; value: unknown}) => string | Promise<string>
}

export interface SearchComplianceHook {
  evidence?: (input: {
    resourceType: string
    resourceId: string | null
    action: string
    decision: string
    actorId: string | null
    tenantId: string | null
    correlationId: string | null
    metadata?: Record<string, unknown>
  }) => void | Promise<void>
  erase?: (input: {documentId: string; indexName: string; tenantId?: string | null}) => void | Promise<void>
}

export interface SearchAgentsHook {
  resources?: () => unknown | Promise<unknown>
}

export interface SearchHooks {
  vault?: SearchVaultHook
  compliance?: SearchComplianceHook
  agents?: SearchAgentsHook
  embeddingProvider?: EmbeddingProvider
  rerank?: RerankHook
  beforeReindexBatch?: (input: {job: ReindexJob; batch: SearchDocumentRecord[]}) => void | Promise<void>
  afterQuery?: (input: {request: QueryRequest; result: QueryResult}) => void | Promise<void>
}

export interface SearchHealthCheck {
  name: string
  status: "pass" | "warn" | "fail"
  message?: string
  remediation?: string
}

export interface SearchHealthReport {
  status: "healthy" | "degraded" | "unhealthy"
  mode: "single" | "multi"
  adapter: string
  adapterVersion: string
  capabilities: CapabilityId[]
  defaultIndex: string
  contractVersion: string
  pendingMigrations: string[]
  migrations: {applied: number; pending: string[]}
  counts: {
    indices: number
    documents: number
    synonyms: number
    rankingProfiles: number
    reindexJobs: number
    audit: number
  }
  metrics: IndexMetrics[]
  checks: SearchHealthCheck[]
}
