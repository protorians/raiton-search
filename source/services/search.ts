import crypto from "node:crypto"
import type {
  Facet,
  FacetQueryRequest,
  FacetResult,
  QueryFilter,
  QueryRequest,
  QueryResult,
  QueryTrace,
  RankingProfile,
  SearchDocumentRecord,
  SearchHit,
  SearchIndex,
  SearchMode,
  SearchOperationContext,
  ResolvedAnalyzerConfig,
} from "../types.ts"
import {SEARCH_ERRORS, SearchError} from "../errors.ts"
import {SEARCH_EVENTS} from "../events.ts"
import type {SearchKernel} from "../kernel.ts"
import {
  analyzeTokens,
  cosineSimilarity,
  normalizePhrase,
  normalizeText,
  rawTokens,
  resolveAnalyzer,
} from "./analyzer.ts"
import {canAccessDocument} from "./access.ts"

export interface FacetQueryResult {
  index: string
  indexVersion: number
  total: number
  facets: Facet[]
}

interface FieldData {
  text: string
  tf: Map<string, number>
  phrase: string
}

interface ScoredHit {
  record: SearchDocumentRecord
  score: number
  matchedTerms: string[]
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`)
  return `{${entries.join(",")}}`
}

function hashValue(value: unknown): string {
  return crypto.createHash("sha256").update(stableStringify(value)).digest("hex")
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function scalarEquals(expected: unknown, actual: unknown): boolean {
  if (actual === null || actual === undefined) return false
  if (Array.isArray(actual)) return actual.some(entry => scalarEquals(expected, entry))
  if (typeof actual === "number" || typeof expected === "number") {
    const left = Number(actual)
    const right = Number(expected)
    return Number.isFinite(left) && Number.isFinite(right) && left === right
  }
  if (typeof actual === "boolean" || typeof expected === "boolean") return Boolean(actual) === Boolean(expected)
  return String(actual) === String(expected)
}

function comparable(value: unknown): number | string | null {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "boolean") return value ? 1 : 0
  if (typeof value === "string") {
    const parsed = Date.parse(value)
    if (!Number.isNaN(parsed) && /^\d{4}-\d{2}-\d{2}/.test(value)) return parsed
    const numeric = Number(value)
    return Number.isFinite(numeric) && value.trim() !== "" ? numeric : value
  }
  return null
}

type CompiledFilter = (document: SearchDocumentRecord) => boolean

export class SearchService {
  constructor(private readonly kernel: SearchKernel) {}

  private async compileFilters(
    index: SearchIndex,
    filters: QueryFilter[] | undefined,
  ): Promise<CompiledFilter[]> {
    if (!filters || filters.length === 0) return []
    if (!Array.isArray(filters)) {
      throw new SearchError(SEARCH_ERRORS.QUERY_INVALID, {field: "filters", reason: "Tableau attendu."})
    }
    const compiled: CompiledFilter[] = []
    for (const [position, filter] of filters.entries()) {
      if (!filter || typeof filter !== "object" || typeof filter.field !== "string" || !filter.field.trim()) {
        throw new SearchError(SEARCH_ERRORS.QUERY_INVALID, {field: `filters[${position}]`})
      }
      if (filter.field === "tenantId") {
        throw new SearchError(SEARCH_ERRORS.TENANT_FORBIDDEN, {field: "tenantId"})
      }
      const metadata = filter.field === "ownerId" || filter.field === "organizationId"
      const definition = index.fields.find(field => field.name === filter.field)
      if (!metadata) {
        if (!definition) {
          throw new SearchError(SEARCH_ERRORS.QUERY_INVALID, {
            field: `filters[${position}].field`,
            reason: `Champ inconnu "${filter.field}".`,
          })
        }
        if (!definition.filterable) {
          throw new SearchError(SEARCH_ERRORS.QUERY_INVALID, {
            field: `filters[${position}].field`,
            reason: `Le champ "${filter.field}" n'est pas filtrable.`,
          })
        }
      }
      const op = filter.op ?? "eq"
      if (!["eq", "in", "range", "boolean"].includes(op)) {
        throw new SearchError(SEARCH_ERRORS.QUERY_INVALID, {
          field: `filters[${position}].op`,
          value: op,
        })
      }
      const rawValue = metadata
        ? (document: SearchDocumentRecord) => (document as any)[filter.field]
        : (document: SearchDocumentRecord) => document.fields[filter.field]
      let expectedHash: string | null = null
      let hashTargets: string[] = []
      if (!metadata && definition?.blindIndex) {
        const values = filter.op === "in" ? filter.values ?? [] : filter.value !== undefined ? [filter.value] : []
        const vault = this.kernel.hooks.vault
        for (const value of values) {
          let hashed: string
          if (vault?.blindIndex) {
            try {
              hashed = String(await vault.blindIndex({field: filter.field, value}))
            } catch {
              hashed = hashValue(value)
            }
          } else {
            hashed = hashValue(value)
          }
          hashTargets.push(hashed)
        }
        if (hashTargets.length === 1) expectedHash = hashTargets[0]
      }
      const getValue = (document: SearchDocumentRecord): unknown => {
        if (!metadata && definition?.blindIndex) {
          return document.blindIndexes?.[filter.field]
        }
        return rawValue(document)
      }
      if (op === "eq") {
        if (filter.value === undefined) {
          throw new SearchError(SEARCH_ERRORS.QUERY_INVALID, {field: `filters[${position}].value`})
        }
        const target = expectedHash ?? filter.value
        compiled.push(document => scalarEquals(target, getValue(document)))
      } else if (op === "in") {
        const values = filter.values
        if (!Array.isArray(values) || values.length === 0) {
          throw new SearchError(SEARCH_ERRORS.QUERY_INVALID, {field: `filters[${position}].values`})
        }
        const targets = hashTargets.length ? hashTargets : values
        compiled.push(document => {
          const value = getValue(document)
          return Array.isArray(value)
            ? value.some(entry => targets.some(target => scalarEquals(target, entry)))
            : targets.some(target => scalarEquals(target, value))
        })
      } else if (op === "boolean") {
        if (filter.value !== undefined && typeof filter.value !== "boolean") {
          throw new SearchError(SEARCH_ERRORS.QUERY_INVALID, {
            field: `filters[${position}].value`,
            reason: "Booléen attendu.",
          })
        }
        const target = filter.value === undefined ? true : filter.value
        compiled.push(document => getValue(document) === target)
      } else {
        const source = (filter.value && typeof filter.value === "object" && !Array.isArray(filter.value))
          ? filter.value as Record<string, unknown>
          : filter
        const bounds: Record<string, unknown> = {
          gte: filter.gte ?? source.gte,
          gt: filter.gt ?? source.gt,
          lte: filter.lte ?? source.lte,
          lt: filter.lt ?? source.lt,
        }
        const active = Object.entries(bounds).filter(([, value]) => value !== undefined)
        if (active.length === 0) {
          throw new SearchError(SEARCH_ERRORS.QUERY_INVALID, {field: `filters[${position}]`, reason: "Bornes de plage manquantes."})
        }
        const numericBounds = Object.fromEntries(active.map(([key, value]) => [key, comparable(value)]))
        compiled.push(document => {
          const current = comparable(getValue(document))
          if (current === null) return false
          for (const [key, bound] of Object.entries(numericBounds)) {
            if (bound === null || typeof bound !== typeof current) return false
            if (key === "gte" && !(current >= bound)) return false
            if (key === "gt" && !(current > bound)) return false
            if (key === "lte" && !(current <= bound)) return false
            if (key === "lt" && !(current < bound)) return false
          }
          return true
        })
      }
    }
    return compiled
  }

  private buildFieldData(
    index: SearchIndex,
    document: SearchDocumentRecord,
    analyzer: ResolvedAnalyzerConfig,
  ): Map<string, FieldData> {
    const fields = new Map<string, FieldData>()
    for (const definition of index.fields) {
      if (!definition.searchable || definition.masked) continue
      if (definition.type !== "text" && definition.type !== "keyword") continue
      const rawValue = document.fields[definition.name]
      const value = typeof rawValue === "string"
        ? rawValue
        : Array.isArray(rawValue) && rawValue.every(entry => typeof entry === "string")
          ? rawValue.join(" ")
          : null
      if (value === null) continue
      const tokens = analyzeTokens(value, analyzer)
      const tf = new Map<string, number>()
      for (const token of tokens) tf.set(token.term, (tf.get(token.term) ?? 0) + 1)
      fields.set(definition.name, {
        text: value,
        tf,
        phrase: ` ${tokens.map(token => token.term).join(" ")} `,
      })
    }
    return fields
  }

  private scoreText(
    index: SearchIndex,
    document: SearchDocumentRecord,
    fieldData: Map<string, FieldData>,
    variants: Array<{term: string; weight: number}>,
    phrase: string,
    profile: RankingProfile | null,
  ): {score: number; matchedTerms: string[]} {
    if (variants.length === 0) return {score: 0, matchedTerms: []}
    let score = 0
    const matched = new Set<string>()
    for (const variant of variants) {
      for (const [fieldName, data] of fieldData) {
        const tf = data.tf.get(variant.term)
        if (!tf) continue
        const definition = index.fields.find(field => field.name === fieldName)
        const weight = profile?.fieldWeights[fieldName] ?? definition?.weight ?? 1
        score += tf * weight * variant.weight
        matched.add(variant.term)
      }
    }
    if (score <= 0) return {score: 0, matchedTerms: []}
    if (phrase) {
      const needle = ` ${phrase} `
      let phraseMatched = false
      let maxWeight = 1
      for (const [fieldName, data] of fieldData) {
        if (data.phrase.includes(needle)) {
          phraseMatched = true
          const definition = index.fields.find(field => field.name === fieldName)
          maxWeight = Math.max(maxWeight, profile?.fieldWeights[fieldName] ?? definition?.weight ?? 1)
        }
      }
      if (phraseMatched) {
        score += (profile?.phraseBoost ?? this.kernel.config.ranking.phraseBoost) * maxWeight
      }
    }
    for (const rule of profile?.boostRules ?? []) {
      const value = document.fields[rule.field]
      if (value === undefined || value === null) continue
      if (rule.value === undefined || scalarEquals(rule.value, value)) score += rule.weight
    }
    return {score, matchedTerms: [...matched]}
  }

  private highlightField(value: string, targetTerms: Set<string>, analyzer: ResolvedAnalyzerConfig): string | null {
    if (!targetTerms.size) return null
    const source = value.length > 2000 ? value.slice(0, 2000) : value
    let matched = false
    let output = ""
    let last = 0
    const pattern = /[\p{L}\p{N}]+/gu
    for (const match of source.matchAll(pattern)) {
      const raw = match[0]
      const normalized = normalizeText(raw, {
        lowercase: analyzer.lowercase,
        normalizeDiacritics: analyzer.normalizeDiacritics,
      })
      const tokens = analyzeTokens(raw, analyzer)
      const stem = tokens[0]?.term ?? normalized
      if (targetTerms.has(stem) || targetTerms.has(normalized)) {
        const index = match.index ?? 0
        output += escapeHtml(source.slice(last, index))
        output += `<mark>${escapeHtml(raw)}</mark>`
        last = index + raw.length
        matched = true
      }
    }
    if (!matched) return null
    output += escapeHtml(source.slice(last))
    return output
  }

  private async computeFacets(
    index: SearchIndex,
    documents: SearchDocumentRecord[],
    fields: string[],
    ranges: QueryRequest["facetRanges"],
  ): Promise<FacetResult[]> {
    if (!fields.length) return []
    const results: FacetResult[] = []
    for (const fieldName of fields) {
      const definition = index.fields.find(field => field.name === fieldName)
      if (!definition) {
        throw new SearchError(SEARCH_ERRORS.QUERY_INVALID, {
          field: "facets",
          reason: `Champ de facette inconnu "${fieldName}".`,
        })
      }
      if (!definition.facetable) {
        throw new SearchError(SEARCH_ERRORS.QUERY_INVALID, {
          field: "facets",
          reason: `Le champ "${fieldName}" n'est pas facettable.`,
        })
      }
      if (definition.masked) {
        throw new SearchError(SEARCH_ERRORS.QUERY_INVALID, {
          field: "facets",
          reason: `Le champ masqué "${fieldName}" ne peut pas être agrégé.`,
        })
      }
      const counts = new Map<string, number>()
      for (const document of documents) {
        const value = document.fields[fieldName]
        if (value === undefined || value === null) continue
        const values = Array.isArray(value) ? value : [value]
        for (const entry of values) {
          if (entry === null || entry === undefined) continue
          const key = String(entry)
          counts.set(key, (counts.get(key) ?? 0) + 1)
        }
      }
      const terms = [...counts.entries()]
        .map(([value, count]) => ({value, count}))
        .sort((left, right) => right.count - left.count || left.value.localeCompare(right.value))
        .slice(0, this.kernel.config.facets.maxValues)
      const facet: FacetResult = {field: fieldName, values: terms}
      const requestedRanges = ranges?.[fieldName]
      if (requestedRanges?.length) {
        if (definition.type !== "number") {
          throw new SearchError(SEARCH_ERRORS.QUERY_INVALID, {
            field: `facetRanges.${fieldName}`,
            reason: "Plages numériques uniquement.",
          })
        }
        facet.ranges = requestedRanges.map(range => {
          let count = 0
          for (const document of documents) {
            const value = document.fields[fieldName]
            if (typeof value !== "number" || !Number.isFinite(value)) continue
            if (range.from !== undefined && value < range.from) continue
            if (range.to !== undefined && value >= range.to) continue
            count++
          }
          return {
            key: String(range.key),
            ...(range.from !== undefined ? {from: range.from} : {}),
            ...(range.to !== undefined ? {to: range.to} : {}),
            count,
          }
        })
      }
      results.push(facet)
    }
    return results
  }

  async query(input: QueryRequest, ctx: SearchOperationContext = {}): Promise<QueryResult> {
    const startedAt = this.kernel.now()
    const requestedIndex = input?.index ?? this.kernel.config.defaultIndex
    try {
      return await this.executeQuery(input, ctx, startedAt)
    } catch (error) {
      this.kernel.metrics.recordFailure(requestedIndex)
      throw error
    }
  }

  private async executeQuery(
    input: QueryRequest,
    ctx: SearchOperationContext,
    startedAt: number,
  ): Promise<QueryResult> {
    if (!input || typeof input !== "object") {
      throw new SearchError(SEARCH_ERRORS.QUERY_INVALID, {field: "request"})
    }
    this.kernel.assertCapability("full-text")
    const mode: SearchMode = input.mode ?? "full-text"
    if (!["full-text", "hybrid", "vector"].includes(mode)) {
      throw new SearchError(SEARCH_ERRORS.QUERY_INVALID, {field: "mode", value: mode})
    }
    if (mode === "hybrid") this.kernel.assertCapability("hybrid")
    if (mode === "vector") this.kernel.assertCapability("vector")

    if (input.tenantId && ctx.tenantId && input.tenantId !== ctx.tenantId) {
      throw new SearchError(SEARCH_ERRORS.TENANT_FORBIDDEN, {reason: "tenant_mismatch"})
    }
    const effectiveCtx: SearchOperationContext = {
      ...ctx,
      tenantId: ctx.tenantId ?? input.tenantId ?? null,
    }
    const tenantId = this.kernel.tenantOf(effectiveCtx)
    const index = await this.kernel.indexes.requireByName(input.index, effectiveCtx)

    const q = String(input.q ?? "").trim()
    if (q.length > this.kernel.config.maxQueryLength) {
      throw new SearchError(SEARCH_ERRORS.QUERY_TOO_LONG, {
        limit: this.kernel.config.maxQueryLength,
        length: q.length,
      })
    }
    const limit = input.limit ?? this.kernel.config.defaultPageSize
    if (!Number.isInteger(limit) || limit < 1) {
      throw new SearchError(SEARCH_ERRORS.QUERY_INVALID, {field: "limit", value: limit})
    }
    if (limit > this.kernel.config.maxPageSize) {
      throw new SearchError(SEARCH_ERRORS.QUOTA_EXCEEDED, {
        dimension: "maxPageSize",
        limit: this.kernel.config.maxPageSize,
        requested: limit,
      })
    }
    const offset = input.offset ?? 0
    if (!Number.isInteger(offset) || offset < 0) {
      throw new SearchError(SEARCH_ERRORS.QUERY_INVALID, {field: "offset", value: offset})
    }
    const browse = Boolean(input.browse)
    if (!q && !browse && mode !== "vector") {
      throw new SearchError(SEARCH_ERRORS.QUERY_EMPTY, {
        hint: "Passez une requête non vide ou activez browse: true.",
      })
    }
    if (mode === "vector" && !q && !input.vector) {
      throw new SearchError(SEARCH_ERRORS.QUERY_EMPTY, {reason: "vector_query_empty"})
    }

    const facetsRequested = input.facets ?? []
    if (!Array.isArray(facetsRequested)) {
      throw new SearchError(SEARCH_ERRORS.QUERY_INVALID, {field: "facets"})
    }
    if (facetsRequested.length > 0) {
      this.kernel.assertCapability("facets")
      if (facetsRequested.length > this.kernel.config.facets.maxFacets) {
        throw new SearchError(SEARCH_ERRORS.QUOTA_EXCEEDED, {
          dimension: "maxFacets",
          limit: this.kernel.config.facets.maxFacets,
          requested: facetsRequested.length,
        })
      }
    }
    const filters = await this.compileFilters(index, input.filters)
    const profile = await this.kernel.rankings.resolve(input.rankingProfile, effectiveCtx, index.name)
    const analyzer = resolveAnalyzer(this.kernel.config, index.analyzerConfig)

    const allDocuments = await this.kernel.adapter.documents.findMany({indexId: index.id})
    const accessible = allDocuments.filter(document =>
      document.tenantId === tenantId && canAccessDocument(document, effectiveCtx))
    const filtered = accessible.filter(document => filters.every(test => test(document)))

    const baseTokens = analyzeTokens(q, analyzer)
    const variants: Array<{term: string; weight: number}> = []
    const variantTerms = new Set<string>()
    let synonymExpansion = false
    for (const token of baseTokens) {
      if (variantTerms.has(token.term)) continue
      variantTerms.add(token.term)
      variants.push({term: token.term, weight: 1})
    }
    if (baseTokens.length > 0 && this.kernel.config.capabilities.includes("synonyms")) {
      const groups = await this.kernel.synonyms.activeGroups(index.name, input.locale, tenantId)
      if (groups.length > 0) {
        const groupStems = groups.map(group =>
          new Set(group.flatMap(term => analyzeTokens(term, analyzer).map(token => token.term))),
        )
        for (const token of baseTokens) {
          for (const stems of groupStems) {
            if (!stems.has(token.term)) continue
            for (const term of stems) {
              if (variantTerms.has(term)) continue
              variantTerms.add(term)
              variants.push({term, weight: this.kernel.config.synonyms.expansionWeight})
              synonymExpansion = true
            }
          }
        }
      }
    }
    const phrase = q ? normalizePhrase(q, analyzer) : ""

    const fieldDataByDoc = new Map<string, Map<string, FieldData>>()
    const getFieldData = (document: SearchDocumentRecord): Map<string, FieldData> => {
      let data = fieldDataByDoc.get(document.id)
      if (!data) {
        data = this.buildFieldData(index, document, analyzer)
        fieldDataByDoc.set(document.id, data)
      }
      return data
    }

    let textWeights = {text: 1, vector: 0}
    let providerName: string | null = null
    let reranked = false
    const scored: ScoredHit[] = []

    if (mode === "full-text") {
      if (browse && !q) {
        for (const document of filtered) {
          scored.push({record: document, score: 0, matchedTerms: []})
        }
      } else {
        for (const document of filtered) {
          const result = this.scoreText(index, document, getFieldData(document), variants, phrase, profile)
          if (result.score > 0) scored.push({record: document, score: result.score, matchedTerms: result.matchedTerms})
        }
      }
    } else {
      const vectorField = index.fields.find(field => field.type === "vector")
      if (!vectorField) {
        throw new SearchError(SEARCH_ERRORS.EMBEDDINGS_MISSING, {
          reason: "no-vector-field",
          index: index.name,
          hint: "Déclarez un champ de type vector dans le schéma de l'index.",
        })
      }
      const expectedDimensions = vectorField.vectorDimensions ?? this.kernel.config.embeddings.dimensions
      const provider = this.kernel.embeddingProvider()
      let queryVector = input.vector
      if (queryVector !== undefined) {
        if (!Array.isArray(queryVector) || queryVector.some(entry => typeof entry !== "number" || !Number.isFinite(entry))) {
          throw new SearchError(SEARCH_ERRORS.EMBEDDINGS_MISSING, {reason: "query-vector-invalid"})
        }
        if (queryVector.length !== expectedDimensions) {
          throw new SearchError(SEARCH_ERRORS.EMBEDDINGS_MISSING, {
            reason: "dimensions",
            expected: expectedDimensions,
            received: queryVector.length,
          })
        }
      } else {
        if (!q) throw new SearchError(SEARCH_ERRORS.QUERY_EMPTY, {reason: "vector_query_empty"})
        if (!this.kernel.config.embeddings.enabled || !provider) {
          throw new SearchError(SEARCH_ERRORS.EMBEDDINGS_MISSING, {
            reason: "provider",
            hint: "Fournissez embeddingProvider ou activez embeddings.fallbackHash.",
          })
        }
        const embedded = await provider.embed([q])
        queryVector = embedded?.[0]
        if (!Array.isArray(queryVector)) {
          throw new SearchError(SEARCH_ERRORS.EMBEDDINGS_MISSING, {reason: "provider-empty"})
        }
        if (queryVector.length !== expectedDimensions) {
          throw new SearchError(SEARCH_ERRORS.EMBEDDINGS_MISSING, {
            reason: "dimensions",
            expected: expectedDimensions,
            received: queryVector.length,
          })
        }
        providerName = provider.name ?? "custom"
      }
      const vectorScores = new Map<string, number>()
      let vectorsPresent = 0
      for (const document of filtered) {
        const raw = document.fields[vectorField.name]
        if (!Array.isArray(raw) || raw.length !== expectedDimensions) continue
        const cosine = cosineSimilarity(queryVector!, raw as number[])
        vectorScores.set(document.id, Math.max(0, cosine))
        vectorsPresent++
      }
      if (vectorsPresent === 0) {
        throw new SearchError(SEARCH_ERRORS.EMBEDDINGS_MISSING, {
          reason: "documents",
          index: index.name,
          hint: "Indexez les documents avec des vecteurs ou activez la génération d'embeddings.",
        })
      }
      if (mode === "vector") {
        textWeights = {text: 0, vector: 1}
        for (const document of filtered) {
          const score = vectorScores.get(document.id)
          if (score === undefined) continue
          scored.push({record: document, score, matchedTerms: []})
        }
      } else {
        const configured = this.kernel.config.hybrid
        const textWeight = profile?.textWeight ?? configured.textWeight
        const vectorWeight = profile?.vectorWeight ?? configured.vectorWeight
        const total = textWeight + vectorWeight > 0 ? textWeight + vectorWeight : 1
        textWeights = {text: textWeight / total, vector: vectorWeight / total}
        const textMatches = new Map<string, {score: number; matchedTerms: string[]}>()
        let maxText = 0
        for (const document of filtered) {
          const result = this.scoreText(index, document, getFieldData(document), variants, phrase, profile)
          if (result.score > 0) {
            textMatches.set(document.id, result)
            maxText = Math.max(maxText, result.score)
          }
        }
        for (const document of filtered) {
          const text = textMatches.get(document.id)
          const vector = vectorScores.get(document.id)
          if (!text && vector === undefined) continue
          const normalizedText = text && maxText > 0 ? (text.score / maxText) * textWeights.text : 0
          const vectorPart = vector !== undefined ? vector * textWeights.vector : 0
          const score = normalizedText + vectorPart
          scored.push({
            record: document,
            score,
            matchedTerms: text?.matchedTerms ?? [],
          })
        }
      }
    }

    const total = scored.length
    scored.sort((left, right) =>
      right.score - left.score
      || right.record.updatedAt.localeCompare(left.record.updatedAt)
      || left.record.documentId.localeCompare(right.record.documentId))

    const targetStems = new Set(variants.map(variant => variant.term))
    let hits: SearchHit[] = scored.map(item => {
      const highlights: Record<string, string[]> = {}
      if (input.highlight !== false) {
        for (const definition of index.fields) {
          if (!definition.searchable || definition.masked) continue
          if (definition.type !== "text" && definition.type !== "keyword") continue
          const rawValue = item.record.fields[definition.name]
          const value = typeof rawValue === "string"
            ? rawValue
            : Array.isArray(rawValue) && rawValue.every(entry => typeof entry === "string")
              ? rawValue.join(" ")
              : null
          if (value === null) continue
          const highlighted = this.highlightField(value, targetStems, analyzer)
          if (highlighted) highlights[definition.name] = [highlighted]
        }
      }
      return {
        documentId: item.record.documentId,
        score: Number(item.score.toFixed(6)),
        version: item.record.version,
        fields: this.kernel.documents.maskFields(item.record.fields, index),
        highlights,
        ownerId: item.record.ownerId,
        organizationId: item.record.organizationId,
        updatedAt: item.record.updatedAt,
        matchedTerms: item.matchedTerms,
      }
    })

    const rerank = this.kernel.hooks.rerank
    if (rerank && hits.length > 0) {
      const rerankedHits = await rerank({
        query: q,
        hits,
        mode,
        context: {index: index.name, tenantId},
      })
      if (Array.isArray(rerankedHits)) {
        hits = rerankedHits
        reranked = true
      }
    }

    const matchedDocuments = scored
      .slice()
      .sort((left, right) => left.record.documentId.localeCompare(right.record.documentId))
      .map(item => item.record)
    const facets = await this.computeFacets(index, matchedDocuments, facetsRequested, input.facetRanges)
    const pageHits = hits.slice(offset, offset + limit)
    const tookMs = Math.max(0, this.kernel.now() - startedAt)
    const trace: QueryTrace = {
      mode,
      textWeight: mode === "full-text" ? 1 : textWeights.text,
      vectorWeight: mode === "full-text" ? 0 : textWeights.vector,
      reranked,
      embeddingProvider: providerName,
      rankingProfile: profile?.name ?? null,
      synonymExpansion,
    }
    const result: QueryResult = {
      index: index.name,
      indexVersion: index.version,
      query: q,
      mode,
      total,
      tookMs,
      hits: pageHits,
      facets,
      page: {limit, offset, total},
      trace,
    }
    this.kernel.metrics.recordQuery(index.name, tookMs, total)
    await this.kernel.audit.record({
      action: "query.execute",
      resource: "index",
      resourceId: index.name,
      decision: "success",
      detail: {
        index: index.name,
        mode,
        total,
        returned: pageHits.length,
        tookMs,
        filters: input.filters?.length ?? 0,
        facets: facetsRequested,
      },
      tenantId,
    }, effectiveCtx)
    await this.kernel.emit(SEARCH_EVENTS.QueryExecuted, {
      index: index.name,
      mode,
      resultCount: pageHits.length,
      total,
      tookMs,
      filters: input.filters?.length ?? 0,
      facets: facetsRequested,
    }, effectiveCtx)
    if (this.kernel.hooks.afterQuery) {
      try {
        await this.kernel.hooks.afterQuery({request: input, result})
      } catch {
        // Post-query observers never break a successful response.
      }
    }
    return result
  }

  async facets(input: FacetQueryRequest, ctx: SearchOperationContext = {}): Promise<FacetQueryResult> {
    this.kernel.assertCapability("facets")
    if (!input || !Array.isArray(input.facets) || input.facets.length === 0) {
      throw new SearchError(SEARCH_ERRORS.QUERY_INVALID, {field: "facets", reason: "Au moins une facette est requise."})
    }
    const result = await this.query({
      index: input.index,
      q: input.q,
      mode: input.mode,
      filters: input.filters,
      facets: input.facets,
      facetRanges: input.facetRanges,
      browse: input.browse,
      locale: input.locale,
      rankingProfile: input.rankingProfile,
      tenantId: input.tenantId,
      limit: 1,
    }, ctx)
    return {
      index: result.index,
      indexVersion: result.indexVersion,
      total: result.total,
      facets: result.facets,
    }
  }
}

// Keep helper exports discoverable for tests and adapters.
export {rawTokens as tokenizeQuery}
