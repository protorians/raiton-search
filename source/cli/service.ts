import fs from "node:fs"
import path from "node:path"
import {
  CAPABILITY_DEFINITIONS,
  IMPLEMENTED_CAPABILITIES,
  type CapabilityInput,
  type DocumentInput,
  type FacetRange,
  type QueryFilter,
  type QueryRequest,
  type ReindexMode,
  type SearchConfigInput,
  type SearchMode,
  type SearchOperationContext,
} from "../types.ts"
import {
  CONFIG_FILE,
  DEFAULT_SEARCH_CONFIG,
  MANIFEST_FILE,
  loadProjectConfig,
  loadResolvedConfig,
  resolveCapabilities,
  resolveSearchConfig,
  validateSearchSecrets,
  writeProjectConfig,
} from "../config.ts"
import {SEARCH_ERRORS, SearchError, isSearchError, toSearchError} from "../errors.ts"
import {MemorySearchAdapter} from "../adapters/memory.ts"
import {SearchKernel, SearchRuntime, createSearchKernel} from "../kernel.ts"
import {searchHealth} from "../plugin.ts"
import {
  checkAgainstManifest,
  planPersistence,
  writePersistence,
  type Dialect,
  type Orm,
} from "../persistence/generator.ts"
import {boolean, list, readJsonDocument, readJsonInput} from "./runtime.ts"

export interface CliResult {
  code: number
  data?: unknown
  message?: string
}

const EXIT = {success: 0, usage: 1, prerequisite: 2}

function result(code: number, data?: unknown, message?: string): CliResult {
  return {code, data, message}
}

function errorResult(error: unknown): CliResult {
  const normalized = toSearchError(error)
  const prerequisite = normalized.status >= 500
  return result(
    prerequisite ? EXIT.prerequisite : EXIT.usage,
    {error: true, ...normalized.toJSON()},
    normalized.message,
  )
}

function contextOf(options: Record<string, any>, config: {multiTenant: boolean}): SearchOperationContext {
  return {
    actorId: options.actorId ? String(options.actorId) : "cli",
    tenantId: options.tenant !== undefined ? String(options.tenant) : null,
    organizationId: options.organizationId ? String(options.organizationId) : null,
    roles: list(options.roles),
    principals: list(options.principals),
    correlationId: options.correlationId ? String(options.correlationId) : null,
  }
}

function normalizeDocument(raw: any, options: Record<string, any>): DocumentInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new SearchError(SEARCH_ERRORS.DOCUMENT_INVALID, {field: "document", reason: "Objet attendu."})
  }
  const documentId = raw.documentId ?? raw.id ?? options.documentId
  if (typeof documentId !== "string" || !documentId.trim()) {
    throw new SearchError(SEARCH_ERRORS.DOCUMENT_INVALID, {
      field: "documentId",
      hint: "Fournissez documentId dans le document ou via --document-id.",
    })
  }
  let fields = raw.fields
  if (fields === undefined) {
    const {documentId: _documentId, id: _id, ownerId: _ownerId, organizationId: _organizationId, acl: _acl, principals: _principals, ...rest} = raw
    fields = rest
  }
  return {
    documentId: String(documentId),
    fields: fields ?? {},
    ownerId: raw.ownerId ?? options.ownerId,
    organizationId: raw.organizationId ?? options.organizationId,
    acl: Array.isArray(raw.acl) ? raw.acl : raw.principals ?? list(options.acl),
  }
}

export class SearchCliService {
  private readonly kernels = new Map<string, SearchKernel>()

  constructor(private readonly workdir: string = process.cwd()) {}

  useKernel(kernel: SearchKernel): this {
    this.kernels.set(this.workdir, kernel)
    SearchRuntime.use(kernel)
    return this
  }

  reset(): void {
    this.kernels.delete(this.workdir)
    SearchRuntime.reset()
  }

