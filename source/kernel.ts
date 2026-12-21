import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import {
  CONTRACT_VERSION,
  normalizeCapability,
  resolveSearchConfig,
  validateCapabilityComposition,
  validateSearchSecrets,
} from "./config.ts"
import {MemorySearchAdapter, validateSearchAdapter} from "./adapters/memory.ts"
import {SEARCH_ERRORS, SearchError} from "./errors.ts"
import {
  SEARCH_EVENTS,
  SearchEventPublisher,
  type PublishedSearchEvent,
  type SearchEventDefinition,
} from "./events.ts"
import {createHashEmbeddingProvider} from "./services/analyzer.ts"
import {AuditService} from "./services/audit.ts"
import {SearchHookRegistry} from "./services/hooks.ts"
import {IndexService, normalizeFieldDefinitions} from "./services/indexes.ts"
import {DocumentService} from "./services/documents.ts"
import {SearchService} from "./services/search.ts"
import {SynonymService} from "./services/synonyms.ts"
import {RankingService} from "./services/rankings.ts"
import {ReindexService} from "./services/reindex.ts"
import {MetricsService} from "./services/metrics.ts"
import type {
  CapabilityId,
  EmbeddingProvider,
  SearchAdapter,
  SearchConfig,
  SearchConfigInput,
  SearchEventContext,
  SearchHealthCheck,
  SearchHealthReport,
  SearchHooks,
} from "./types.ts"

export type SearchListener = (
  name: string,
  payload: Record<string, unknown>,
  context?: SearchEventContext,
) => void | Promise<void>

export type SearchEventSink = (
  definition: SearchEventDefinition,
  payload: Record<string, unknown>,
  metadata: PublishedSearchEvent["metadata"],
) => Promise<unknown>

let providedAdapter: SearchAdapter | (() => SearchAdapter) | null = null
let lastKernel: SearchKernel | null = null

export function setSearchAdapter(adapter: SearchAdapter | (() => SearchAdapter) | null): void {
  providedAdapter = adapter
}

export function getSearchAdapter(): SearchAdapter {
  if (!providedAdapter) return new MemorySearchAdapter()
  return typeof providedAdapter === "function" ? providedAdapter() : providedAdapter
}

export function getSearchKernel(): SearchKernel | null {
  return lastKernel
}

export interface SearchKernelOptions {
  adapter?: SearchAdapter
  now?: () => number
  validateSecrets?: boolean
  hooks?: SearchHooks
  embeddingProvider?: EmbeddingProvider
  emit?: SearchEventSink
  workdir?: string
}

function isResolvedConfig(value: unknown): value is SearchConfig {
  const candidate = value as SearchConfig | undefined
  return Boolean(candidate && candidate.hybrid && candidate.quotas && candidate.persistence && candidate.analyzers)
}

export function pendingSearchMigrations(config: SearchConfig, workdir = process.cwd()): string[] {
  const orm = config.persistence.orm
  if (!orm) return []
  const manifestPath = path.join(workdir, config.persistence.manifest)
  if (!fs.existsSync(manifestPath)) return [`${orm}:initial`]
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"))
    const capabilities = Array.isArray(manifest.capabilities) ? manifest.capabilities : []
    const missing = config.capabilities.filter(capability => !capabilities.includes(capability))
    return missing.map(capability => `${orm}:${capability}`)
  } catch {
    return [`${orm}:manifest-invalid`]
  }
}

export class SearchKernel {
  readonly config: SearchConfig
  readonly adapter: SearchAdapter
  readonly events: SearchEventPublisher
  readonly hooks: SearchHookRegistry
  readonly audit: AuditService
  readonly metrics: MetricsService
  readonly indexes: IndexService
  readonly documents: DocumentService
  readonly synonyms: SynonymService
  readonly rankings: RankingService
  readonly reindex: ReindexService
  readonly search: SearchService

  private readonly clock: () => number
  private readonly workdir: string
  private readonly providedEmbeddingProvider?: EmbeddingProvider

