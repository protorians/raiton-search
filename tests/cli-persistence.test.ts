import "reflect-metadata"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {afterEach, beforeEach, describe, expect, it} from "bun:test"
import {SearchCliService} from "../source/cli/service.ts"
import {CONFIG_FILE} from "../source/config.ts"
import {
  checkAgainstManifest,
  generateSql,
  MANIFEST_FILE,
  planPersistence,
  readManifest,
  writePersistence,
} from "../source/persistence/generator.ts"
import {CANONICAL_ENTITIES} from "../source/persistence/model.ts"
import {SearchRuntime} from "../source/kernel.ts"

let workdir: string

beforeEach(() => {
  workdir = fs.mkdtempSync(path.join(os.tmpdir(), "raiton-search-"))
  fs.writeFileSync(path.join(workdir, "package.json"), JSON.stringify({name: "fixture", dependencies: {}}))
})

afterEach(() => {
  SearchRuntime.reset()
  fs.rmSync(workdir, {recursive: true, force: true})
})

const SCHEMA = JSON.stringify([
  {name: "title", type: "text", searchable: true},
  {name: "category", type: "keyword", filterable: true, facetable: true},
])

describe("persistence generation", () => {
  it("exposes canonical entities and multi-dialect SQL", () => {
    const names = CANONICAL_ENTITIES.map(entity => entity.entity)
    for (const expected of ["Index", "Document", "Field", "QueryLog", "Audit", "FacetConfig", "SynonymSet", "RankingProfile", "ReindexJob"]) {
      expect(names).toContain(expected)
    }
    const postgres = generateSql("postgres", "search_")
    expect(postgres).toContain("CREATE TABLE IF NOT EXISTS \"search_indices\"")
    expect(postgres).toContain("\"search_documents\"")
    expect(postgres).toContain("\"search_reindex_jobs\"")
    expect(postgres).toContain("jsonb")
    expect(postgres).toContain("timestamptz")
    const mysql = generateSql("mysql", "search_")
    expect(mysql).toContain("`search_indices`")
    expect(mysql).toContain("datetime")
    const sqlite = generateSql("sqlite", "search_")
    expect(sqlite).toContain("\"search_indices\"")
    expect(sqlite).toContain("integer")
  })

  it("plans and writes persistence matching active capabilities without secrets", () => {
    const plan = planPersistence({
      orm: "drizzle",
      dialect: "postgres",
      capabilities: ["foundation", "full-text", "facets"],
      directory: "source/database",
    })
    expect(plan.entities.map(entity => entity.entity)).toContain("Index")
    expect(plan.entities.map(entity => entity.entity)).toContain("FacetConfig")
    expect(plan.entities.map(entity => entity.entity)).not.toContain("SynonymSet")
    expect(plan.entities.map(entity => entity.entity)).not.toContain("ReindexJob")
    expect(Object.keys(plan.files)).toEqual(["schema.sql", "tables.ts", "models.ts", "adapter.ts"])
    expect(plan.files["adapter.ts"]).toContain("createSearchAdapter")
    expect(plan.files["adapter.ts"]).toContain("transaction")
    for (const content of Object.values(plan.files)) {
      expect(content).not.toMatch(/password\s*[:=]\s*["'][^"']+["']/)
    }
    const files = writePersistence(plan, workdir)
    expect(files.some(file => file.endsWith("schema.sql"))).toBe(true)
    expect(fs.existsSync(path.join(workdir, "source/database/adapter.ts"))).toBe(true)
    expect(fs.existsSync(path.join(workdir, MANIFEST_FILE))).toBe(true)
    const manifest = readManifest(workdir).manifest!
    expect(manifest.orm).toBe("drizzle")
    expect(manifest.capabilities).toContain("facets")
    expect(manifest.entities.some(entity => entity.name === "Index")).toBe(true)
    expect(() => checkAgainstManifest(workdir, "drizzle")).not.toThrow()
    expect(() => checkAgainstManifest(workdir, "prisma")).toThrow()

    for (const orm of ["prisma", "drizzle", "typeorm", "kysely", "sequelize", "generic"] as const) {
      const all = planPersistence({orm, dialect: "sqlite", capabilities: ["foundation", "full-text", "hybrid", "vector", "facets", "synonyms", "reindex"]})
      expect(all.files["schema.sql"]).toContain("search_synonyms")
      expect(all.files["schema.sql"]).toContain("search_reindex_jobs")
      expect(all.files["adapter.ts"]).toContain(`name: "${orm}"`)
    }
  })

})