  private async kernel(options: {fresh?: boolean; validateSecrets?: boolean} = {}): Promise<SearchKernel> {
    if (!options.fresh) {
      const cached = this.kernels.get(this.workdir)
      if (cached) {
        SearchRuntime.use(cached)
        return cached
      }
    }
    const config = await loadResolvedConfig(this.workdir)
    const kernel = createSearchKernel(config, {
      adapter: new MemorySearchAdapter(),
      validateSecrets: options.validateSecrets ?? true,
      workdir: this.workdir,
    })
    this.kernels.set(this.workdir, kernel)
    SearchRuntime.use(kernel)
    return kernel
  }

  private schemaInput(value: unknown): {fields: any[]; analyzer?: unknown; description?: string} | null {
    const parsed = readJsonInput(this.workdir, value, "schema")
    if (parsed === undefined) return null
    if (Array.isArray(parsed)) return {fields: parsed}
    if (parsed && typeof parsed === "object") {
      const candidate = parsed as Record<string, any>
      if (Array.isArray(candidate.fields)) {
        return {fields: candidate.fields, analyzer: candidate.analyzer, description: candidate.description}
      }
    }
    throw new SearchError(SEARCH_ERRORS.INDEX_INVALID, {
      field: "schema",
      hint: "Le schéma doit être un tableau de champs ou {fields, analyzer}.",
    })
  }

