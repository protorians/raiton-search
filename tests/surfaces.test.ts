import "reflect-metadata"
import {afterEach, describe, expect, it} from "bun:test"
import {CommandBus, QueryBus} from "raiton/core"
import {validateContract} from "raiton/contracts"
import {
  DocumentIndexHandler,
  IndexCreateHandler,
  ReindexProcessHandler,
  ReindexStartHandler,
  ReindexSwitchHandler,
  SearchQueryHandler,
} from "../source/cqrs/handlers.ts"
import * as C from "../source/cqrs/contracts.ts"
import {
  DocumentBody,
  DocumentBatchBody,
  FacetBody,
  IndexCreateBody,
  ReindexStartBody,
  SEARCH_HTTP_CONTRACTS,
  SearchBody,
} from "../source/http/contracts.ts"
import {SearchController, requestContext} from "../source/controllers/search.controller.ts"
import {SearchMcpServer, SEARCH_MCP_TOOLS} from "../source/mcp/server.ts"
import {SearchGraphQLResolver} from "../source/graphql/resolvers.ts"
import {SEARCH_STUDIO_RESOURCES} from "../source/studio/resources.ts"
import {SEARCH_AGENT_TOOLS} from "../source/agents/tools.ts"
import {planSearchJobs, SEARCH_JOBS, SEARCH_QUEUE_NAMES} from "../source/jobs.ts"
import {resolveSearchConfig} from "../source/config.ts"
import {SEARCH_EVENTS} from "../source/events.ts"
import {clean, makeKernel} from "./helpers.ts"

afterEach(() => clean())

const principal = (id = "user-1") => ({id, attributes: {roles: ["editors"]}}) as any

