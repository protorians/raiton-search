import {defineCommand, defineQuery, t} from "raiton/contracts"

const ctx = {
  actorId: t.optional(t.string()),
  tenantId: t.optional(t.string()),
  organizationId: t.optional(t.string()),
  roles: t.optional(t.array(t.string())),
  correlationId: t.optional(t.string()),
}

export const IndexCreateCommand = defineCommand({
  name: "search.index.create",
  version: 1,
  payload: t.object({
    name: t.string().min(1),
    fields: t.array(t.any()),
    analyzer: t.optional(t.any()),
    description: t.optional(t.string()),
    ...ctx,
  }),
})

export const IndexUpdateCommand = defineCommand({
  name: "search.index.update",
  version: 1,
  payload: t.object({
    name: t.string().min(1),
    fields: t.optional(t.array(t.any())),
    analyzer: t.optional(t.any()),
    description: t.optional(t.string()),
    ...ctx,
  }),
})

export const IndexDeleteCommand = defineCommand({
  name: "search.index.delete",
  version: 1,
  payload: t.object({
    name: t.string().min(1),
    ...ctx,
  }),
})

export const IndexListQuery = defineQuery({
  name: "search.index.list",
  version: 1,
  payload: t.object({
    includeArchived: t.optional(t.boolean()),
    ...ctx,
  }),
})

export const IndexGetQuery = defineQuery({
  name: "search.index.get",
  version: 1,
  payload: t.object({
    name: t.string().min(1),
    ...ctx,
  }),
})

export const DocumentIndexCommand = defineCommand({
  name: "search.document.index",
  version: 1,
  payload: t.object({
    index: t.optional(t.string()),
    documentId: t.string().min(1),
    fields: t.any(),
    ownerId: t.optional(t.string()),
    acl: t.optional(t.array(t.string())),
    principals: t.optional(t.array(t.string())),
    ...ctx,
  }),
})

export const DocumentBatchCommand = defineCommand({
  name: "search.document.batch",
  version: 1,
  payload: t.object({
    index: t.optional(t.string()),
    documents: t.array(t.any()),
    ...ctx,
  }),
})

export const DocumentDeleteCommand = defineCommand({
  name: "search.document.delete",
  version: 1,
  payload: t.object({
    index: t.optional(t.string()),
    documentId: t.string().min(1),
    ...ctx,
  }),
})

export const DocumentGetQuery = defineQuery({
  name: "search.document.get",
  version: 1,
  payload: t.object({
    index: t.optional(t.string()),
    documentId: t.string().min(1),
    ...ctx,
  }),
})

export const SearchQuery = defineQuery({
  name: "search.query",
  version: 1,
  payload: t.object({
    index: t.optional(t.string()),
    q: t.optional(t.string()),
    mode: t.optional(t.string()),
    filters: t.optional(t.array(t.any())),
    facets: t.optional(t.array(t.string())),
    facetRanges: t.optional(t.any()),
    limit: t.optional(t.number()),
    offset: t.optional(t.number()),
    browse: t.optional(t.boolean()),
    locale: t.optional(t.string()),
    rankingProfile: t.optional(t.string()),
    vector: t.optional(t.array(t.number())),
    highlight: t.optional(t.boolean()),
    ...ctx,
  }),
})

export const SearchFacetsQuery = defineQuery({
  name: "search.facets",
  version: 1,
  payload: t.object({
    index: t.optional(t.string()),
    q: t.optional(t.string()),
    mode: t.optional(t.string()),
    filters: t.optional(t.array(t.any())),
    facets: t.array(t.string()),
    facetRanges: t.optional(t.any()),
    browse: t.optional(t.boolean()),
    locale: t.optional(t.string()),
    rankingProfile: t.optional(t.string()),
    ...ctx,
  }),
})

export const SynonymsCreateCommand = defineCommand({
  name: "search.synonyms.create",
  version: 1,
  payload: t.object({
    index: t.optional(t.string()),
    indexName: t.optional(t.string()),
    locale: t.string().min(1),
    groups: t.optional(t.any()),
    terms: t.optional(t.any()),
    status: t.optional(t.string()),
    ...ctx,
  }),
})

export const SynonymsUpdateCommand = defineCommand({
  name: "search.synonyms.update",
  version: 1,
  payload: t.object({
    id: t.string().min(1),
    locale: t.optional(t.string()),
    groups: t.optional(t.any()),
    terms: t.optional(t.any()),
    status: t.optional(t.string()),
    ...ctx,
  }),
})

export const SynonymsDeleteCommand = defineCommand({
  name: "search.synonyms.delete",
  version: 1,
  payload: t.object({
    id: t.string().min(1),
    ...ctx,
  }),
})

export const SynonymsListQuery = defineQuery({
  name: "search.synonyms.list",
  version: 1,
  payload: t.object({
    index: t.optional(t.string()),
    indexName: t.optional(t.string()),
    locale: t.optional(t.string()),
    ...ctx,
  }),
})

export const RankingCreateCommand = defineCommand({
  name: "search.ranking.create",
  version: 1,
  payload: t.object({
    name: t.string().min(1),
    indexName: t.optional(t.string()),
    fieldWeights: t.optional(t.any()),
    boostRules: t.optional(t.any()),
    phraseBoost: t.optional(t.number()),
    textWeight: t.optional(t.number()),
    vectorWeight: t.optional(t.number()),
    ...ctx,
  }),
})

export const RankingUpdateCommand = defineCommand({
  name: "search.ranking.update",
  version: 1,
  payload: t.object({
    id: t.string().min(1),
    name: t.optional(t.string()),
    indexName: t.optional(t.string()),
    fieldWeights: t.optional(t.any()),
    boostRules: t.optional(t.any()),
    phraseBoost: t.optional(t.number()),
    textWeight: t.optional(t.number()),
    vectorWeight: t.optional(t.number()),
    ...ctx,
  }),
})

export const RankingDeleteCommand = defineCommand({
  name: "search.ranking.delete",
  version: 1,
  payload: t.object({
    id: t.string().min(1),
    ...ctx,
  }),
})

export const RankingListQuery = defineQuery({
  name: "search.ranking.list",
  version: 1,
  payload: t.object({
    ...ctx,
  }),
})

export const ReindexStartCommand = defineCommand({
  name: "search.reindex.start",
  version: 1,
  payload: t.object({
    index: t.string().min(1),
    mode: t.optional(t.string()),
    since: t.optional(t.string()),
    targetFields: t.optional(t.array(t.any())),
    targetAnalyzer: t.optional(t.any()),
    batchSize: t.optional(t.number()),
    ...ctx,
  }),
})

export const ReindexProcessCommand = defineCommand({
  name: "search.reindex.process",
  version: 1,
  payload: t.object({
    jobId: t.string().min(1),
    maxBatches: t.optional(t.number()),
    ...ctx,
  }),
})

export const ReindexSwitchCommand = defineCommand({
  name: "search.reindex.switch",
  version: 1,
  payload: t.object({
    jobId: t.string().min(1),
    ...ctx,
  }),
})

export const ReindexStatusQuery = defineQuery({
  name: "search.reindex.status",
  version: 1,
  payload: t.object({
    jobId: t.string().min(1),
    ...ctx,
  }),
})

export const ReindexListQuery = defineQuery({
  name: "search.reindex.list",
  version: 1,
  payload: t.object({
    index: t.optional(t.string()),
    ...ctx,
  }),
})

export const HealthQuery = defineQuery({
  name: "search.health",
  version: 1,
  payload: t.object({}),
})
