import "reflect-metadata"
import {afterEach, describe, expect, it} from "bun:test"
import {
  CAPABILITIES,
  CAPABILITY_DEFINITIONS,
  DEFAULT_SEARCH_CONFIG,
  IMPLEMENTED_CAPABILITIES,
  MemorySearchAdapter,
  validateSearchAdapter,
  resolveCapabilities,
  resolveSearchConfig,
  validateSearchSecrets,
  createSearchKernel,
  SearchRuntime,
  getSearchAdapter,
  setSearchAdapter,
  SEARCH_ERRORS,
  SearchError,
  sanitizeSecrets,
  type SearchConfig,
} from "../source/index.ts"
import {searchHealth} from "../source/plugin.ts"
import {clean, makeKernel} from "./helpers.ts"

afterEach(() => clean())

function expectSearchError(fn: () => unknown, code: string): void {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(SearchError)
    expect((error as SearchError).code).toBe(code)
    return
  }
  throw new Error(`Expected ${code}`)
}

describe("search foundation", () => {
  it("resolves safe defaults and every implemented capability", () => {
    const resolved = resolveSearchConfig({})
    expect(resolved.multiTenant).toBe(false)
    expect(resolved.capabilities).toEqual([...IMPLEMENTED_CAPABILITIES])
    expect(resolved.defaultIndex).toBe("default")
    expect(resolved.defaultAnalyzer).toBe("standard")
    expect(resolved.maxPageSize).toBe(100)
    expect(resolved.defaultPageSize).toBe(10)
    expect(resolved.maxQueryLength).toBe(512)
    expect(resolved.hybrid).toEqual({textWeight: 0.7, vectorWeight: 0.3})
    expect(resolved.embeddings.dimensions).toBe(16)
    expect(resolved.embeddings.fallbackHash).toBe(true)
    expect(resolved.quotas.maxIndexes).toBeGreaterThan(0)
    expect(resolved.quotas.maxDocumentsPerIndex).toBeGreaterThan(0)
    expect(resolved.reindex.keepOldVersions).toBe(true)
    expect(resolved.stopWords.fr.length).toBeGreaterThan(0)
    expect(resolved.stopWords.en).toContain("the")
    expect(DEFAULT_SEARCH_CONFIG.persistence.dialect).toBe("postgres")
    expect(CAPABILITIES.length).toBe(7)
    expect(CAPABILITY_DEFINITIONS.every(definition =>
      definition.routes.length > 0 && definition.commands.length > 0 && definition.events.length > 0)).toBe(true)
  })

  it("normalizes canonical names, 3-digit codes and aliases", () => {
    expect(resolveCapabilities(["facets", "full-text"])).toEqual(["foundation", "full-text", "facets"])
    expect(resolveCapabilities("002,005,007")).toEqual(["foundation", "full-text", "facets", "reindex"])
    expect(resolveCapabilities(["full-text", "hybrid", "embeddings"])).toEqual([
      "foundation", "full-text", "hybrid", "vector",
    ])
    expect(resolveCapabilities(["002", "synonym", "facet"])).toEqual([
      "foundation", "full-text", "facets", "synonyms",
    ])
    expect(resolveCapabilities("1")).toEqual(["foundation"])
  })

  it("refuses unknown capabilities and missing dependencies fail-closed", () => {
    expectSearchError(() => resolveCapabilities(["unknown"]), SEARCH_ERRORS.CAPABILITY_UNKNOWN.code)
    expectSearchError(() => resolveCapabilities(["hybrid"]), SEARCH_ERRORS.CAPABILITY_DEPENDENCY.code)
    expectSearchError(() => resolveCapabilities(["vector"]), SEARCH_ERRORS.CAPABILITY_DEPENDENCY.code)
    expectSearchError(() => resolveCapabilities(["facets"]), SEARCH_ERRORS.CAPABILITY_DEPENDENCY.code)
    expectSearchError(() => resolveCapabilities(["synonyms"]), SEARCH_ERRORS.CAPABILITY_DEPENDENCY.code)
    expectSearchError(() => resolveCapabilities(["reindex"]), SEARCH_ERRORS.CAPABILITY_DEPENDENCY.code)
    expect(() => resolveCapabilities(["foundation"])).not.toThrow()
  })

  it("rejects invalid configuration with actionable issues", () => {
    expectSearchError(() => resolveSearchConfig({maxPageSize: 0}), SEARCH_ERRORS.CONFIG_INVALID.code)
    expectSearchError(() => resolveSearchConfig({maxPageSize: 5, defaultPageSize: 10}), SEARCH_ERRORS.CONFIG_INVALID.code)
    expectSearchError(() => resolveSearchConfig({hybrid: {textWeight: 0, vectorWeight: 0}}), SEARCH_ERRORS.CONFIG_INVALID.code)
    expectSearchError(() => resolveSearchConfig({embeddings: {dimensions: 0}}), SEARCH_ERRORS.CONFIG_INVALID.code)
    expectSearchError(() => resolveSearchConfig({defaultAnalyzer: "missing"}), SEARCH_ERRORS.CONFIG_INVALID.code)
    expectSearchError(() => resolveSearchConfig({defaultIndex: "Bad Index"}), SEARCH_ERRORS.CONFIG_INVALID.code)
    expectSearchError(() => resolveSearchConfig({persistence: {dialect: "oracle"}}), SEARCH_ERRORS.CONFIG_INVALID.code)
    expectSearchError(() => resolveSearchConfig({quotas: {maxIndexes: 0}}), SEARCH_ERRORS.CONFIG_INVALID.code)
  })

  it("treats SEARCH_SIGNING_KEY as optional unless configured and fails closed otherwise", () => {
    const config = resolveSearchConfig({})
    expect(() => validateSearchSecrets(config, {})).not.toThrow()

    const required = resolveSearchConfig({
      secrets: {requireSigningKey: true, requireEncryptionKey: true},
    })
    expectSearchError(() => validateSearchSecrets(required, {}), SEARCH_ERRORS.SECRET_MISSING.code)
    expect(() => validateSearchSecrets(required, {
      SEARCH_SIGNING_KEY: "signing",
      SEARCH_ENCRYPTION_KEY: "encryption",
    })).not.toThrow()

    expectSearchError(
      () => createSearchKernel(required as SearchConfig, {adapter: new MemorySearchAdapter()}),
      SEARCH_ERRORS.SECRET_MISSING.code,
    )
    const kernel = createSearchKernel(required as SearchConfig, {
      adapter: new MemorySearchAdapter(),
      validateSecrets: false,
    })
    expect(kernel.config.secrets.requireSigningKey).toBe(true)
  })

  it("refuses incomplete adapters and names every missing operation", () => {
    expect(() => validateSearchAdapter(new MemorySearchAdapter())).not.toThrow()
    try {
      validateSearchAdapter({name: "broken", version: "1", capabilities: [], transaction: async () => undefined})
      throw new Error("expected failure")
    } catch (error) {
      expect((error as SearchError).code).toBe(SEARCH_ERRORS.ADAPTER_INCOMPLETE.code)
      expect((error as SearchError).details?.missing).toContain("documents.findById")
      expect((error as SearchError).details?.missing).toContain("audit.create")
    }
    expectSearchError(() => validateSearchAdapter(null), SEARCH_ERRORS.ADAPTER_MISSING.code)
  })

  it("rejects adapters that do not support active capabilities", async () => {
    const adapter = new MemorySearchAdapter()
    ;(adapter as any).capabilities = ["foundation", "full-text"]
    expect(() => createSearchKernel({capabilities: ["foundation", "full-text", "facets"]}, {
      adapter,
      validateSecrets: false,
    })).toThrow(expect.objectContaining({code: SEARCH_ERRORS.ADAPTER_INCOMPLETE.code}))
  })

  it("reports a healthy diagnostic and exposes runtime/adapter helpers", async () => {
    const {kernel} = await makeKernel()
    const health = await kernel.health()
    expect(health.status).toBe("healthy")
    expect(health.mode).toBe("single")
    expect(health.adapter).toBe("memory")
    expect(health.adapterVersion).toBe("0.1.0-beta.2")
    expect(health.capabilities).toEqual([...IMPLEMENTED_CAPABILITIES])
    expect(health.contractVersion).toBe("1.0.0")
    expect(health.pendingMigrations).toEqual([])
    expect(health.counts.documents).toBe(0)
    expect(health.checks.every(check => check.status !== "fail")).toBe(true)
    expect((await searchHealth(kernel)).status).toBe("healthy")

    SearchRuntime.reset()
    expect((await searchHealth(null)).status).toBe("unhealthy")
    setSearchAdapter(() => new MemorySearchAdapter())
    expect(getSearchAdapter().name).toBe("memory")
    setSearchAdapter(null)
    expect(getSearchAdapter().name).toBe("memory")
  })

  it("tracks per-index query metrics and skips recording when observability is disabled", async () => {
    const {kernel} = await makeKernel({observability: {metrics: true}})
    await kernel.indexes.create({
      name: "metrics",
      fields: [{name: "title", type: "text", searchable: true}],
    })
    await kernel.documents.index("metrics", {documentId: "d1", fields: {title: "hello"}})
    await kernel.search.query({index: "metrics", q: "hello"})
    const stats = kernel.metrics.forIndex("metrics")
    expect(stats?.queries).toBe(1)
    expect(stats?.lastResultCount).toBe(1)
    expect(kernel.metrics.snapshot("metrics")).toHaveLength(1)

    const {kernel: quiet} = await makeKernel({observability: {metrics: false}})
    await quiet.indexes.create({
      name: "metrics",
      fields: [{name: "title", type: "text", searchable: true}],
    })
    await quiet.documents.index("metrics", {documentId: "d1", fields: {title: "hello"}})
    await quiet.search.query({index: "metrics", q: "hello"})
    expect(quiet.metrics.snapshot()).toEqual([])
    expect((await quiet.health()).metrics).toEqual([])

    const {kernel: hooked} = await makeKernel({}, {
      hooks: {agents: {resources: () => ({examples: ["search.query"]})}},
    })
    const resources = await hooked.agentResources()
    expect(resources.package).toBe("@raiton/search")
    expect(resources.tools).toContain("search.query")
    expect(resources.custom).toEqual({examples: ["search.query"]})
  })

  it("emits lifecycle events to local listeners and redacts secrets", async () => {
    const {kernel} = await makeKernel()
    const received: Array<{name: string; payload: Record<string, unknown>}> = []
    const off = kernel.on("SearchStarted", (name, payload) => {
      received.push({name, payload})
    })
    await kernel.emit("SearchStarted", {
      capabilities: [...IMPLEMENTED_CAPABILITIES],
      adapter: "memory",
      defaultIndex: "default",
      password: "hunter2",
    }, {actorId: "actor-1", tenantId: "tenant-1", correlationId: "corr-1"})
    expect(received).toHaveLength(1)
    expect(received[0].name).toBe("search.started")
    expect(received[0].payload.password).toBe("[redacted]")
    expect(received[0].payload.actorId).toBe("actor-1")
    expect(received[0].payload.tenantId).toBe("tenant-1")
    expect(sanitizeSecrets({apiKey: "x", nested: {token: "y", ok: "z"}})).toEqual({
      apiKey: "[redacted]",
      nested: {token: "[redacted]", ok: "z"},
    })
    off()
    await kernel.emit("SearchStarted", {capabilities: [], adapter: "memory", defaultIndex: "default"})
    expect(received).toHaveLength(1)
  })
})
