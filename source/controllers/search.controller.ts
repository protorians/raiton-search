import {Authenticate, CurrentUser, Public, Scopes} from "raiton/auth"
import {Body, Controllable, Delete, Get, HealthCheck, Hookable, Param, Post, Put, Req} from "raiton/framework"
import {Input, Output} from "raiton/contracts"
import type {AuthPrincipal} from "raiton/types"
import {SearchRuntime} from "../kernel.ts"
import {searchHealth} from "../plugin.ts"
import {isSearchError, SEARCH_ERRORS, SearchError} from "../errors.ts"
import type {SearchOperationContext} from "../types.ts"
import {
  DocumentBatchBody,
  DocumentBody,
  FacetBody,
  IndexCreateBody,
  IndexUpdateBody,
  RankingBody,
  RankingUpdateBody,
  ReindexProcessBody,
  ReindexStartBody,
  SearchBody,
  SynonymsBody,
  SynonymsUpdateBody,
  View,
} from "../http/contracts.ts"

function search() {
  return SearchRuntime.require()
}

export async function run<T>(work: () => Promise<T> | T): Promise<T | Record<string, unknown>> {
  try {
    return await work()
  } catch (error) {
    if (isSearchError(error)) {
      return {
        error: true,
        code: error.code,
        status: error.status,
        statusCode: error.status,
        message: error.message,
        ...(Object.keys(error.details).length ? {details: error.details} : {}),
        docsUrl: error.docsUrl,
      }
    }
    throw error
  }
}

function header(req: any, name: string): string | undefined {
  const headers = req?.headers
  if (!headers) return undefined
  if (typeof headers.get === "function") return headers.get(name) ?? undefined
  return headers[name] ?? headers[name.toLowerCase()] ?? undefined
}

function headerList(req: any, name: string): string[] {
  const value = header(req, name)
  if (!value) return []
  return String(value).split(",").map(entry => entry.trim()).filter(Boolean)
}

export function requestContext(req: any, principal: AuthPrincipal | null = null): SearchOperationContext {
  const attributes = (principal?.attributes ?? {}) as Record<string, any>
  const tenantHeader = header(req, "x-tenant-id")
  const principalTenant = attributes.tenantId ?? attributes.organizationId ?? null
  const organizationId = header(req, "x-organization-id") ?? attributes.organizationId ?? null
  const roles = Array.isArray(attributes.roles)
    ? attributes.roles.map(String)
    : Array.isArray((principal as any)?.roles)
      ? (principal as any).roles.map(String)
      : headerList(req, "x-roles")
  const principals = headerList(req, "x-principals")
  return {
    actorId: principal?.id ?? null,
    tenantId: tenantHeader ?? principalTenant ?? null,
    organizationId,
    roles,
    principals,
    scopes: Array.isArray((principal as any)?.scopes) ? (principal as any).scopes : undefined,
    correlationId: req?.state?.requestId ?? header(req, "x-correlation-id") ?? null,
    requestId: req?.state?.requestId ?? null,
    ip: req?.ip ?? header(req, "x-forwarded-for") ?? null,
  }
}

export function unauthorized(): never {
  throw Object.assign(
    new SearchError(SEARCH_ERRORS.PERMISSION_DENIED, {reason: "unauthenticated"}),
    {status: 401},
  )
}

function principalOrFail(principal: AuthPrincipal | null): AuthPrincipal {
  if (!principal) unauthorized()
  return principal!
}

@Hookable()
@Controllable("/search")
export class SearchController {
  @Get("/health")
  @Public()
  @HealthCheck({summary: "Santé de @raiton/search"})
  @Output(View)
  health() {
    return run(() => searchHealth())
  }