describe("schema-first contracts and handlers", () => {
  it("validates CQRS command and query payloads", () => {
    expect(C.IndexCreateCommand.validate({name: "products", fields: [{name: "title", type: "text"}]}).success).toBe(true)
    expect(C.IndexCreateCommand.validate({name: "products"}).success).toBe(false)
    expect(C.IndexUpdateCommand.validate({name: "products", fields: []}).success).toBe(true)
    expect(C.IndexDeleteCommand.validate({name: "products"}).success).toBe(true)
    expect(C.DocumentIndexCommand.validate({documentId: "d1", fields: {title: "Hello"}}).success).toBe(true)
    expect(C.DocumentIndexCommand.validate({fields: {}}).success).toBe(false)
    expect(C.DocumentBatchCommand.validate({documents: [{documentId: "d1", fields: {}}]}).success).toBe(true)
    expect(C.DocumentDeleteCommand.validate({documentId: "d1"}).success).toBe(true)
    expect(C.DocumentGetQuery.validate({documentId: "d1"}).success).toBe(true)
    expect(C.SearchQuery.validate({q: "wireless", mode: "full-text", facets: ["category"]}).success).toBe(true)
    expect(C.SearchFacetsQuery.validate({facets: ["category"]}).success).toBe(true)
    expect(C.SearchFacetsQuery.validate({}).success).toBe(false)
    expect(C.SynonymsCreateCommand.validate({index: "products", locale: "en", groups: [["a", "b"]]}).success).toBe(true)
    expect(C.SynonymsUpdateCommand.validate({id: "s1", status: "disabled"}).success).toBe(true)
    expect(C.SynonymsDeleteCommand.validate({id: "s1"}).success).toBe(true)
    expect(C.SynonymsListQuery.validate({index: "products"}).success).toBe(true)
    expect(C.RankingCreateCommand.validate({name: "boost", fieldWeights: {title: 2}}).success).toBe(true)
    expect(C.RankingUpdateCommand.validate({id: "r1", phraseBoost: 1}).success).toBe(true)
    expect(C.RankingDeleteCommand.validate({id: "r1"}).success).toBe(true)
    expect(C.RankingListQuery.validate({}).success).toBe(true)
    expect(C.ReindexStartCommand.validate({index: "products", mode: "full"}).success).toBe(true)
    expect(C.ReindexStartCommand.validate({mode: "full"}).success).toBe(false)
    expect(C.ReindexProcessCommand.validate({jobId: "j1", maxBatches: 2}).success).toBe(true)
    expect(C.ReindexSwitchCommand.validate({jobId: "j1"}).success).toBe(true)
    expect(C.ReindexStatusQuery.validate({jobId: "j1"}).success).toBe(true)
    expect(C.ReindexListQuery.validate({}).success).toBe(true)
    expect(C.HealthQuery.validate({}).success).toBe(true)
  })

  it("validates REST bodies from the same schema-first contracts", async () => {
    expect((await validateContract(IndexCreateBody, {name: "products", fields: [{name: "title", type: "text"}]})).success).toBe(true)
    expect((await validateContract(IndexCreateBody, {name: "products"})).success).toBe(false)
    expect((await validateContract(DocumentBody, {documentId: "d1", fields: {title: "Hello"}})).success).toBe(true)
    expect((await validateContract(DocumentBody, {fields: {}})).success).toBe(false)
    expect((await validateContract(DocumentBatchBody, {documents: []})).success).toBe(true)
    expect((await validateContract(SearchBody, {q: "wireless", mode: "hybrid", filters: [{field: "a", op: "eq", value: 1}]})).success).toBe(true)
    expect((await validateContract(FacetBody, {facets: ["category"]})).success).toBe(true)
    expect((await validateContract(FacetBody, {})).success).toBe(false)
    expect((await validateContract(ReindexStartBody, {index: "products"})).success).toBe(true)
    expect((await validateContract(ReindexStartBody, {})).success).toBe(false)
    for (const contract of Object.values(SEARCH_HTTP_CONTRACTS)) {
      expect(contract.scopes.length).toBeGreaterThan(0)
      expect(contract.path.startsWith("/search")).toBe(true)
    }
  })

  it("registers one handler per CQRS action and delegates through the buses", async () => {
    for (const Handler of [
      IndexCreateHandler, DocumentIndexHandler, SearchQueryHandler,
      ReindexStartHandler, ReindexProcessHandler, ReindexSwitchHandler,
    ]) {
      expect(typeof (new Handler() as any).handle).toBe("function")
    }
    const {kernel} = await makeKernel()
    const created: any = await CommandBus.current.execute(C.IndexCreateCommand, {
      name: "products",
      fields: [
        {name: "title", type: "text", searchable: true},
        {name: "category", type: "keyword", filterable: true, facetable: true},
      ],
      actorId: "bus-user",
    })
    expect(created.name).toBe("products")
    await CommandBus.current.execute(C.DocumentIndexCommand, {
      index: "products",
      documentId: "d1",
      fields: {title: "wireless headphones", category: "audio"},
      actorId: "bus-user",
    })
    const queried: any = await QueryBus.current.execute(C.SearchQuery, {
      index: "products",
      q: "wireless",
      facets: ["category"],
      actorId: "bus-user",
    })
    expect(queried.total).toBe(1)
    expect(queried.facets[0].values[0]).toEqual({value: "audio", count: 1})
    const handled = await new SearchQueryHandler().handle({
      payload: {index: "products", q: "wireless", actorId: "handler-user"},
    })
    expect(handled.total).toBe(1)
    const health: any = await QueryBus.current.execute(C.HealthQuery, {})
    expect(health.status).not.toBe("unhealthy")
    expect(kernel.config.capabilities.length).toBe(7)
  })
})