describe("search CLI", () => {
  it("initializes configuration, persistence plan and manifest, supporting dry-run and force", async () => {
    const cli = new SearchCliService(workdir)
    const dryRun = await cli.init({capabilities: "full-text,facets", orm: "drizzle", dryRun: true})
    expect(dryRun.code).toBe(0)
    expect((dryRun.data as any).dryRun).toBe(true)
    expect(fs.existsSync(path.join(workdir, CONFIG_FILE))).toBe(false)

    const init = await cli.init({capabilities: "full-text,facets", orm: "drizzle", dialect: "postgres"})
    expect(init.code).toBe(0)
    expect(fs.existsSync(path.join(workdir, CONFIG_FILE))).toBe(true)
    const config = JSON.parse(fs.readFileSync(path.join(workdir, CONFIG_FILE), "utf-8"))
    expect(config.configVersion).toBe(1)
    expect(config.capabilities).toEqual(["foundation", "full-text", "facets"])
    expect(config.persistence.orm).toBe("drizzle")
    expect(fs.existsSync(path.join(workdir, "source/database/schema.sql"))).toBe(true)
    expect(fs.existsSync(path.join(workdir, "source/database/adapter.ts"))).toBe(true)
    expect(fs.existsSync(path.join(workdir, "source/database/models.ts"))).toBe(true)
    expect(fs.existsSync(path.join(workdir, MANIFEST_FILE))).toBe(true)
    expect(fs.existsSync(path.join(workdir, "main.console.ts"))).toBe(true)
    expect((init.data as any).files).toContain(CONFIG_FILE)

    const refused = await cli.init({capabilities: "full-text"})
    expect(refused.code).toBe(1)
    expect((refused.data as any).error).toBe(true)
    expect((refused.data as any).code).toBe("SEARCH_IDEMPOTENCY_CONFLICT")
    const forced = await cli.init({force: true, capabilities: "full-text,facets", orm: "drizzle"})
    expect(forced.code).toBe(0)
  })

  it("reports stable exit codes 0, 1 and 2 with actionable diagnostics", async () => {
    const cli = new SearchCliService(workdir)
    await cli.init({capabilities: "full-text,facets", orm: "drizzle"})
    const doctor = await cli.doctor({json: true})
    expect(doctor.code).toBe(0)
    expect((doctor.data as any).status).toBe("healthy")
    expect((doctor.data as any).adapterVersion).toBe("0.1.0-beta.2")

    const capabilities = await cli.capabilities({})
    expect(capabilities.code).toBe(0)
    expect((capabilities.data as any[]).length).toBe(7)
    expect((capabilities.data as any[]).find(item => item.id === "facets")?.enabled).toBe(true)
    expect((capabilities.data as any[]).find(item => item.id === "reindex")?.enabled).toBe(false)

    const unknown = await cli.init({force: true, capabilities: "foundation,unknown"})
    expect(unknown.code).toBe(2)
    expect((unknown.data as any).code).toBe("SEARCH_CAPABILITY_UNKNOWN")

    const badAdapter = await cli.init({force: true, adapter: "opensearch"})
    expect(badAdapter.code).toBe(2)
    expect((badAdapter.data as any).code).toBe("SEARCH_CONFIG_INVALID")

    const missingIndex = await cli.index({index: "missing", documentId: "d1", fields: JSON.stringify({title: "x"})})
    expect(missingIndex.code).toBe(1)
    expect((missingIndex.data as any).code).toBe("SEARCH_INDEX_NOT_FOUND")

    // Config requiring a secret fails closed in doctor (exit 2).
    const secretConfig = JSON.parse(fs.readFileSync(path.join(workdir, CONFIG_FILE), "utf-8"))
    secretConfig.secrets = {requireSigningKey: true}
    fs.writeFileSync(path.join(workdir, CONFIG_FILE), JSON.stringify(secretConfig))
    const failing = await cli.init({force: true, capabilities: "full-text,facets"})
    expect(failing.code).toBe(2)
    expect((failing.data as any).code).toBe("SEARCH_SECRET_MISSING")
  })

  it("indexes documents, queries with filters/facets/highlight, and enforces destructive confirmation", async () => {
    const cli = new SearchCliService(workdir)
    await cli.init({capabilities: "full-text,facets,reindex"})

    const dryIndex = await cli.index({
      index: "products",
      schema: SCHEMA,
      documentId: "p1",
      fields: JSON.stringify({title: "Wireless Headphones", category: "audio"}),
      dryRun: true,
    })
    expect(dryIndex.code).toBe(0)
    expect((dryIndex.data as any).dryRun).toBe(true)

    const indexed = await cli.index({
      index: "products",
      schema: SCHEMA,
      documentId: "p1",
      fields: JSON.stringify({title: "Wireless Headphones", category: "audio"}),
    })
    expect(indexed.code).toBe(0)
    expect((indexed.data as any).version).toBe(1)

    const batch = await cli.index({
      index: "products",
      batch: true,
      documents: JSON.stringify([
        {documentId: "p2", fields: {title: "Wired Headphones", category: "audio"}},
        {documentId: "p3", fields: {title: "Smart Watch", category: "wearables"}},
      ]),
    })
    expect(batch.code).toBe(0)
    expect((batch.data as any).indexed).toBe(2)

    const queried = await cli.query({
      index: "products",
      query: "headphones",
      facets: "category",
      filters: JSON.stringify([{field: "category", op: "eq", value: "audio"}]),
      highlight: true,
      json: true,
    })
    expect(queried.code).toBe(0)
    expect((queried.data as any).total).toBe(2)
    expect((queried.data as any).hits[0].highlights.title[0]).toContain("<mark>")
    expect((queried.data as any).facets[0].values).toEqual([{value: "audio", count: 2}])
    expect(queried.message).toContain("2 résultat(s)")

    const refusal = await cli.index({index: "products", delete: true, documentId: "p3"})
    expect(refusal.code).toBe(1)
    expect((refusal.data as any).code).toBe("SEARCH_CONFIRMATION_REQUIRED")
    expect(refusal.message).toContain("--force")
    const deleted = await cli.index({index: "products", delete: true, documentId: "p3", force: true})
    expect(deleted.code).toBe(0)
    expect((deleted.data as any).deleted).toBe(true)
    const browse = await cli.query({index: "products", browse: true})
    expect((browse.data as any).total).toBe(2)

    const dryReindex = await cli.reindex({index: "products", mode: "full", dryRun: true})
    expect(dryReindex.code).toBe(0)
    expect((dryReindex.data as any).dryRun).toBe(true)

    const reindexed = await cli.reindex({index: "products", mode: "full"})
    expect(reindexed.code).toBe(0)
    expect((reindexed.data as any).switched).toBe(true)
    expect((reindexed.data as any).targetIndex.version).toBe(2)
    const after = await cli.query({index: "products", browse: true, json: true})
    expect(after.code).toBe(0)
    expect((after.data as any).indexVersion).toBe(2)
    expect((after.data as any).total).toBe(2)
  })

  it("generates persistence artifacts via the CLI with dry-run support", async () => {
    const cli = new SearchCliService(workdir)
    await cli.init({capabilities: "full-text,facets,synonyms"})
    const dry = await cli.generate({orm: "prisma", dialect: "sqlite", dryRun: true})
    expect(dry.code).toBe(0)
    expect((dry.data as any).entities).toContain("Index")
    expect((dry.data as any).entities).toContain("SynonymSet")
    expect((dry.data as any).entities).not.toContain("ReindexJob")
    const generated = await cli.generate({orm: "prisma", dialect: "postgres"})
    expect(generated.code).toBe(0)
    expect((generated.data as any).files).toContain("source/database/schema.sql")
    expect((generated.data as any).manifest).toBe(MANIFEST_FILE)
    const doctor = await cli.doctor({})
    expect(doctor.code).toBe(0)
    expect((doctor.data as any).status).toBe("healthy")
  })
})
