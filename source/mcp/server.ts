import "reflect-metadata"
import {Hookable, McpArg, McpServer, McpTool} from "raiton/framework"
import {SearchRuntime} from "../kernel.ts"
import type {DocumentInput, QueryRequest, SearchOperationContext, SearchMode} from "../types.ts"

function search() {
  return SearchRuntime.require()
}

function ctxOf(actorId?: string, tenantId?: string, correlationId?: string, organizationId?: string): SearchOperationContext {
  return {
    actorId: actorId ?? null,
    tenantId: tenantId ?? null,
    correlationId: correlationId ?? null,
    organizationId: organizationId ?? null,
  }
}

/**
 * MCP surface of @raiton/search. Tools declare scopes and delegate to the same
 * kernel services as REST, GraphQL and CLI: authorization and tenant resolution
 * are never reimplemented here.
 */
@Hookable()
@McpServer({
  name: "search",
  version: "0.1.0-beta.2",
  path: "/__raiton/mcp/search",
  description: "Recherche produit : plein texte, hybride, vecteurs, facettes, synonymes et réindexation.",
  exposeDestructive: false,
  rateLimitPerMinute: 120,
})
export class SearchMcpServer {
  @McpTool({
    name: "search.query",
    description: "Interroger un index avec filtres, facettes et highlighting.",
    scopes: ["search:query"],
    annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true},
  })
  query(
    @McpArg({name: "q", description: "Requête textuelle", required: false}) q?: string,
    @McpArg({name: "index", description: "Nom de l'index", required: false}) index?: string,
    @McpArg({name: "mode", description: "full-text, hybrid ou vector", required: false}) mode?: string,
    @McpArg({name: "filters", description: "Filtres structurés", required: false}) filters?: any[],
    @McpArg({name: "facets", description: "Champs de facettes", required: false}) facets?: string[],
    @McpArg({name: "limit", description: "Taille de page", required: false}) limit?: number,
    @McpArg({name: "offset", description: "Décalage", required: false}) offset?: number,
    @McpArg({name: "browse", description: "Autorise une requête vide", required: false}) browse?: boolean,
    @McpArg({name: "rankingProfile", description: "Profil de classement", required: false}) rankingProfile?: string,
    @McpArg({name: "actorId", description: "Acteur", required: false}) actorId?: string,
    @McpArg({name: "tenantId", description: "Tenant", required: false}) tenantId?: string,
    @McpArg({name: "correlationId", description: "Corrélation", required: false}) correlationId?: string,
    @McpArg({name: "organizationId", description: "Organisation", required: false}) organizationId?: string,
  ) {
    const request: QueryRequest = {
      index,
      q,
      mode: mode as SearchMode | undefined,
      filters,
      facets,
      limit: limit === undefined || limit === null ? undefined : Number(limit),
      offset: offset === undefined || offset === null ? undefined : Number(offset),
      browse,
      rankingProfile,
    }
    return search().search.query(request, ctxOf(actorId, tenantId, correlationId, organizationId))
  }

  @McpTool({
    name: "search.index",
    description: "Indexer ou mettre à jour un document.",
    scopes: ["search:index"],
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true},
  })
  index(
    @McpArg("documentId", "Identifiant du document") documentId: string,
    @McpArg("fields", "Champs du document") fields: Record<string, unknown>,
    @McpArg({name: "index", description: "Nom de l'index", required: false}) index?: string,
    @McpArg({name: "ownerId", description: "Propriétaire", required: false}) ownerId?: string,
    @McpArg({name: "organizationId", description: "Organisation", required: false}) organizationId?: string,
    @McpArg({name: "acl", description: "Principaux autorisés", required: false}) acl?: string[],
    @McpArg({name: "actorId", description: "Acteur", required: false}) actorId?: string,
    @McpArg({name: "tenantId", description: "Tenant", required: false}) tenantId?: string,
    @McpArg({name: "correlationId", description: "Corrélation", required: false}) correlationId?: string,
  ) {
    const input: DocumentInput = {documentId, fields, ownerId, organizationId, acl}
    return search().documents.index(index, input, ctxOf(actorId, tenantId, correlationId, organizationId))
  }

  @McpTool({
    name: "search.reindex",
    description: "Lancer, reprendre et basculer une réindexation sans downtime.",
    scopes: ["search:reindex"],
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false},
  })
  async reindex(
    @McpArg({name: "index", description: "Nom de l'index", required: false}) index?: string,
    @McpArg({name: "jobId", description: "Tâche existante à reprendre", required: false}) jobId?: string,
    @McpArg({name: "mode", description: "full ou incremental", required: false}) mode?: string,
    @McpArg({name: "targetFields", description: "Nouveau schéma cible", required: false}) targetFields?: any[],
    @McpArg({name: "actorId", description: "Acteur", required: false}) actorId?: string,
    @McpArg({name: "tenantId", description: "Tenant", required: false}) tenantId?: string,
    @McpArg({name: "correlationId", description: "Corrélation", required: false}) correlationId?: string,
  ) {
    const kernel = search()
    const ctx = ctxOf(actorId, tenantId, correlationId)
    let job = jobId
      ? await kernel.reindex.status(jobId, ctx)
      : await kernel.reindex.start({
          index: String(index ?? ""),
          mode: (mode as any) ?? "full",
          targetFields,
        }, ctx)
    if (job.status !== "completed") {
      job = await kernel.reindex.process(job.id, {}, ctx)
    }
    if (job.status === "completed") {
      const switched = await kernel.reindex.switch(job.id, ctx)
      return {job: switched.job, targetIndex: switched.targetIndex, switched: true}
    }
    return job
  }

  @McpTool({
    name: "search.status",
    description: "Consulter l'état d'un index et d'une réindexation.",
    scopes: ["search:read"],
    annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true},
  })
  async status(
    @McpArg({name: "index", description: "Nom de l'index", required: false}) index?: string,
    @McpArg({name: "jobId", description: "Tâche de réindexation", required: false}) jobId?: string,
    @McpArg({name: "actorId", description: "Acteur", required: false}) actorId?: string,
    @McpArg({name: "tenantId", description: "Tenant", required: false}) tenantId?: string,
    @McpArg({name: "correlationId", description: "Corrélation", required: false}) correlationId?: string,
  ) {
    const kernel = search()
    const ctx = ctxOf(actorId, tenantId, correlationId)
    if (jobId) return kernel.reindex.status(jobId, ctx)
    if (index) {
      const resolved = await kernel.indexes.get(index, ctx)
      const jobs = kernel.config.capabilities.includes("reindex")
        ? await kernel.reindex.list(ctx, resolved.name)
        : []
      return {
        index: resolved,
        metrics: kernel.metrics.forIndex(resolved.name),
        reindexJobs: jobs,
      }
    }
    return kernel.health()
  }
}

export const SEARCH_MCP_TOOLS = [
  {name: "search.query", scope: "search:query"},
  {name: "search.index", scope: "search:index"},
  {name: "search.reindex", scope: "search:reindex"},
  {name: "search.status", scope: "search:read"},
] as const