describe("REST, GraphQL, MCP, Studio and agent surfaces", () => {
  it("exposes public health and guarded controller routes reusing kernel services", async () => {
    const {kernel} = await makeKernel()
    const controller = new SearchController()
    const health = await controller.health() as any
    expect(health.status).toBe("healthy")
    for (const method of [
      "health", "indexes", "createIndex", "getIndex", "updateIndex", "deleteIndex",
      "indexDocument", "batchDocuments", "getDocument", "deleteDocument",
      "query", "facets", "listSynonyms", "createSynonyms", "updateSynonyms", "deleteSynonyms",
      "rankingProfiles", "createRanking", "updateRanking", "deleteRanking",
      "startReindex", "processReindex", "reindexStatus", "listReindex", "switchReindex",
    ]) {
      expect(typeof (SearchController.prototype as any)[method]).toBe("function")
    }
    const req = {headers: {"x-tenant-id": "tenant-1", "x-organization-id": "org-1", "x-roles": "editors,admin"}, state: {requestId: "req-1"}}
    const ctx = requestContext(req, principal("user-1"))
    expect(ctx).toMatchObject({
      actorId: "user-1",
      tenantId: "tenant-1",
      organizationId: "org-1",
      correlationId: "req-1",
      requestId: "req-1",
    })
    // Principal attributes are authoritative; client headers cannot escalate roles.
    expect(ctx.roles).toEqual(["editors"])
    expect(() => controller.createIndex(null, {name: "x", fields: []}, req)).toThrow()
    const created = await controller.createIndex(principal(), {
      name: "products",
      fields: [{name: "title", type: "text", searchable: true}, {name: "category", type: "keyword", filterable: true, facetable: true}],
    }, req) as any
    expect(created.name).toBe("products")
    await controller.indexDocument(principal(), "products", {documentId: "d1", fields: {title: "wireless headphones", category: "audio"}}, req)
    const queried = await controller.query(principal(), {index: "products", q: "wireless", facets: ["category"]}, req) as any
    expect(queried.total).toBe(1)
    const missing = await controller.query(principal(), {index: "missing", q: "x"}, req) as any
    expect(missing.error).toBe(true)
    expect(missing.code).toBe("SEARCH_INDEX_NOT_FOUND")
    expect(missing.statusCode).toBe(404)
    expect(missing.docsUrl).toContain("docs/errors.md")
    const audit = await kernel.audit.list({actorId: "user-1"})
    expect(audit.length).toBeGreaterThan(0)
  })

  it("delegates GraphQL fields to the same kernel services with guards", async () => {
    const {kernel} = await makeKernel()
    await kernel.indexes.create({
      name: "products",
      fields: [{name: "title", type: "text", searchable: true}, {name: "category", type: "keyword", filterable: true}],
    })
    const resolver = new SearchGraphQLResolver()
    const context = {req: {headers: {}}}
    await resolver.indexDocument(principal(), "d1", {title: "wireless headphones", category: "audio"}, "products", "user-1", undefined, ["editors", "user-1"], context)
    const result: any = await resolver.query(principal(), "products", "wireless", undefined, undefined, undefined, undefined, undefined, undefined, undefined, context)
    expect(result.total).toBe(1)
    expect(result.hits[0].documentId).toBe("d1")
    const indexes: any = await resolver.indexes(principal(), context)
    expect(indexes.map((index: any) => index.name)).toContain("products")
    expect((await resolver.index(principal(), "products", context)).name).toBe("products")
    expect((await resolver.document(principal(), "products", "d1", context)).documentId).toBe("d1")
    const job: any = await resolver.startReindex(principal(), "products", "full", undefined, context)
    await resolver.processReindex(principal(), job.id, undefined, context)
    const switched: any = await resolver.switchReindex(principal(), job.id, context)
    expect(switched.targetIndex.version).toBe(2)
    expect((await resolver.reindexJob(principal(), job.id, context)).status).toBe("completed")
    expect(() => resolver.indexes(null, context)).toThrow(expect.objectContaining({code: "SEARCH_PERMISSION_DENIED"}))
  })

  it("declares MCP tools with scopes and delegates to the kernel", async () => {
    expect(SEARCH_MCP_TOOLS.map(tool => `${tool.name}:${tool.scope}`)).toEqual([
      "search.query:search:query",
      "search.index:search:index",
      "search.reindex:search:reindex",
      "search.status:search:read",
    ])
    const {kernel} = await makeKernel()
    await kernel.indexes.create({
      name: "products",
      fields: [{name: "title", type: "text", searchable: true}, {name: "category", type: "keyword", filterable: true, facetable: true}],
    })
    const server = new SearchMcpServer()
    const indexed: any = await server.index("d1", {title: "wireless headphones", category: "audio"}, "products", undefined, undefined, undefined, "agent-1", undefined, "corr-mcp")
    expect(indexed.documentId).toBe("d1")
    const queried: any = await server.query("wireless", "products", undefined, undefined, ["category"], undefined, undefined, undefined, undefined, "agent-1", undefined, "corr-mcp")
    expect(queried.total).toBe(1)
    expect(queried.facets[0].field).toBe("category")
    const status: any = await server.status("products", undefined, "agent-1")
    expect(status.index.name).toBe("products")
    expect(Array.isArray(status.reindexJobs)).toBe(true)
    expect(status.metrics).toBeTruthy()
    const reindexed: any = await server.reindex("products", undefined, "full", undefined, "agent-1")
    expect(reindexed.switched).toBe(true)
    expect(reindexed.targetIndex.version).toBe(2)
    const statusAfter: any = await server.status(undefined, reindexed.job.id, "agent-1")
    expect(statusAfter.status).toBe("completed")
    const health: any = await server.status()
    expect(health.status).toBe("healthy")
  })

  it("exposes Studio resources and agent tools generated from contracts", async () => {
    expect(SEARCH_STUDIO_RESOURCES.map(resource => resource.id)).toEqual([
      "search-indexes", "search-documents", "search-query", "search-synonyms",
      "search-ranking", "search-reindex", "search-health",
    ])
    for (const resource of SEARCH_STUDIO_RESOURCES) {
      expect(resource.capability).toBeTruthy()
      expect((resource as any).list || (resource as any).detail || (resource as any).actions.length > 0).toBeTruthy()
      for (const action of resource.actions) expect(typeof (action as any).name).toBe("string")
    }
    expect(SEARCH_AGENT_TOOLS.map(tool => tool.name)).toEqual([
      "search.query", "search.index", "search.reindex", "search.status",
    ])
    expect(SEARCH_AGENT_TOOLS.find(tool => tool.name === "search.query")?.scopes).toContain("search:query")
    const {kernel} = await makeKernel()
    await kernel.indexes.create({
      name: "products",
      fields: [{name: "title", type: "text", searchable: true}],
    })
    await kernel.documents.index("products", {documentId: "d1", fields: {title: "wireless"}})
    const queryTool = SEARCH_AGENT_TOOLS.find(tool => tool.name === "search.query")!
    const result: any = await (queryTool.execute as any)({index: "products", q: "wireless"}, {})
    expect(result.total).toBe(1)
  })
})

