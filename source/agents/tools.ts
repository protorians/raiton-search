import {defineTool} from "raiton/framework"
import {SearchRuntime} from "../kernel.ts"
import type {DocumentInput, QueryRequest, SearchMode} from "../types.ts"

function search() {
  return SearchRuntime.require()
}

/** Agent tools exposed when @raiton/agents or @raiton/ai is active. */
export const searchQueryTool = defineTool({
  name: "search.query",
  description: "Interroge un index @raiton/search avec filtres, facettes et highlighting.",
  scopes: ["search:query"],
  inputSchema: {
    type: "object",
    properties: {
      index: {type: "string"},
      q: {type: "string"},
      mode: {type: "string"},
      filters: {type: "array"},
      facets: {type: "array", items: {type: "string"}},
      limit: {type: "number"},
      offset: {type: "number"},
      browse: {type: "boolean"},
      rankingProfile: {type: "string"},
      tenantId: {type: "string"},
      actorId: {type: "string"},
    },
  },
  async execute(input) {
    const request: QueryRequest = {
      index: input.index as string | undefined,
      q: input.q as string | undefined,
      mode: input.mode as SearchMode | undefined,
      filters: input.filters as any,
      facets: input.facets as string[] | undefined,
      limit: input.limit as number | undefined,
      offset: input.offset as number | undefined,
      browse: input.browse as boolean | undefined,
      rankingProfile: input.rankingProfile as string | undefined,
    }
    return search().search.query(request, {
      actorId: (input.actorId as string | undefined) ?? "agent",
      tenantId: (input.tenantId as string | undefined) ?? null,
    })
  },
})

export const searchIndexTool = defineTool({
  name: "search.index",
  description: "Indexe ou met à jour un document dans un index @raiton/search.",
  scopes: ["search:index"],
  destructive: false,
  inputSchema: {
    type: "object",
    required: ["documentId", "fields"],
    properties: {
      index: {type: "string"},
      documentId: {type: "string"},
      fields: {type: "object"},
      ownerId: {type: "string"},
      organizationId: {type: "string"},
      acl: {type: "array", items: {type: "string"}},
      tenantId: {type: "string"},
    },
  },
  async execute(input) {
    const document: DocumentInput = {
      documentId: String(input.documentId),
      fields: (input.fields ?? {}) as Record<string, unknown>,
      ownerId: input.ownerId as string | undefined,
      organizationId: input.organizationId as string | undefined,
      acl: input.acl as string[] | undefined,
    }
    return search().documents.index(input.index as string | undefined, document, {
      actorId: "agent",
      tenantId: (input.tenantId as string | undefined) ?? null,
    })
  },
})

export const searchReindexTool = defineTool({
  name: "search.reindex",
  description: "Lance et bascule une réindexation complète ou incrémentale.",
  scopes: ["search:reindex"],
  destructive: false,
  inputSchema: {
    type: "object",
    properties: {
      index: {type: "string"},
      jobId: {type: "string"},
      mode: {type: "string"},
      targetFields: {type: "array"},
      tenantId: {type: "string"},
    },
  },
  async execute(input) {
    const kernel = search()
    const ctx = {actorId: "agent", tenantId: (input.tenantId as string | undefined) ?? null}
    let job = input.jobId
      ? await kernel.reindex.status(String(input.jobId), ctx)
      : await kernel.reindex.start({
          index: String(input.index ?? ""),
          mode: (input.mode as any) ?? "full",
          targetFields: input.targetFields as any,
        }, ctx)
    if (job.status !== "completed") job = await kernel.reindex.process(job.id, {}, ctx)
    if (job.status === "completed") return kernel.reindex.switch(job.id, ctx)
    return job
  },
})

export const searchStatusTool = defineTool({
  name: "search.status",
  description: "Consulte la santé, un index ou une réindexation @raiton/search.",
  scopes: ["search:read"],
  inputSchema: {
    type: "object",
    properties: {
      index: {type: "string"},
      jobId: {type: "string"},
      tenantId: {type: "string"},
    },
  },
  async execute(input) {
    const kernel = search()
    const ctx = {actorId: "agent", tenantId: (input.tenantId as string | undefined) ?? null}
    if (input.jobId) return kernel.reindex.status(String(input.jobId), ctx)
    if (input.index) return kernel.indexes.get(String(input.index), ctx)
    return kernel.health()
  },
})

export const SEARCH_AGENT_TOOLS = [
  searchQueryTool,
  searchIndexTool,
  searchReindexTool,
  searchStatusTool,
] as const