  async init(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const existing = fs.existsSync(path.resolve(this.workdir, CONFIG_FILE))
      if (existing && !boolean(options.force)) {
        return result(EXIT.usage, {
          error: true,
          code: SEARCH_ERRORS.IDEMPOTENCY_CONFLICT.code,
          file: CONFIG_FILE,
        }, `Une configuration existe déjà (${CONFIG_FILE}). Relancez avec --force pour la remplacer.`)
      }
      if (options.adapter !== undefined && String(options.adapter) !== "memory") {
        throw new SearchError(SEARCH_ERRORS.CONFIG_INVALID, {
          field: "adapter",
          value: options.adapter,
          allowed: ["memory"],
        })
      }
      let current: SearchConfigInput = {}
      if (existing) {
        try {
          current = await loadProjectConfig(this.workdir)
        } catch {
          current = {}
        }
      }
      const capabilities: CapabilityInput[] = options.capabilities !== undefined
        ? resolveCapabilities(list(options.capabilities))
        : current.capabilities !== undefined
          ? resolveCapabilities(current.capabilities as any)
          : [...IMPLEMENTED_CAPABILITIES]
      const orm = options.orm ?? current.persistence?.orm ?? null
      const dialect = options.dialect ?? current.persistence?.dialect ?? "postgres"
      const directory = options.directory ?? current.persistence?.directory ?? "source/database"
      const configInput: SearchConfigInput = {
        ...current,
        capabilities,
        multiTenant: options.multiTenant !== undefined ? boolean(options.multiTenant) : current.multiTenant ?? false,
        defaultIndex: options.defaultIndex ?? current.defaultIndex ?? DEFAULT_SEARCH_CONFIG.defaultIndex,
        persistence: {
          ...(current.persistence ?? {}),
          ...(orm ? {orm: String(orm)} : {}),
          dialect,
          directory,
          tablePrefix: current.persistence?.tablePrefix ?? "search_",
          manifest: MANIFEST_FILE,
        },
      }
      const resolved = resolveSearchConfig(configInput)
      validateSearchSecrets(resolved)
      const plan = planPersistence({
        orm: (orm ?? "generic") as Orm,
        dialect: dialect as Dialect,
        directory,
        tablePrefix: configInput.persistence?.tablePrefix ?? "search_",
        capabilities: resolved.capabilities,
      })
      const plannedFiles = Object.keys(plan.files).map(name => path.join(directory, name))
      const files: string[] = []
      if (!boolean(options.dryRun)) {
        writeProjectConfig(this.workdir, {
          ...configInput,
          capabilities: resolved.capabilities,
        })
        files.push(CONFIG_FILE)
        const written = writePersistence(plan, this.workdir)
        files.push(...written.map(file => path.relative(this.workdir, file)))
        const cliManifest = path.join(this.workdir, "main.console.ts")
        if (!fs.existsSync(cliManifest)) {
          fs.writeFileSync(cliManifest, [
            "import {defineCli} from \"raiton/core\"",
            "import SearchCommand from \"./source/commands/definitions.ts\"",
            "",
            "export default defineCli({",
            "  packages: [],",
            "  commands: [SearchCommand],",
            "})",
            "",
          ].join("\n"), "utf-8")
          files.push("main.console.ts")
        }
        this.reset()
      }
      return result(EXIT.success, {
        config: CONFIG_FILE,
        capabilities: resolved.capabilities,
        adapter: "memory",
        multiTenant: resolved.multiTenant,
        defaultIndex: resolved.defaultIndex,
        orm: resolved.persistence.orm,
        dialect: resolved.persistence.dialect,
        directory: resolved.persistence.directory,
        files: boolean(options.dryRun) ? plannedFiles : files,
        dryRun: boolean(options.dryRun),
      }, `Initialisation @raiton/search terminée. Capacités actives: ${resolved.capabilities.join(", ")}.`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async index(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const kernel = await this.kernel()
      const index = String(options.index ?? kernel.config.defaultIndex)
      const ctx = contextOf(options, kernel.config)
      if (options.delete || options.action === "delete") {
        if (!options.documentId) {
          return result(EXIT.usage, {
            error: true,
            code: SEARCH_ERRORS.VALIDATION_FAILED.code,
            field: "documentId",
          }, "Indiquez --document-id <id> pour supprimer un document.")
        }
        if (!boolean(options.force)) {
          return result(EXIT.usage, {
            error: true,
            code: "SEARCH_CONFIRMATION_REQUIRED",
            index,
            documentId: options.documentId,
            remediation: "Relancez avec --force pour confirmer la suppression.",
          }, "Suppression destructive refusée : confirmez avec --force.")
        }
        if (boolean(options.dryRun)) {
          return result(EXIT.success, {dryRun: true, action: "delete", index, documentId: options.documentId})
        }
        const deleted = await kernel.documents.delete(index, String(options.documentId), ctx)
        return result(EXIT.success, deleted, `Document ${deleted.documentId} supprimé de l'index ${deleted.index}.`)
      }
      const schema = this.schemaInput(options.schema ?? options.fieldsSchema)
      let indexExists = true
      try {
        await kernel.indexes.requireByName(index, ctx)
      } catch (error) {
        if (isSearchError(error) && error.code === SEARCH_ERRORS.INDEX_NOT_FOUND.code) {
          indexExists = false
        } else {
          throw error
        }
      }
      if (!indexExists) {
        if (!schema) {
          return result(EXIT.usage, {
            error: true,
            code: SEARCH_ERRORS.INDEX_NOT_FOUND.code,
            index,
            remediations: [
              "Créez l'index via l'action index.create.",
              "Ou passez --schema <json|fichier> avec la définition des champs.",
            ],
          }, `Index "${index}" introuvable. Passez --schema pour le créer.`)
        }
        if (boolean(options.dryRun)) {
          return result(EXIT.success, {
            dryRun: true,
            index,
            action: "create-index",
            fields: schema.fields.length,
          }, `L'index "${index}" serait créé (${schema.fields.length} champ(s)).`)
        }
        await kernel.indexes.create({
          name: index,
          fields: schema.fields as any,
          analyzer: schema.analyzer as any,
          description: schema.description,
        }, ctx)
      }
      if (options.batch || options.documents !== undefined) {
        const payload = readJsonInput(this.workdir, options.documents ?? options.file ?? options.document, "documents")
        const rawDocuments = Array.isArray(payload)
          ? payload
          : payload && typeof payload === "object" && Array.isArray((payload as any).documents)
            ? (payload as any).documents
            : null
        if (!rawDocuments) {
          return result(EXIT.usage, {
            error: true,
            code: SEARCH_ERRORS.VALIDATION_FAILED.code,
            field: "documents",
          }, "Un tableau de documents (ou {documents: [...]}) est requis pour --batch.")
        }
        const documents = rawDocuments.map((raw: any) => normalizeDocument(raw, options))
        if (boolean(options.dryRun)) {
          const validated = []
          for (const document of documents) {
            validated.push(await kernel.documents.validateOnly(index, document, ctx))
          }
          return result(EXIT.success, {dryRun: true, index, documents: validated}, `${validated.length} document(s) validé(s), aucune écriture.`)
        }
        const batch = await kernel.documents.batch(index, documents, ctx)
        return result(EXIT.success, batch, `${batch.indexed} document(s) indexé(s) dans ${batch.index}.`)
      }
      let rawDocument: any
      if (options.document !== undefined || options.file !== undefined) {
        rawDocument = readJsonDocument(this.workdir, options.document ?? options.file, "document")
      } else if (options.documentId !== undefined) {
        rawDocument = {
          documentId: options.documentId,
          fields: readJsonInput(this.workdir, options.fields ?? "{}", "fields"),
        }
      }
      if (rawDocument === undefined) {
        return result(EXIT.usage, {
          error: true,
          code: SEARCH_ERRORS.VALIDATION_FAILED.code,
          field: "document",
          remediations: ["Passez --document <json|fichier>, --document-id + --fields, ou --batch."],
        }, "Aucun document fourni (--document, --file ou --document-id).")
      }
      const document = normalizeDocument(rawDocument, options)
      if (boolean(options.dryRun)) {
        const validated = await kernel.documents.validateOnly(index, document, ctx)
        return result(EXIT.success, {dryRun: true, ...validated}, `Document ${validated.documentId} valide, aucune écriture.`)
      }
      const indexed = await kernel.documents.index(index, document, ctx)
      return result(EXIT.success, indexed, `Document ${indexed.documentId} indexé dans ${indexed.index} (version ${indexed.version}).`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async query(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const kernel = await this.kernel()
      const ctx = contextOf(options, kernel.config)
      const filters = readJsonInput(this.workdir, options.filters, "filters") as QueryFilter[] | undefined
      const facetRanges = readJsonInput(this.workdir, options.facetRanges, "facetRanges") as Record<string, FacetRange[]> | undefined
      const vector = readJsonInput(this.workdir, options.vector, "vector") as number[] | undefined
      const request: QueryRequest = {
        index: options.index ? String(options.index) : undefined,
        q: options.q ?? options.query ?? options.term,
        mode: options.mode as SearchMode | undefined,
        filters,
        facets: options.facets !== undefined ? list(options.facets) : undefined,
        facetRanges,
        limit: options.limit !== undefined ? Number(options.limit) : undefined,
        offset: options.offset !== undefined ? Number(options.offset) : undefined,
        browse: options.browse !== undefined ? boolean(options.browse) : undefined,
        locale: options.locale ? String(options.locale) : undefined,
        rankingProfile: options.rankingProfile ? String(options.rankingProfile) : undefined,
        vector,
        highlight: options.highlight !== false,
      }
      const response = await kernel.search.query(request, ctx)
      const lines = [
        `${response.total} résultat(s) pour "${response.query}" dans ${response.index} (${response.hits.length} affiché(s)).`,
      ]
      for (const hit of response.hits.slice(0, 5)) {
        lines.push(`- ${hit.documentId} (score ${hit.score})`)
      }
      if (response.facets.length) {
        lines.push(`Facettes: ${response.facets.map(facet => `${facet.field}(${facet.values.length})`).join(", ")}`)
      }
      return result(EXIT.success, response, lines.join("\n"))
    } catch (error) {
      return errorResult(error)
    }
  }

  async reindex(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const kernel = await this.kernel()
      const ctx = contextOf(options, kernel.config)
      const index = String(options.index ?? kernel.config.defaultIndex)
      const mode = (options.mode ?? "full") as ReindexMode
      const schema = this.schemaInput(options.schema ?? options.targetFields)
      const targetFields = schema?.fields
      const targetAnalyzer = schema?.analyzer
      if (boolean(options.dryRun)) {
        if (options.job) {
          const job = await kernel.reindex.status(String(options.job), ctx)
          return result(EXIT.success, {dryRun: true, job}, `Réindexation ${job.id} en statut ${job.status}, aucune écriture.`)
        }
        return result(EXIT.success, {
          dryRun: true,
          index,
          mode,
          targetFields: targetFields?.length ?? null,
          batchSize: options.batchSize ? Number(options.batchSize) : kernel.config.reindex.batchSize,
          switch: options.switch !== false,
        }, `Réindexation ${mode} de ${index} prête, aucune écriture.`)
      }
      let job = options.job
        ? await kernel.reindex.status(String(options.job), ctx)
        : await kernel.reindex.start({
            index,
            mode,
            since: options.since ? String(options.since) : undefined,
            targetFields,
            targetAnalyzer: targetAnalyzer as any,
            batchSize: options.batchSize ? Number(options.batchSize) : undefined,
          }, ctx)
      if (job.status !== "completed") {
        job = await kernel.reindex.process(job.id, {
          maxBatches: options.maxBatches !== undefined ? Number(options.maxBatches) : undefined,
        }, ctx)
      }
      if (job.status === "completed" && options.switch !== false) {
        const switched = await kernel.reindex.switch(job.id, ctx)
        return result(EXIT.success, {
          job: switched.job,
          switched: true,
          targetIndex: switched.targetIndex,
        }, `Réindexation ${job.id} terminée et basculée vers la version ${switched.targetIndex.version}.`)
      }
      return result(EXIT.success, {job, switched: false}, `Réindexation ${job.id}: ${job.status} (${job.processed}/${job.total}).`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async doctor(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const kernel = await this.kernel({validateSecrets: true})
      const health = await searchHealth(kernel)
      const code = health.status === "healthy" ? EXIT.success : EXIT.prerequisite
      return result(code, health, `Diagnostic @raiton/search: ${health.status}.`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async capabilities(_options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const config = resolveSearchConfig(await loadProjectConfig(this.workdir))
      const enabled = new Set(config.capabilities)
      const data = CAPABILITY_DEFINITIONS.map(definition => ({
        id: definition.id,
        code: definition.code,
        label: definition.label,
        summary: definition.summary,
        requires: definition.requires,
        aliases: definition.aliases,
        enabled: enabled.has(definition.id),
        implemented: IMPLEMENTED_CAPABILITIES.includes(definition.id),
        routes: definition.routes,
        commands: definition.commands,
        mcpTools: definition.mcpTools,
        events: definition.events,
      }))
      return result(EXIT.success, data, `${data.filter(item => item.enabled).length} capacité(s) active(s).`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async generate(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const config = await loadResolvedConfig(this.workdir)
      const orm = (options.orm ?? config.persistence.orm ?? "generic") as Orm
      const dialect = (options.dialect ?? config.persistence.dialect ?? "postgres") as Dialect
      const directory = String(options.directory ?? config.persistence.directory ?? "source/database")
      const prefix = String(options.prefix ?? config.persistence.tablePrefix ?? "search_")
      if (options.orm === undefined) checkAgainstManifest(this.workdir, orm)
      const plan = planPersistence({
        orm,
        dialect,
        directory,
        tablePrefix: prefix,
        capabilities: config.capabilities,
      })
      const entityNames = plan.entities.map(entity => entity.entity)
      if (boolean(options.dryRun)) {
        return result(EXIT.success, {
          orm,
          dialect,
          directory,
          prefix,
          entities: entityNames,
          files: Object.keys(plan.files).map(name => path.join(directory, name)),
          dryRun: true,
        }, `Plan ${orm}/${dialect} prêt (${plan.files ? Object.keys(plan.files).length : 0} fichier(s)).`)
      }
      const files = writePersistence(plan, this.workdir)
      return result(EXIT.success, {
        orm,
        dialect,
        directory,
        prefix,
        entities: entityNames,
        files: files.map(file => path.relative(this.workdir, file)),
        manifest: MANIFEST_FILE,
        dryRun: false,
      }, `${files.length} fichier(s) généré(s).`)
    } catch (error) {
      return errorResult(error)
    }
  }
}