  @Get("/indexes")
  @Authenticate("jwt")
  @Scopes("search:read")
  @Output(View)
  indexes(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().indexes.list(requestContext(req, principal)))
  }

  @Post("/indexes")
  @Authenticate("jwt")
  @Scopes("search:index")
  @Input(IndexCreateBody)
  @Output(View)
  createIndex(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().indexes.create({
      name: body.name,
      fields: body.fields,
      analyzer: body.analyzer,
      description: body.description,
    }, requestContext(req, principal)))
  }

  @Get("/indexes/:name")
  @Authenticate("jwt")
  @Scopes("search:read")
  @Output(View)
  getIndex(@CurrentUser() principal: AuthPrincipal | null, @Param("name") name: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().indexes.get(name, requestContext(req, principal)))
  }

  @Put("/indexes/:name")
  @Authenticate("jwt")
  @Scopes("search:index")
  @Input(IndexUpdateBody)
  @Output(View)
  updateIndex(@CurrentUser() principal: AuthPrincipal | null, @Param("name") name: string, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().indexes.update(name, {
      fields: body.fields,
      analyzer: body.analyzer,
      description: body.description,
    }, requestContext(req, principal)))
  }

  @Delete("/indexes/:name")
  @Authenticate("jwt")
  @Scopes("search:index")
  @Output(View)
  deleteIndex(@CurrentUser() principal: AuthPrincipal | null, @Param("name") name: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().indexes.delete(name, requestContext(req, principal)))
  }

  @Post("/indexes/:name/documents")
  @Authenticate("jwt")
  @Scopes("search:index")
  @Input(DocumentBody)
  @Output(View)
  indexDocument(@CurrentUser() principal: AuthPrincipal | null, @Param("name") name: string, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().documents.index(name, {
      documentId: body.documentId,
      fields: body.fields,
      ownerId: body.ownerId,
      organizationId: body.organizationId,
      acl: body.acl,
      principals: body.principals,
    }, requestContext(req, principal)))
  }

  @Post("/indexes/:name/documents/batch")
  @Authenticate("jwt")
  @Scopes("search:index")
  @Input(DocumentBatchBody)
  @Output(View)
  batchDocuments(@CurrentUser() principal: AuthPrincipal | null, @Param("name") name: string, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().documents.batch(name, body.documents, requestContext(req, principal)))
  }

  @Get("/indexes/:name/documents/:documentId")
  @Authenticate("jwt")
  @Scopes("search:read")
  @Output(View)
  getDocument(@CurrentUser() principal: AuthPrincipal | null, @Param("name") name: string, @Param("documentId") documentId: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().documents.get(name, documentId, requestContext(req, principal)))
  }

  @Delete("/indexes/:name/documents/:documentId")
  @Authenticate("jwt")
  @Scopes("search:index")
  @Output(View)
  deleteDocument(@CurrentUser() principal: AuthPrincipal | null, @Param("name") name: string, @Param("documentId") documentId: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().documents.delete(name, documentId, requestContext(req, principal)))
  }

  @Post("/query")
  @Authenticate("jwt")
  @Scopes("search:query")
  @Input(SearchBody)
  @Output(View)
  query(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().search.query({
      index: body.index,
      q: body.q,
      mode: body.mode,
      filters: body.filters,
      facets: body.facets,
      facetRanges: body.facetRanges,
      limit: body.limit,
      offset: body.offset,
      browse: body.browse,
      locale: body.locale,
      rankingProfile: body.rankingProfile,
      vector: body.vector,
      highlight: body.highlight,
    }, requestContext(req, principal)))
  }

  @Post("/facets")
  @Authenticate("jwt")
  @Scopes("search:query")
  @Input(FacetBody)
  @Output(View)
  facets(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().search.facets({
      index: body.index,
      q: body.q,
      mode: body.mode,
      filters: body.filters,
      facets: body.facets,
      facetRanges: body.facetRanges,
      browse: body.browse,
      locale: body.locale,
      rankingProfile: body.rankingProfile,
    }, requestContext(req, principal)))
  }

  @Get("/indexes/:name/synonyms")
  @Authenticate("jwt")
  @Scopes("search:read")
  @Output(View)
  listSynonyms(@CurrentUser() principal: AuthPrincipal | null, @Param("name") name: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().synonyms.list(name, undefined, requestContext(req, principal)))
  }

  @Post("/indexes/:name/synonyms")
  @Authenticate("jwt")
  @Scopes("search:synonyms")
  @Input(SynonymsBody)
  @Output(View)
  createSynonyms(@CurrentUser() principal: AuthPrincipal | null, @Param("name") name: string, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().synonyms.create({
      index: name,
      indexName: name,
      locale: body.locale,
      groups: body.groups,
      terms: body.terms,
      status: body.status,
    }, requestContext(req, principal)))
  }

  @Put("/synonyms/:id")
  @Authenticate("jwt")
  @Scopes("search:synonyms")
  @Input(SynonymsUpdateBody)
  @Output(View)
  updateSynonyms(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().synonyms.update(id, {
      locale: body.locale,
      groups: body.groups,
      terms: body.terms,
      status: body.status,
    }, requestContext(req, principal)))
  }

  @Delete("/synonyms/:id")
  @Authenticate("jwt")
  @Scopes("search:synonyms")
  @Output(View)
  deleteSynonyms(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().synonyms.delete(id, requestContext(req, principal)))
  }

  @Get("/ranking-profiles")
  @Authenticate("jwt")
  @Scopes("search:read")
  @Output(View)
  rankingProfiles(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().rankings.list(requestContext(req, principal)))
  }

  @Post("/ranking-profiles")
  @Authenticate("jwt")
  @Scopes("search:ranking")
  @Input(RankingBody)
  @Output(View)
  createRanking(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().rankings.create({
      name: body.name,
      indexName: body.indexName,
      fieldWeights: body.fieldWeights,
      boostRules: body.boostRules,
      phraseBoost: body.phraseBoost,
      textWeight: body.textWeight,
      vectorWeight: body.vectorWeight,
    }, requestContext(req, principal)))
  }

  @Put("/ranking-profiles/:id")
  @Authenticate("jwt")
  @Scopes("search:ranking")
  @Input(RankingUpdateBody)
  @Output(View)
  updateRanking(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().rankings.update(id, {
      name: body.name,
      indexName: body.indexName,
      fieldWeights: body.fieldWeights,
      boostRules: body.boostRules,
      phraseBoost: body.phraseBoost,
      textWeight: body.textWeight,
      vectorWeight: body.vectorWeight,
    }, requestContext(req, principal)))
  }

  @Delete("/ranking-profiles/:id")
  @Authenticate("jwt")
  @Scopes("search:ranking")
  @Output(View)
  deleteRanking(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().rankings.delete(id, requestContext(req, principal)))
  }

  @Post("/reindex")
  @Authenticate("jwt")
  @Scopes("search:reindex")
  @Input(ReindexStartBody)
  @Output(View)
  startReindex(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().reindex.start({
      index: body.index,
      mode: body.mode,
      since: body.since,
      targetFields: body.targetFields,
      targetAnalyzer: body.targetAnalyzer,
      batchSize: body.batchSize,
    }, requestContext(req, principal)))
  }

  @Post("/reindex/:jobId/process")
  @Authenticate("jwt")
  @Scopes("search:reindex")
  @Input(ReindexProcessBody)
  @Output(View)
  processReindex(@CurrentUser() principal: AuthPrincipal | null, @Param("jobId") jobId: string, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().reindex.process(jobId, {maxBatches: body?.maxBatches}, requestContext(req, principal)))
  }

  @Get("/reindex/:jobId")
  @Authenticate("jwt")
  @Scopes("search:read")
  @Output(View)
  reindexStatus(@CurrentUser() principal: AuthPrincipal | null, @Param("jobId") jobId: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().reindex.status(jobId, requestContext(req, principal)))
  }

  @Get("/reindex")
  @Authenticate("jwt")
  @Scopes("search:read")
  @Output(View)
  listReindex(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().reindex.list(requestContext(req, principal), req?.query?.index))
  }

  @Post("/reindex/:jobId/switch")
  @Authenticate("jwt")
  @Scopes("search:reindex")
  @Output(View)
  switchReindex(@CurrentUser() principal: AuthPrincipal | null, @Param("jobId") jobId: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => search().reindex.switch(jobId, requestContext(req, principal)))
  }
}
