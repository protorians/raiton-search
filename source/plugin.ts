import "reflect-metadata"
import fs from "node:fs"
import path from "node:path"
import {pathToFileURL} from "node:url"
import {Plugin} from "raiton/framework"
import {Application, EventBus, RaitonConfig, type PluginScope} from "raiton/core"
import {
  CONTRACT_VERSION,
  loadProjectConfig,
  resolveSearchConfig,
  validateSearchSecrets,
} from "./config.ts"
import {MemorySearchAdapter} from "./adapters/memory.ts"
import {SEARCH_ERRORS, SearchError} from "./errors.ts"
import {
  getSearchAdapter,
  getSearchKernel,
  pendingSearchMigrations,
  SearchKernel,
  SearchRuntime,
  setSearchAdapter,
} from "./kernel.ts"
import type {
  SearchAdapter,
  SearchConfigInput,
  SearchHealthReport,
  SearchHooks,
} from "./types.ts"

let lastKernel: SearchKernel | null = getSearchKernel()
let pendingMigrations: string[] = []

async function generatedAdapter(
  config: ReturnType<typeof resolveSearchConfig>,
  project: Record<string, any>,
): Promise<SearchAdapter | undefined> {
  const orm = config.persistence.orm
  if (!orm) return undefined
  const candidates = [
    path.join("source", "search", "persistence", orm, "adapter.ts"),
    path.join(config.persistence.directory, "search", "persistence", orm, "adapter.ts"),
    path.join(config.persistence.directory, "adapter.ts"),
  ]
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue
    try {
      const module = await import(pathToFileURL(path.resolve(candidate)).href)
      const factoryName = Object.keys(module).find(key => /^create.*SearchAdapter$/.test(key))
      const token = (typeof project.orm === "string" ? project.orm : project.orm?.token) ?? orm
      const provider = Application.container.get(token) as any
      const db = provider?.db ?? provider?.client ?? provider?.connection ?? provider
      if (module.default && typeof module.default.transaction === "function") return module.default as SearchAdapter
      if (factoryName && typeof module[factoryName] === "function") {
        if (!db) throw new Error(`Le provider ORM "${token}" est introuvable dans le conteneur.`)
        const adapter = module[factoryName](db)
        if (adapter && typeof adapter.transaction === "function") return adapter as SearchAdapter
      }
      throw new Error(`Le fichier ${candidate} n'expose pas de fabrique d'adaptateur.`)
    } catch (error: any) {
      throw new SearchError(SEARCH_ERRORS.ADAPTER_INCOMPLETE, {
        file: candidate,
        message: error?.message ?? String(error),
        hint: "Générez l'adaptateur ORM et vérifiez le token du provider.",
      })
    }
  }
  return undefined
}

async function moduleConfig(project: Record<string, any>): Promise<{
  input: SearchConfigInput
  hooks: SearchHooks
}> {
  const search = (project.search ?? {}) as Record<string, any>
  const adapter = search.adapter
  if (adapter && typeof adapter === "object" && typeof adapter.transaction === "function") {
    setSearchAdapter(adapter as SearchAdapter)
  }
  const hooks = (search.hooks ?? {}) as SearchHooks
  const raw: Record<string, any> = {...search}
  delete raw.module
  delete raw.adapter
  delete raw.hooks
  delete raw.enabled
  const nested = {...raw, ...(search.module ?? {})}
  let fileConfig: SearchConfigInput | null = null
  try {
    fileConfig = await loadProjectConfig(process.cwd())
  } catch {
    fileConfig = null
  }
  return {input: {...(fileConfig ?? {}), ...nested} as SearchConfigInput, hooks}
}

/**
 * Idempotent module plugin: configures the kernel, exposes the middleware
 * state and publishes lifecycle events. It creates no second router, queue or
 * event bus.
 */
@Plugin({name: "raiton-search"})
export class SearchPlugin {
  async setup(scope: PluginScope): Promise<void> {
    const project = RaitonConfig.toObject() as Record<string, any>
    const {input, hooks} = await moduleConfig(project)
    const config = resolveSearchConfig(input)
    validateSearchSecrets(config)
    const configuredAdapter = await generatedAdapter(config, project)
    if (!configuredAdapter && config.persistence.orm && process.env.NODE_ENV === "production") {
      throw new SearchError(SEARCH_ERRORS.ADAPTER_MISSING, {
        orm: config.persistence.orm,
        hint: "Générez l'adaptateur ou fournissez-le via search.adapter / setSearchAdapter().",
      })
    }
    const adapter = configuredAdapter ?? getSearchAdapter()
    const embeddingProvider = project.search?.embeddingProvider
    const kernel = new SearchKernel(config, {adapter, hooks, embeddingProvider})
    try {
      kernel.events.setHost((definition, payload, metadata) =>
        EventBus.current.publish(definition, payload, metadata) as any)
    } catch {
      // The host event bus may not be configured outside a full Raiton app.
    }
    lastKernel = kernel
    SearchRuntime.use(kernel)
    pendingMigrations = pendingSearchMigrations(config)

    if (typeof (scope as any).use === "function") {
      ;(scope as any).use(async ({context, next}: any) => {
        context.state.searchModule = {
          name: "@raiton/search",
          capabilities: config.capabilities,
          adapter: kernel.adapter.name,
          multiTenant: config.multiTenant,
          defaultIndex: config.defaultIndex,
        }
        return next()
      })
    }
    scope.addHook("onStart", async () => {
      await kernel.emit("SearchStarted", {
        capabilities: config.capabilities,
        adapter: kernel.adapter.name,
        defaultIndex: config.defaultIndex,
      }, {})
    })
  }
}

export async function searchHealth(
  kernel: SearchKernel | null = SearchRuntime.current ?? lastKernel,
): Promise<SearchHealthReport> {
  if (!kernel) {
    return {
      status: "unhealthy",
      mode: "single",
      adapter: "none",
      adapterVersion: "none",
      capabilities: [],
      defaultIndex: "default",
      contractVersion: CONTRACT_VERSION,
      pendingMigrations: ["kernel"],
      migrations: {applied: 0, pending: ["kernel"]},
      counts: {indices: 0, documents: 0, synonyms: 0, rankingProfiles: 0, reindexJobs: 0, audit: 0},
      metrics: [],
      checks: [{
        name: "kernel",
        status: "fail",
        message: "Kernel non configuré",
        remediation: "Montez SearchPlugin ou appelez SearchRuntime.configure().",
      }],
    }
  }
  const report = await kernel.health()
  if (pendingMigrations.length && report.pendingMigrations.length === 0) {
    report.pendingMigrations = [...pendingMigrations]
    report.migrations.pending = [...pendingMigrations]
  }
  return report
}

export {MemorySearchAdapter, setSearchAdapter}