describe("jobs planning and lifecycle events", () => {
  it("plans jobs filtered by capability with dedupe keys, retry and DLQ", () => {
    const foundation = planSearchJobs(resolveSearchConfig({capabilities: ["foundation", "full-text"]}))
    expect(foundation.jobs.map(job => job.name)).toEqual(["search.index.optimize", "search.index.cleanup"])
    expect(foundation.jobs.every(job => job.deduplicationKey && job.retry.attempts >= 1 && job.dlq)).toBe(true)
    expect(foundation.queues).toEqual(["search-maintenance"])
    expect(foundation.outbox).toBe(false)

    const synonyms = planSearchJobs(resolveSearchConfig({capabilities: ["foundation", "full-text", "synonyms"]}))
    expect(synonyms.jobs.map(job => job.name)).toContain("search.synonyms.refresh")

    const reindex = planSearchJobs(resolveSearchConfig({capabilities: ["foundation", "full-text", "reindex"]}))
    expect(reindex.jobs.map(job => job.name)).toContain("search.reindex.process")
    expect(reindex.jobs.map(job => job.name)).toContain("search.reindex.recover")
    expect(reindex.queues).toContain("search-reindex")
    expect(reindex.outbox).toBe(true)
    expect(SEARCH_JOBS.every(job => job.description.length > 0 && job.timeoutMs > 0)).toBe(true)
    expect(SEARCH_QUEUE_NAMES).toEqual(["search-reindex", "search-maintenance"])

    expect(Object.values(SEARCH_EVENTS).map(event => event.name)).toEqual(expect.arrayContaining([
      "search.installation.completed", "search.started", "search.index.created",
      "search.document.indexed", "search.document.deleted", "search.query.executed",
      "search.synonyms.updated", "search.reindex.started", "search.reindex.completed",
      "search.reindex.switched", "search.reindex.failed", "search.ranking.profile.updated",
      "search.audit.recorded",
    ]))
  })
})