  constructor(config: SearchConfig, options: SearchKernelOptions = {}) {
    validateSearchAdapter(options.adapter)
    validateCapabilityComposition(config)
    const adapter = options.adapter!
    const supported = new Set<string>()
    for (const capability of adapter.capabilities ?? []) {
      try {
        supported.add(normalizeCapability(capability))
      } catch {
        // Unknown adapter capability declarations are ignored.
      }
    }
    const missing = config.capabilities.filter(capability => !supported.has(capability))
    if (missing.length) {
      throw new SearchError(SEARCH_ERRORS.ADAPTER_INCOMPLETE, {
        adapter: adapter.name,
        missingCapabilities: missing,
        supported: [...supported],
        hint: "Activez uniquement les capacités prises en charge ou régénérez l'adaptateur.",
      })
    }
    this.config = config
    this.adapter = adapter
    this.clock = options.now ?? (() => Date.now())
    this.workdir = options.workdir ?? process.cwd()
    this.providedEmbeddingProvider = options.embeddingProvider
    this.events = new SearchEventPublisher(options.emit, this.clock)
    this.hooks = new SearchHookRegistry(options.hooks)
    this.audit = new AuditService(this)
    this.metrics = new MetricsService(this)
    this.indexes = new IndexService(this)
    this.documents = new DocumentService(this)
    this.synonyms = new SynonymService(this)
    this.rankings = new RankingService(this)
    this.reindex = new ReindexService(this)
    this.search = new SearchService(this)
  }

  now(): number {
    return this.clock()
  }

  iso(at?: number): string {
    return new Date(at ?? this.now()).toISOString()
  }

  embeddingProvider(): EmbeddingProvider | undefined {
    if (!this.config.embeddings.enabled) return undefined
    return this.hooks.embeddingProvider
      ?? this.providedEmbeddingProvider
      ?? (this.config.embeddings.fallbackHash
        ? createHashEmbeddingProvider(this.config.embeddings.dimensions)
        : undefined)
  }

  /** Effective tenant boundary. Multi-tenant mode always requires a tenant. */
  tenantOf(ctx: SearchEventContext = {}): string | null {
    if (!this.config.multiTenant) return ctx.tenantId ?? null
    if (!ctx.tenantId) {
      throw new SearchError(SEARCH_ERRORS.TENANT_REQUIRED, {
        hint: "Le mode multi-tenant exige un tenant résolu côté serveur.",
      })
    }
    return ctx.tenantId
  }

  tenantOfOptional(ctx: SearchEventContext = {}): string | null {
    return ctx.tenantId ?? null
  }

  assertCapability(capability: CapabilityId): void {
    if (!this.config.capabilities.includes(capability)) {
      throw new SearchError(SEARCH_ERRORS.CAPABILITY_DISABLED, {
        capability,
        active: this.config.capabilities,
        hint: `Activez la capacité "${capability}" dans la configuration.`,
      })
    }
  }

  on(name: string, listener: SearchListener): () => void {
    const fullName = this.eventName(name)
    return this.events.onEvent(fullName, event => listener(event.name, event.payload, {
      tenantId: event.metadata.tenantId ?? undefined,
      actorId: event.metadata.actorId ?? undefined,
      correlationId: event.metadata.correlationId ?? undefined,
    }))
  }

  private eventName(name: string): string {
    const events = SEARCH_EVENTS as Record<string, SearchEventDefinition>
    const byKey = events[name] ?? (name.startsWith("Search") ? events[name.slice(6)] : undefined)
    if (byKey) return byKey.name
    const byName = Object.values(SEARCH_EVENTS).find(definition => definition.name === name)
    return byName?.name ?? name
  }

  async emit(
    definition: SearchEventDefinition | string,
    payload: Record<string, unknown>,
    ctx: SearchEventContext = {},
  ): Promise<void> {
    const events = SEARCH_EVENTS as Record<string, SearchEventDefinition>
    const resolved: SearchEventDefinition = typeof definition === "string"
      ? events[definition]
        ?? (definition.startsWith("Search") ? events[definition.slice(6)] : undefined)
        ?? {name: this.eventName(definition), version: 1}
      : definition
    const occurredAt = this.iso()
    const envelope: Record<string, unknown> = {
      eventId: crypto.randomUUID(),
      occurredAt,
      ...payload,
    }
    if (ctx.tenantId) envelope.tenantId = ctx.tenantId
    if (ctx.actorId) envelope.actorId = ctx.actorId
    if (ctx.correlationId) envelope.correlationId = ctx.correlationId
    await this.events.publish(resolved, envelope, {
      actorId: ctx.actorId ?? null,
      tenantId: ctx.tenantId ?? null,
      correlationId: ctx.correlationId ?? null,
    })
  }

