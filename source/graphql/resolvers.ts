import "reflect-metadata"
import {Arg, GqlContext, GqlCurrentUser, Mutation, Query, Resolver} from "raiton/graphql"
import {Authenticate} from "raiton/auth"
import {t} from "raiton/contracts"
import type {AuthPrincipal} from "raiton/types"
import {Hookable} from "raiton/framework"
import {SEARCH_ERRORS, SearchError} from "../errors.ts"
import {SearchRuntime} from "../kernel.ts"
import {requestContext} from "../controllers/search.controller.ts"
import type {DocumentInput, QueryRequest, SearchMode} from "../types.ts"

function search() {
  return SearchRuntime.require()
}

function principalId(principal: AuthPrincipal | null): string {
  if (!principal) {
    throw Object.assign(new SearchError(SEARCH_ERRORS.PERMISSION_DENIED, {reason: "unauthenticated"}), {
      status: 401,
    })
  }
  return principal.id
}

/** Optional GraphQL surface; every field delegates to the same kernel services. */
@Hookable()
@Resolver("SearchQuery")
@Authenticate("jwt")
export class SearchGraphQLResolver {
  @Query("search", {result: t.any(), scopes: ["search:query"]})
  query(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("index", t.optional(t.string())) index: string | undefined,
    @Arg("q", t.optional(t.string())) q: string | undefined,
    @Arg("mode", t.optional(t.string())) mode: string | undefined,
    @Arg("filters", t.optional(t.any())) filters: unknown,
    @Arg("facets", t.optional(t.array(t.string()))) facets: string[] | undefined,
    @Arg("limit", t.optional(t.number())) limit: number | undefined,
    @Arg("offset", t.optional(t.number())) offset: number | undefined,
    @Arg("browse", t.optional(t.boolean())) browse: boolean | undefined,
    @Arg("rankingProfile", t.optional(t.string())) rankingProfile: string | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    const request: QueryRequest = {
      index,
      q,
      mode: mode as SearchMode | undefined,
      filters: filters as any,
      facets,
      limit,
      offset,
      browse,
      rankingProfile,
    }
    return search().search.query(request, requestContext(context, principal))
  }

  @Query("searchIndexes", {result: t.array(t.any()), scopes: ["search:read"]})
  indexes(@GqlCurrentUser() principal: AuthPrincipal | null, @GqlContext() context: any) {
    principalId(principal)
    return search().indexes.list(requestContext(context, principal))
  }

  @Query("searchIndex", {result: t.any(), scopes: ["search:read"]})
  index(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("name", t.string()) name: string,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return search().indexes.get(name, requestContext(context, principal))
  }

  @Query("searchDocument", {result: t.any(), scopes: ["search:read"]})
  document(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("index", t.optional(t.string())) index: string | undefined,
    @Arg("documentId", t.string()) documentId: string,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return search().documents.get(index, documentId, requestContext(context, principal))
  }

  @Query("searchReindexJob", {result: t.any(), scopes: ["search:read"]})
  reindexJob(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("jobId", t.string()) jobId: string,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return search().reindex.status(jobId, requestContext(context, principal))
  }

  @Mutation("searchIndexDocument", {result: t.any(), scopes: ["search:index"]})
  indexDocument(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("documentId", t.string()) documentId: string,
    @Arg("fields", t.any()) fields: Record<string, unknown>,
    @Arg("index", t.optional(t.string())) label: string | undefined,
    @Arg("ownerId", t.optional(t.string())) ownerId: string | undefined,
    @Arg("organizationId", t.optional(t.string())) organizationId: string | undefined,
    @Arg("acl", t.optional(t.array(t.string()))) acl: string[] | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    const input: DocumentInput = {documentId, fields, ownerId, organizationId, acl}
    return search().documents.index(label, input, requestContext(context, principal))
  }

  @Mutation("searchDeleteDocument", {result: t.any(), scopes: ["search:index"]})
  deleteDocument(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("documentId", t.string()) documentId: string,
    @Arg("index", t.optional(t.string())) label: string | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return search().documents.delete(label, documentId, requestContext(context, principal))
  }

  @Mutation("searchStartReindex", {result: t.any(), scopes: ["search:reindex"]})
  startReindex(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("index", t.string()) index: string,
    @Arg("mode", t.optional(t.string())) mode: string | undefined,
    @Arg("targetFields", t.optional(t.any())) targetFields: unknown,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return search().reindex.start({
      index,
      mode: mode as any,
      targetFields: targetFields as any,
    }, requestContext(context, principal))
  }

  @Mutation("searchProcessReindex", {result: t.any(), scopes: ["search:reindex"]})
  processReindex(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("jobId", t.string()) jobId: string,
    @Arg("maxBatches", t.optional(t.number())) maxBatches: number | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return search().reindex.process(jobId, {maxBatches}, requestContext(context, principal))
  }

  @Mutation("searchSwitchReindex", {result: t.any(), scopes: ["search:reindex"]})
  switchReindex(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("jobId", t.string()) jobId: string,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return search().reindex.switch(jobId, requestContext(context, principal))
  }
}
