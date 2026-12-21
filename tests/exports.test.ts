import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import fs from "node:fs"
import path from "node:path"
import {resolveArtifacts} from "raiton/core"
import * as pkg from "../source/index.ts"
import * as artifacts from "../source/artifacts.ts"

const packageRoot = path.join(import.meta.dir, "..")

describe("@raiton/search public surface", () => {
  it("exposes the package barrel, services and contracts", () => {
    expect(pkg.PACKAGE_NAME).toBe("@raiton/search")
    expect(pkg.PACKAGE_VERSION).toBe("0.1.0-beta.1")
    expect(typeof pkg.createSearchKernel).toBe("function")
    expect(pkg.SearchKernel).toBeDefined()
    expect(pkg.SearchRuntime).toBeDefined()
    expect(pkg.MemorySearchAdapter).toBeDefined()
    expect(pkg.SearchPlugin).toBeDefined()
    expect(pkg.SearchError).toBeDefined()
    expect(pkg.SEARCH_ERRORS.ADAPTER_INCOMPLETE.code).toBe("SEARCH_ADAPTER_INCOMPLETE")
    expect(pkg.IndexService).toBeDefined()
    expect(pkg.DocumentService).toBeDefined()
    expect(pkg.SearchService).toBeDefined()
    expect(pkg.SynonymService).toBeDefined()
    expect(pkg.RankingService).toBeDefined()
    expect(pkg.ReindexService).toBeDefined()
    expect(pkg.AuditService).toBeDefined()
    expect(pkg.SEARCH_EVENTS).toBeDefined()
    expect(pkg.SEARCH_HTTP_CONTRACTS).toBeDefined()
    expect(pkg.SEARCH_MCP_TOOLS.map(tool => tool.name)).toEqual([
      "search.query", "search.index", "search.reindex", "search.status",
    ])
    expect(pkg.SEARCH_STUDIO_RESOURCES.length).toBeGreaterThan(0)
    expect(pkg.SEARCH_AGENT_TOOLS.map(tool => tool.name)).toContain("search.query")
  })

  it("declares its manifest name, entry point, bridge, CLI, exports and files", async () => {
    const manifest = await Bun.file(new URL("../package.json", import.meta.url)).json()
    expect(manifest.name).toBe("@raiton/search")
    expect(manifest.version).toBe("0.1.0-beta.1")
    expect(manifest.main).toBe("./source/index.ts")
    expect(manifest.types).toBe("./source/index.ts")
    expect(manifest.bin["raiton-search"]).toBe("source/bin/index.ts")
    expect(manifest.raiton?.artifacts).toBe("./source/artifacts.ts")
    expect(manifest.raiton?.cli).toBe("./main.console.ts")
    expect(manifest.dependencies.commander).toBe("^14.0.2")
    expect(manifest.peerDependencies.raiton).toBeTruthy()
    for (const peer of ["@raiton/auth", "@raiton/ai", "@raiton/knowledge", "@raiton/compliance", "@raiton/vault", "@raiton/studio", "@raiton/agents"]) {
      expect(manifest.peerDependencies[peer]).toBeTruthy()
      expect(manifest.peerDependenciesMeta[peer]?.optional).toBe(true)
    }
    for (const target of Object.values(manifest.exports) as string[]) {
      if (target.includes("*")) continue
      expect(fs.existsSync(path.join(packageRoot, target))).toBe(true)
    }
    for (const file of manifest.files as string[]) {
      expect(fs.existsSync(path.join(packageRoot, file))).toBe(true)
    }
    expect(fs.existsSync(path.join(packageRoot, "README.en.md"))).toBe(false)
  })

  it("exposes mountable artifacts through the Artifact Bridge", () => {
    expect(artifacts.SearchPlugin).toBeDefined()
    expect(typeof artifacts.searchHealth).toBe("function")
    expect(artifacts.SearchController).toBeDefined()
    expect(artifacts.SearchMcpServer).toBeDefined()
    expect(artifacts.SearchGraphQLResolver).toBeDefined()
    expect(artifacts.SearchMaintenanceScheduler).toBeDefined()
    expect(artifacts.SearchReindexProcessor).toBeDefined()
    expect(artifacts.SearchMaintenanceProcessor).toBeDefined()
    expect(artifacts.SEARCH_EVENTS).toBeDefined()
    expect(artifacts.SearchRuntime).toBeDefined()
    expect(artifacts.SEARCH_AGENT_TOOLS.length).toBeGreaterThan(0)
    expect(artifacts.SEARCH_HTTP_CONTRACTS.health.path).toBe("/search/health")
  })

  it("is mountable by the Raiton bridge classifier", () => {
    const resolved = resolveArtifacts(artifacts)
    expect(resolved.find(artifact => artifact.name === "SearchPlugin")?.kind).toBe("plugin")
    expect(resolved.find(artifact => artifact.name === "SearchController")?.kind).toBe("controller")
    expect(resolved.find(artifact => artifact.name === "SearchMaintenanceScheduler")?.kind).toBe("scheduler")
    expect(resolved.find(artifact => artifact.name === "SearchMcpServer")?.kind).toBe("mcp")
  })

  it("collects metadata decorators without transforming values", () => {
    class Product {
      @pkg.Indexed({index: "products", type: "text", filterable: false})
      title!: string

      @pkg.Searchable({weight: 3, analyzer: "en"})
      description!: string

      @pkg.Facetable({maxValues: 10})
      category!: string

      @pkg.Filterable()
      price!: number
    }
    expect(pkg.indexedFields(Product).title.index).toBe("products")
    expect(pkg.searchableFields(Product).description.weight).toBe(3)
    expect(pkg.facetableFields(Product).category.maxValues).toBe(10)
    expect(pkg.filterableFields(Product).price.property).toBe("price")
  })
})