  registerHooks(hooks: SearchHooks): () => void {
    return this.hooks.register(hooks)
  }

  /** Optional agent resources exposed through the @raiton/agents hook. */
  async agentResources(): Promise<{
    package: string
    capabilities: CapabilityId[]
    tools: string[]
    custom?: unknown
  }> {
    const custom = this.hooks.agents?.resources ? await this.hooks.agents.resources() : undefined
    return {
      package: "@raiton/search",
      capabilities: [...this.config.capabilities],
      tools: ["search.query", "search.index", "search.reindex", "search.status"],
      ...(custom !== undefined ? {custom} : {}),
    }
  }

  async health(): Promise<SearchHealthReport> {
    const checks: SearchHealthCheck[] = []
    checks.push({
      name: "adapter",
      status: this.adapter.name ? "pass" : "fail",
      message: `Adaptateur ${this.adapter.name} ${this.adapter.version}`,
      remediation: this.adapter.name ? undefined : "Configurez un adaptateur de recherche.",
    })
    const supported = new Set<string>()
    for (const capability of this.adapter.capabilities ?? []) {
      try {
        supported.add(normalizeCapability(capability))
      } catch {
        // Ignore unknown declarations.
      }
    }
    for (const capability of this.config.capabilities) {
      if (!supported.has(capability)) {
        checks.push({
          name: `capability:${capability}`,
          status: "fail",
          message: `Capacité "${capability}" non prise en charge par l'adaptateur`,
          remediation: "Régénérez l'adaptateur pour cette capacité ou désactivez-la.",
        })
      } else {
        checks.push({name: `capability:${capability}`, status: "pass"})
      }
    }
    const missingSecrets: string[] = []
    if (this.config.secrets.requireSigningKey && !String(process.env[this.config.secrets.signingKeyEnv] ?? "").trim()) {
      missingSecrets.push(this.config.secrets.signingKeyEnv)
    }
    if (this.config.secrets.requireEncryptionKey && !String(process.env[this.config.secrets.encryptionKeyEnv] ?? "").trim()) {
      missingSecrets.push(this.config.secrets.encryptionKeyEnv)
    }
    if (missingSecrets.length) {
      checks.push({
        name: "secrets",
        status: "fail",
        message: `Secret(s) requis absent(s): ${missingSecrets.join(", ")}`,
        remediation: `Définissez ${missingSecrets.join(" et ")} dans l'environnement.`,
      })
    } else {
      checks.push({name: "secrets", status: "pass"})
    }
    const indices = await this.adapter.indices.findMany()
    const documents = await this.adapter.documents.findMany()
    const synonyms = await this.adapter.synonyms.findMany()
    const rankingProfiles = await this.adapter.rankingProfiles.findMany()
    const reindexJobs = await this.adapter.reindexJobs.findMany()
    const audit = await this.adapter.audit.findMany()
    const activeGroups = new Map<string, number>()
    for (const index of indices.filter(entry => entry.active)) {
      const key = `${index.tenantId ?? ""}:${index.name}`
      activeGroups.set(key, (activeGroups.get(key) ?? 0) + 1)
    }
    let indexIssues = 0
    for (const [key, count] of activeGroups) {
      if (count > 1) {
        indexIssues++
        checks.push({
          name: `index:${key}`,
          status: "fail",
          message: `${count} versions actives simultanément pour ${key}`,
          remediation: "Exécutez `raiton search doctor` et basculez une seule version active.",
        })
      }
    }
    for (const index of indices.filter(entry => entry.active)) {
      try {
        normalizeFieldDefinitions(index.fields)
      } catch (error: any) {
        indexIssues++
        checks.push({
          name: `index:${index.name}`,
          status: "fail",
          message: `Schéma invalide pour l'index "${index.name}"`,
          remediation: `Corrigez les champs de l'index "${index.name}" ou recréez-le via index.create.`,
        })
      }
    }
    if (indices.length === 0) {
      checks.push({name: "indexes", status: "pass", message: "Aucun index déclaré"})
    } else if (indexIssues === 0) {
      checks.push({
        name: "indexes",
        status: "pass",
        message: `${indices.filter(index => index.active).length} index actif(s)`,
      })
    }
    const now = this.now()
    const staleMs = this.config.reindex.staleAfterSeconds * 1000
    const inProgress = reindexJobs.filter(job => job.status === "pending" || job.status === "running" || job.status === "paused")
    if (inProgress.length) {
      for (const job of inProgress) {
        const stale = now - Date.parse(job.updatedAt) > staleMs
        checks.push({
          name: `reindex:${job.id}`,
          status: "warn",
          message: stale
            ? `Réindexation ${job.id} inactive depuis plus de ${this.config.reindex.staleAfterSeconds}s (${job.indexName})`
            : `Réindexation en cours (${job.indexName}, ${job.processed}/${job.total})`,
          remediation: `Poursuivez avec \`raiton search reindex --job ${job.id}\` ou l'action reindex.process.`,
        })
      }
    }
    const failedJobs = reindexJobs.filter(job => job.status === "failed")
    if (failedJobs.length) {
      checks.push({
        name: "reindex:failed",
        status: "warn",
        message: `${failedJobs.length} réindexation(s) en échec`,
        remediation: "Inspectez l'erreur puis reprenez avec reindex.process ; l'ancien index reste actif.",
      })
    }
    if (!inProgress.length && !failedJobs.length) {
      checks.push({name: "reindex", status: "pass"})
    }
    const pending = pendingSearchMigrations(this.config, this.workdir)
    if (pending.length) {
      checks.push({
        name: "migrations",
        status: "warn",
        message: `Migrations en attente: ${pending.join(", ")}`,
        remediation: `Exécutez \`raiton search generate --orm ${this.config.persistence.orm ?? "generic"}\` (aucune application automatique en production).`,
      })
    } else {
      checks.push({name: "migrations", status: "pass", message: "Aucune migration en attente"})
    }
    const status = checks.some(check => check.status === "fail")
      ? "unhealthy"
      : checks.some(check => check.status === "warn")
        ? "degraded"
        : "healthy"
    return {
      status,
      mode: this.config.multiTenant ? "multi" : "single",
      adapter: this.adapter.name,
      adapterVersion: this.adapter.version,
      capabilities: [...this.config.capabilities],
      defaultIndex: this.config.defaultIndex,
      contractVersion: CONTRACT_VERSION,
      pendingMigrations: pending,
      migrations: {applied: 0, pending},
      counts: {
        indices: indices.length,
        documents: documents.length,
        synonyms: synonyms.length,
        rankingProfiles: rankingProfiles.length,
        reindexJobs: reindexJobs.length,
        audit: audit.length,
      },
      metrics: this.metrics.snapshot(),
      checks,
    }
  }
}

