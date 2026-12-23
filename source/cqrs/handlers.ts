import "reflect-metadata"
import {CommandHandler, QueryHandler} from "raiton/cqrs"
import {Hookable} from "raiton/framework"
import {SearchRuntime} from "../kernel.ts"
import type {
  DocumentInput,
  QueryRequest,
  RankingProfileInput,
  RankingProfileUpdateInput,
  ReindexMode,
  ReindexStartInput,
  SearchOperationContext,
  SynonymInput,
  SynonymsUpdateInput,
} from "../types.ts"
import * as C from "./contracts.ts"

function kernel() {
  return SearchRuntime.require()
}

function ctxOf(payload: Record<string, any>): SearchOperationContext {
  return {
    actorId: payload.actorId ?? null,
    tenantId: payload.tenantId ?? null,
    organizationId: payload.organizationId ?? null,
    roles: payload.roles ?? [],
    correlationId: payload.correlationId ?? null,
  }
}

@Hookable()
@CommandHandler(C.IndexCreateCommand)
export class IndexCreateHandler {
  async handle(message: any) {
    return kernel().indexes.create({
      name: message.payload.name,
      fields: message.payload.fields,
      analyzer: message.payload.analyzer,
      description: message.payload.description,
    }, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.IndexUpdateCommand)
export class IndexUpdateHandler {
  async handle(message: any) {
    return kernel().indexes.update(message.payload.name, {
      fields: message.payload.fields,
      analyzer: message.payload.analyzer,
      description: message.payload.description,
    }, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.IndexDeleteCommand)
export class IndexDeleteHandler {
  async handle(message: any) {
    return kernel().indexes.delete(message.payload.name, ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.IndexListQuery)
export class IndexListHandler {
  async handle(message: any) {
    return kernel().indexes.list(ctxOf(message.payload), {
      includeArchived: message.payload.includeArchived,
    })
  }
}

@Hookable()
@QueryHandler(C.IndexGetQuery)
export class IndexGetHandler {
  async handle(message: any) {
    return kernel().indexes.get(message.payload.name, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.DocumentIndexCommand)
export class DocumentIndexHandler {
  async handle(message: any) {
    const input: DocumentInput = {
      documentId: message.payload.documentId,
      fields: message.payload.fields,
      ownerId: message.payload.ownerId,
      organizationId: message.payload.organizationId,
      acl: message.payload.acl,
      principals: message.payload.principals,
    }
    return kernel().documents.index(message.payload.index, input, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.DocumentBatchCommand)
export class DocumentBatchHandler {
  async handle(message: any) {
    return kernel().documents.batch(
      message.payload.index,
      message.payload.documents as DocumentInput[],
      ctxOf(message.payload),
    )
  }
}

@Hookable()
@CommandHandler(C.DocumentDeleteCommand)
export class DocumentDeleteHandler {
  async handle(message: any) {
    return kernel().documents.delete(message.payload.index, message.payload.documentId, ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.DocumentGetQuery)
export class DocumentGetHandler {
  async handle(message: any) {
    return kernel().documents.get(message.payload.index, message.payload.documentId, ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.SearchQuery)
export class SearchQueryHandler {
  async handle(message: any) {
    const payload = message.payload
    const request: QueryRequest = {
      index: payload.index,
      q: payload.q,
      mode: payload.mode,
      filters: payload.filters,
      facets: payload.facets,
      facetRanges: payload.facetRanges,
      limit: payload.limit,
      offset: payload.offset,
      browse: payload.browse,
      locale: payload.locale,
      rankingProfile: payload.rankingProfile,
      vector: payload.vector,
      highlight: payload.highlight,
      tenantId: payload.tenantId,
    }
    return kernel().search.query(request, ctxOf(payload))
  }
}

@Hookable()
@QueryHandler(C.SearchFacetsQuery)
export class SearchFacetsHandler {
  async handle(message: any) {
    const payload = message.payload
    return kernel().search.facets({
      index: payload.index,
      q: payload.q,
      mode: payload.mode,
      filters: payload.filters,
      facets: payload.facets,
      facetRanges: payload.facetRanges,
      browse: payload.browse,
      locale: payload.locale,
      rankingProfile: payload.rankingProfile,
      tenantId: payload.tenantId,
    }, ctxOf(payload))
  }
}

@Hookable()
@CommandHandler(C.SynonymsCreateCommand)
export class SynonymsCreateHandler {
  async handle(message: any) {
    const payload = message.payload
    const input: SynonymInput = {
      index: payload.index ?? payload.indexName,
      indexName: payload.indexName,
      locale: payload.locale,
      groups: payload.groups,
      terms: payload.terms,
      status: payload.status,
      tenantId: payload.tenantId,
    }
    return kernel().synonyms.create(input, ctxOf(payload))
  }
}

@Hookable()
@CommandHandler(C.SynonymsUpdateCommand)
export class SynonymsUpdateHandler {
  async handle(message: any) {
    const payload = message.payload
    const input: SynonymsUpdateInput = {
      locale: payload.locale,
      groups: payload.groups,
      terms: payload.terms,
      status: payload.status,
    }
    return kernel().synonyms.update(payload.id, input, ctxOf(payload))
  }
}

@Hookable()
@CommandHandler(C.SynonymsDeleteCommand)
export class SynonymsDeleteHandler {
  async handle(message: any) {
    return kernel().synonyms.delete(message.payload.id, ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.SynonymsListQuery)
export class SynonymsListHandler {
  async handle(message: any) {
    return kernel().synonyms.list(
      message.payload.index ?? message.payload.indexName,
      message.payload.locale,
      ctxOf(message.payload),
    )
  }
}

@Hookable()
@CommandHandler(C.RankingCreateCommand)
export class RankingCreateHandler {
  async handle(message: any) {
    const payload = message.payload
    const input: RankingProfileInput = {
      name: payload.name,
      indexName: payload.indexName,
      fieldWeights: payload.fieldWeights,
      boostRules: payload.boostRules,
      phraseBoost: payload.phraseBoost,
      textWeight: payload.textWeight,
      vectorWeight: payload.vectorWeight,
      tenantId: payload.tenantId,
    }
    return kernel().rankings.create(input, ctxOf(payload))
  }
}

@Hookable()
@CommandHandler(C.RankingUpdateCommand)
export class RankingUpdateHandler {
  async handle(message: any) {
    const payload = message.payload
    const input: RankingProfileUpdateInput = {
      name: payload.name,
      indexName: payload.indexName,
      fieldWeights: payload.fieldWeights,
      boostRules: payload.boostRules,
      phraseBoost: payload.phraseBoost,
      textWeight: payload.textWeight,
      vectorWeight: payload.vectorWeight,
    }
    return kernel().rankings.update(payload.id, input, ctxOf(payload))
  }
}

@Hookable()
@CommandHandler(C.RankingDeleteCommand)
export class RankingDeleteHandler {
  async handle(message: any) {
    return kernel().rankings.delete(message.payload.id, ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.RankingListQuery)
export class RankingListHandler {
  async handle(message: any) {
    return kernel().rankings.list(ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.ReindexStartCommand)
export class ReindexStartHandler {
  async handle(message: any) {
    const payload = message.payload
    const input: ReindexStartInput = {
      index: payload.index,
      mode: payload.mode as ReindexMode | undefined,
      since: payload.since,
      targetFields: payload.targetFields,
      targetAnalyzer: payload.targetAnalyzer,
      batchSize: payload.batchSize,
      tenantId: payload.tenantId,
    }
    return kernel().reindex.start(input, ctxOf(payload))
  }
}

@Hookable()
@CommandHandler(C.ReindexProcessCommand)
export class ReindexProcessHandler {
  async handle(message: any) {
    return kernel().reindex.process(
      message.payload.jobId,
      {maxBatches: message.payload.maxBatches},
      ctxOf(message.payload),
    )
  }
}

@Hookable()
@CommandHandler(C.ReindexSwitchCommand)
export class ReindexSwitchHandler {
  async handle(message: any) {
    return kernel().reindex.switch(message.payload.jobId, ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.ReindexStatusQuery)
export class ReindexStatusHandler {
  async handle(message: any) {
    return kernel().reindex.status(message.payload.jobId, ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.ReindexListQuery)
export class ReindexListHandler {
  async handle(message: any) {
    return kernel().reindex.list(ctxOf(message.payload), message.payload.index)
  }
}

@Hookable()
@QueryHandler(C.HealthQuery)
export class SearchHealthHandler {
  async handle(_message: any) {
    return kernel().health()
  }
}