export interface CreateSearchKernelOptions extends SearchKernelOptions {
  allowUnimplemented?: boolean
  workdir?: string
}

export function createSearchKernel(
  input: SearchConfigInput | SearchConfig = {},
  options: CreateSearchKernelOptions = {},
): SearchKernel {
  const config = isResolvedConfig(input) ? input : resolveSearchConfig(input)
  if (options.validateSecrets !== false) validateSearchSecrets(config)
  const adapter = options.adapter ?? getSearchAdapter()
  return new SearchKernel(config, {...options, adapter})
}

/** Process-wide runtime consumed by handlers, controllers, MCP tools and the CLI. */
export class SearchRuntime {
  private static instance: SearchKernel | null = null

  static get current(): SearchKernel | null {
    return this.instance
  }

  static configure(input: SearchConfigInput | SearchConfig, options: CreateSearchKernelOptions = {}): SearchKernel {
    const kernel = createSearchKernel(input, options)
    this.instance = kernel
    lastKernel = kernel
    return kernel
  }

  static use(kernel: SearchKernel | null): SearchKernel | null {
    this.instance = kernel
    if (kernel) lastKernel = kernel
    return kernel
  }

  static require(): SearchKernel {
    if (!this.instance) {
      throw new SearchError(SEARCH_ERRORS.ADAPTER_MISSING, {
        hint: "Montez SearchPlugin ou appelez SearchRuntime.configure() avant d'utiliser @raiton/search.",
      })
    }
    return this.instance
  }

  static reset(): void {
    this.instance = null
  }
}
