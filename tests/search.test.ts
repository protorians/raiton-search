import "reflect-metadata"
import {afterEach, describe, expect, it} from "bun:test"
import {
  hashEmbedding,
  SEARCH_ERRORS,
  SearchError,
  type EmbeddingProvider,
} from "../source/index.ts"
import {clean, makeKernel, PRODUCT_FIELDS, seedProducts, TestClock} from "./helpers.ts"

afterEach(() => clean())

function expectSearchError(fn: () => unknown, code: string): void {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(SearchError)
    expect((error as SearchError).code).toBe(code)
    return
  }
  throw new Error(`Expected ${code}`)
}

async function expectReject(promise: Promise<unknown>, code: string): Promise<SearchError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(SearchError)
    expect((error as SearchError).code).toBe(code)
    return error as SearchError
  }
  throw new Error(`Expected ${code}`)
}

describe("index management", () => {
  it("creates, updates, lists, gets and deletes versioned indexes", async () => {
    const {kernel, clock} = await makeKernel()
    const created = await kernel.indexes.create({
      name: "articles",
      fields: PRODUCT_FIELDS as any,
      description: "Articles",
      analyzer: "en",
    })
    expect(created.version).toBe(1)
    expect(created.active).toBe(true)
    expect(created.status).toBe("active")
    expect(created.analyzer).toBe("en")
    expect(created.fields.find(field => field.name === "title")?.weight).toBe(2)
    expect(created.fields.find(field => field.name === "category")?.filterable).toBe(true)

    clock.advance(1000)
    const updated = await kernel.indexes.update("articles", {
      fields: [{name: "title", type: "text", searchable: true, weight: 5}],
      description: "Updated",
    })
    expect(updated.version).toBe(2)
    expect(updated.fields).toHaveLength(1)
    expect(updated.fields[0].weight).toBe(5)
    expect(updated.description).toBe("Updated")
    // Updating bumps schema version and does not break duplicate detection.
    expect((await kernel.indexes.get("articles")).version).toBe(2)
    expect((await kernel.indexes.list()).map(index => index.name)).toEqual(["articles"])

    await expectReject(kernel.indexes.create({name: "articles", fields: PRODUCT_FIELDS as any}), SEARCH_ERRORS.INDEX_EXISTS.code)
    const deleted = await kernel.indexes.delete("articles")
    expect(deleted.deleted).toBe(true)
    await expectReject(kernel.indexes.get("articles"), SEARCH_ERRORS.INDEX_NOT_FOUND.code)
  })

  it("validates schemas and rejects invalid field definitions", async () => {
    const {kernel} = await makeKernel()
    await expectReject(kernel.indexes.create({name: "Bad Name", fields: [{name: "title", type: "text"}]}), SEARCH_ERRORS.INDEX_INVALID.code)
    await expectReject(kernel.indexes.create({name: "bad", fields: []}), SEARCH_ERRORS.INDEX_INVALID.code)
    await expectReject(kernel.indexes.create({
      name: "bad",
      fields: [{name: "title", type: "text"}, {name: "title", type: "keyword"}],
    }), SEARCH_ERRORS.INDEX_INVALID.code)
    await expectReject(kernel.indexes.create({
      name: "bad",
      fields: [{name: "tenantId", type: "text"}],
    }), SEARCH_ERRORS.INDEX_INVALID.code)
    await expectReject(kernel.indexes.create({
      name: "bad",
      fields: [{name: "title", type: "unsupported" as any}],
    }), SEARCH_ERRORS.INDEX_INVALID.code)
    await expectReject(kernel.indexes.create({
      name: "bad",
      fields: [{name: "title", type: "text", weight: 0}],
    }), SEARCH_ERRORS.INDEX_INVALID.code)
    await expectReject(kernel.indexes.create({
      name: "bad",
      fields: [{name: "vector", type: "vector", vectorDimensions: 0}],
    }), SEARCH_ERRORS.INDEX_INVALID.code)
    await expectReject(kernel.indexes.create({
      name: "bad",
      fields: [{name: "title", type: "text"}],
      analyzer: "unknown-analyzer",
    }), SEARCH_ERRORS.INDEX_INVALID.code)
  })
})

describe("document indexing", () => {
  it("validates documents, upserts by id and increments versions", async () => {
    const {kernel, clock} = await makeKernel()
    const index = await kernel.indexes.create({
      name: "items",
      fields: [
        {name: "title", type: "text", required: true},
        {name: "slug", type: "keyword"},
        {name: "price", type: "number"},
        {name: "inStock", type: "boolean"},
        {name: "publishedAt", type: "date"},
      ],
    })
    const first = await kernel.documents.index("items", {
      documentId: "d1",
      fields: {title: "First", slug: "first", price: 10, inStock: true, publishedAt: "2026-01-01T00:00:00.000Z"},
    })
    expect(first.version).toBe(1)
    expect(first.indexVersion).toBe(index.version)
    clock.advance(1000)
    const second = await kernel.documents.index("items", {
      documentId: "d1",
      fields: {title: "First updated", slug: "first", price: 12, inStock: false, publishedAt: "2026-01-02T00:00:00.000Z"},
    })
    expect(second.version).toBe(2)
    expect(second.fields.title).toBe("First updated")
    const browse = await kernel.search.query({index: "items", browse: true})
    expect(browse.total).toBe(1)
    expect(browse.hits[0].documentId).toBe("d1")

    // Unknown fields are stored but not searched.
    await kernel.documents.index("items", {
      documentId: "d2",
      fields: {title: "Second", extra: "not-indexed"},
    })
    const fetched = await kernel.documents.get("items", "d2")
    expect(fetched.fields.extra).toBe("not-indexed")

    const invalid = await expectReject(kernel.documents.index("items", {
      documentId: "d3",
      fields: {slug: "missing-title"},
    }), SEARCH_ERRORS.DOCUMENT_INVALID.code)
    expect(Array.isArray(invalid.details.issues)).toBe(true)
    await expectReject(kernel.documents.index("items", {
      documentId: "d3",
      fields: {title: 42, price: "ten", inStock: "yes", publishedAt: "not-a-date"},
    }), SEARCH_ERRORS.DOCUMENT_INVALID.code)
    await expectReject(kernel.documents.index("items", {
      documentId: "  ",
      fields: {title: "No id"},
    }), SEARCH_ERRORS.DOCUMENT_INVALID.code)
    await expectReject(kernel.documents.index("missing", {documentId: "d1", fields: {title: "x"}}), SEARCH_ERRORS.INDEX_NOT_FOUND.code)

    const deleted = await kernel.documents.delete("items", "d2")
    expect(deleted.deleted).toBe(true)
    await expectReject(kernel.documents.get("items", "d2"), SEARCH_ERRORS.DOCUMENT_NOT_FOUND.code)
    await expectReject(kernel.documents.delete("items", "d2"), SEARCH_ERRORS.DOCUMENT_NOT_FOUND.code)
  })

  it("indexes batches atomically and rolls back on validation failure", async () => {
    const {kernel} = await makeKernel()
    await kernel.indexes.create({
      name: "items",
      fields: [{name: "title", type: "text", required: true}],
    })
    await expectReject(kernel.documents.batch("items", [
      {documentId: "ok", fields: {title: "Valid"}},
      {documentId: "bad", fields: {}},
    ]), SEARCH_ERRORS.DOCUMENT_INVALID.code)
    expect((await kernel.search.query({index: "items", browse: true})).total).toBe(0)

    const result = await kernel.documents.batch("items", [
      {documentId: "a", fields: {title: "Alpha"}},
      {documentId: "b", fields: {title: "Beta"}},
    ])
    expect(result.indexed).toBe(2)
    expect(result.documents.map(document => document.documentId)).toEqual(["a", "b"])
    expect((await kernel.search.query({index: "items", browse: true})).total).toBe(2)
    expect((await kernel.documents.batch("items", [])).indexed).toBe(0)
  })
})

describe("full-text search, filters, facets and highlighting", () => {
  it("ranks relevant documents, highlights matched tokens and masks hidden fields", async () => {
    const {kernel} = await makeKernel()
    await seedProducts(kernel)
    const result = await kernel.search.query({index: "products", q: "wireless headphones"})
    expect(result.index).toBe("products")
    expect(result.mode).toBe("full-text")
    expect(result.total).toBe(3)
    expect(result.hits[0].documentId).toBe("p1")
    expect(result.hits[0].score).toBeGreaterThan(result.hits[1].score)
    expect(result.trace.mode).toBe("full-text")
    expect(result.trace.textWeight).toBe(1)
    expect(result.trace.vectorWeight).toBe(0)
    expect(result.hits[0].highlights.title?.[0]).toContain("<mark>Wireless</mark>")
    expect(result.hits[0].highlights.title?.[0]).toContain("<mark>Headphones</mark>")
    expect(result.hits[0].fields.secret).toBe("[masked]")
    expect(JSON.stringify(result.hits[0])).not.toContain("zzz-confidential")
    expect(JSON.stringify(result.hits[0].highlights)).not.toContain("secret")

    const secretSearch = await kernel.search.query({index: "products", q: "zzz-confidential"})
    expect(secretSearch.total).toBe(0)

    const french = await kernel.indexes.create({
      name: "fr",
      fields: [{name: "title", type: "text", searchable: true}],
    })
    expect(french.name).toBe("fr")
    await kernel.documents.index("fr", {documentId: "a", fields: {title: "La recherche est utile"}})
    const stopwordOnly = await kernel.search.query({index: "fr", q: "la est"})
    expect(stopwordOnly.total).toBe(0)
    const withStopword = await kernel.search.query({index: "fr", q: "la recherche"})
    expect(withStopword.hits.map(hit => hit.documentId)).toEqual(["a"])
  })

  it("paginates, enforces quotas and rejects empty queries", async () => {
    const {kernel} = await makeKernel({maxPageSize: 3, defaultPageSize: 2})
    await seedProducts(kernel)
    const page = await kernel.search.query({index: "products", browse: true, limit: 2, offset: 1})
    expect(page.total).toBe(4)
    expect(page.hits).toHaveLength(2)
    expect(page.page).toEqual({limit: 2, offset: 1, total: 4})
    const defaultPage = await kernel.search.query({index: "products", browse: true})
    expect(defaultPage.hits).toHaveLength(2)

    const quota = await expectReject(kernel.search.query({index: "products", browse: true, limit: 4}), SEARCH_ERRORS.QUOTA_EXCEEDED.code)
    expect(quota.details.dimension).toBe("maxPageSize")
    await expectReject(kernel.search.query({index: "products", q: ""}), SEARCH_ERRORS.QUERY_EMPTY.code)
    await expectReject(kernel.search.query({index: "products", q: ""}), SEARCH_ERRORS.QUERY_EMPTY.code)
    await expectReject(kernel.search.query({index: "products", q: "x".repeat(513)}), SEARCH_ERRORS.QUERY_TOO_LONG.code)
    await expectReject(kernel.search.query({index: "products", browse: true, limit: 0}), SEARCH_ERRORS.QUERY_INVALID.code)
    await expectReject(kernel.search.query({index: "products", browse: true, offset: -1}), SEARCH_ERRORS.QUERY_INVALID.code)
    await expectReject(kernel.search.query({index: "products", browse: true, mode: "semantic" as any}), SEARCH_ERRORS.QUERY_INVALID.code)
  })

  it("applies eq, in, range and boolean filters before returning results", async () => {
    const {kernel} = await makeKernel()
    await seedProducts(kernel)
    expect((await kernel.search.query({index: "products", browse: true, filters: [{field: "category", op: "eq", value: "audio"}]})).total).toBe(3)
    expect((await kernel.search.query({index: "products", browse: true, filters: [{field: "tags", op: "eq", value: "wireless"}]})).hits.map(hit => hit.documentId).sort()).toEqual(["p1", "p3"])
    expect((await kernel.search.query({index: "products", browse: true, filters: [{field: "tags", op: "in", values: ["watch", "speaker"]}]})).hits.map(hit => hit.documentId).sort()).toEqual(["p3", "p4"])
    expect((await kernel.search.query({index: "products", browse: true, filters: [{field: "price", op: "range", gte: 100, lte: 250}]})).hits.map(hit => hit.documentId).sort()).toEqual(["p1", "p4"])
    expect((await kernel.search.query({index: "products", browse: true, filters: [{field: "price", op: "range", lt: 100}]})).hits.map(hit => hit.documentId).sort()).toEqual(["p2", "p3"])
    expect((await kernel.search.query({index: "products", browse: true, filters: [{field: "inStock", op: "boolean", value: false}]})).hits.map(hit => hit.documentId)).toEqual(["p3"])
    expect((await kernel.search.query({index: "products", browse: true, filters: [{field: "inStock", op: "boolean"}]})).total).toBe(3)
    const combined = await kernel.search.query({
      index: "products",
      q: "headphones",
      filters: [{field: "category", op: "eq", value: "audio"}, {field: "inStock", op: "boolean", value: true}],
    })
    expect(combined.hits.map(hit => hit.documentId).sort()).toEqual(["p1", "p2"])

    await expectReject(kernel.search.query({index: "products", browse: true, filters: [{field: "description", op: "eq", value: "x"}]}), SEARCH_ERRORS.QUERY_INVALID.code)
    await expectReject(kernel.search.query({index: "products", browse: true, filters: [{field: "missing", op: "eq", value: "x"}]}), SEARCH_ERRORS.QUERY_INVALID.code)
    await expectReject(kernel.search.query({index: "products", browse: true, filters: [{field: "price", op: "range"}]}), SEARCH_ERRORS.QUERY_INVALID.code)
    await expectReject(kernel.search.query({index: "products", browse: true, filters: [{field: "category", op: "in", values: []}]}), SEARCH_ERRORS.QUERY_INVALID.code)
    await expectReject(kernel.search.query({index: "products", browse: true, filters: [{field: "price", op: "regex", value: "1"} as any]}), SEARCH_ERRORS.QUERY_INVALID.code)
  })

  it("computes facet counts consistent with filters and supports numeric ranges", async () => {
    const {kernel} = await makeKernel()
    await seedProducts(kernel)
    const all = await kernel.search.query({index: "products", browse: true, facets: ["category", "tags"]})
    expect(all.facets.find(facet => facet.field === "category")?.values).toEqual([
      {value: "audio", count: 3},
      {value: "wearables", count: 1},
    ])
    const tags = all.facets.find(facet => facet.field === "tags")?.values ?? []
    expect(tags.find(entry => entry.value === "wireless")?.count).toBe(2)
    expect(tags.find(entry => entry.value === "watch")?.count).toBe(1)

    const audio = await kernel.search.query({
      index: "products",
      browse: true,
      filters: [{field: "category", op: "eq", value: "audio"}],
      facets: ["category", "tags"],
    })
    expect(audio.total).toBe(3)
    expect(audio.facets.find(facet => facet.field === "category")?.values).toEqual([{value: "audio", count: 3}])
    expect(audio.facets.find(facet => facet.field === "tags")?.values.find(entry => entry.value === "wireless")?.count).toBe(2)

    const wireless = await kernel.search.query({
      index: "products",
      browse: true,
      filters: [{field: "tags", op: "eq", value: "wireless"}],
      facets: ["category"],
    })
    expect(wireless.facets[0].values).toEqual([{value: "audio", count: 2}])

    const queried = await kernel.search.query({index: "products", q: "headphones", facets: ["category"]})
    expect(queried.total).toBe(2)
    expect(queried.facets[0].values).toEqual([{value: "audio", count: 2}])

    const ranged = await kernel.search.query({
      index: "products",
      browse: true,
      facets: ["price"],
      facetRanges: {price: [{key: "under100", to: 100}, {key: "100plus", from: 100, to: 250}]},
    })
    const price = ranged.facets[0]
    expect(price.ranges).toEqual([
      {key: "under100", to: 100, count: 2},
      {key: "100plus", from: 100, to: 250, count: 2},
    ])

    const facetQuery = await kernel.search.facets({index: "products", q: "headphones", facets: ["category"]})
    expect(facetQuery.total).toBe(2)
    expect(facetQuery.facets[0].field).toBe("category")

    await expectReject(kernel.search.query({index: "products", browse: true, facets: ["description"]}), SEARCH_ERRORS.QUERY_INVALID.code)
    await expectReject(kernel.search.query({index: "products", browse: true, facets: ["secret"]}), SEARCH_ERRORS.QUERY_INVALID.code)
    await expectReject(kernel.search.query({index: "products", browse: true, facets: ["missing"]}), SEARCH_ERRORS.QUERY_INVALID.code)
  })
})

describe("synonyms and ranking profiles", () => {
  it("manages synonym sets, validates groups and expands queries", async () => {
    const {kernel} = await makeKernel()
    await kernel.indexes.create({
      name: "devices",
      fields: [
        {name: "title", type: "text", searchable: true},
        {name: "category", type: "keyword", filterable: true, facetable: true},
      ],
    })
    await kernel.documents.batch("devices", [
      {documentId: "d1", fields: {title: "Wireless Headphones", category: "audio"}},
      {documentId: "d2", fields: {title: "Wireless Earphones", category: "audio"}},
    ])
    expect((await kernel.search.query({index: "devices", q: "headphones"})).hits.map(hit => hit.documentId)).toEqual(["d1"])

    await expectReject(kernel.synonyms.create({index: "devices", locale: "en", groups: []}), SEARCH_ERRORS.SYNONYM_INVALID.code)
    await expectReject(kernel.synonyms.create({index: "devices", locale: "en", groups: [["headphones"]]}), SEARCH_ERRORS.SYNONYM_INVALID.code)
    await expectReject(kernel.synonyms.create({index: "devices", locale: "en", groups: [["headphones", "headphones"]]}), SEARCH_ERRORS.SYNONYM_INVALID.code)
    await expectReject(kernel.synonyms.create({index: "devices", locale: "en", groups: [["headphones", "earphones"], ["earphones", "cans"]]}), SEARCH_ERRORS.SYNONYM_INVALID.code)
    await expectReject(kernel.synonyms.create({index: "devices", locale: "bad locale", groups: [["a", "b"]]}), SEARCH_ERRORS.SYNONYM_INVALID.code)
    await expectReject(kernel.synonyms.create({index: "missing", locale: "en", groups: [["a", "b"]]}), SEARCH_ERRORS.INDEX_NOT_FOUND.code)

    const created = await kernel.synonyms.create({
      index: "devices",
      locale: "en",
      groups: [["headphones", "earphones"]],
    })
    expect(created.status).toBe("active")
    const expanded = await kernel.search.query({index: "devices", q: "headphones", locale: "en"})
    expect(expanded.hits.map(hit => hit.documentId).sort()).toEqual(["d1", "d2"])
    expect(expanded.trace.synonymExpansion).toBe(true)
    const d1 = expanded.hits.find(hit => hit.documentId === "d1")!
    const d2 = expanded.hits.find(hit => hit.documentId === "d2")!
    expect(d1.score).toBeGreaterThan(d2.score)
    expect((await kernel.search.query({index: "devices", q: "headphones", locale: "fr"})).total).toBe(1)

    const listed = await kernel.synonyms.list("devices", undefined)
    expect(listed).toHaveLength(1)
    const updated = await kernel.synonyms.update(created.id, {status: "disabled"})
    expect(updated.status).toBe("disabled")
    expect((await kernel.search.query({index: "devices", q: "headphones", locale: "en"})).total).toBe(1)
    await kernel.synonyms.update(created.id, {status: "active", groups: [["headphones", "cans"]]})
    expect((await kernel.search.query({index: "devices", q: "headphones", locale: "en"})).total).toBe(1)
    const deleted = await kernel.synonyms.delete(created.id)
    expect(deleted.deleted).toBe(true)
    await expectReject(kernel.synonyms.get(created.id), SEARCH_ERRORS.SYNONYM_NOT_FOUND.code)
  })

  it("creates, updates and applies ranking profiles", async () => {
    const {kernel} = await makeKernel()
    await kernel.indexes.create({
      name: "ranked",
      fields: [
        {name: "title", type: "text", searchable: true, weight: 1},
        {name: "body", type: "text", searchable: true, weight: 1},
        {name: "category", type: "keyword", filterable: true},
      ],
    })
    await kernel.documents.batch("ranked", [
      {documentId: "d1", fields: {title: "Phone", body: "Standard model", category: "normal"}},
      {documentId: "d2", fields: {title: "Phone", body: "Standard model", category: "featured"}},
    ])
    const baseline = await kernel.search.query({index: "ranked", q: "phone"})
    expect(baseline.hits.find(hit => hit.documentId === "d2")!.score).toBe(baseline.hits.find(hit => hit.documentId === "d1")!.score)

    await expectReject(kernel.rankings.create({
      name: "bad",
      indexName: "ranked",
      fieldWeights: {missing: 2},
    }), SEARCH_ERRORS.RANKING_PROFILE_INVALID.code)
    await expectReject(kernel.rankings.create({name: "bad", fieldWeights: {title: -1}}), SEARCH_ERRORS.RANKING_PROFILE_INVALID.code)
    await expectReject(kernel.rankings.create({name: "  "}), SEARCH_ERRORS.RANKING_PROFILE_INVALID.code)
    await expectReject(kernel.rankings.create({name: "bad", indexName: "ranked", boostRules: [{field: "nope", weight: 1}]}), SEARCH_ERRORS.RANKING_PROFILE_INVALID.code)

    const profile = await kernel.rankings.create({
      name: "featured-first",
      indexName: "ranked",
      fieldWeights: {title: 4},
      boostRules: [{field: "category", value: "featured", weight: 50}],
      phraseBoost: 0,
    })
    expect(profile.name).toBe("featured-first")
    await expectReject(kernel.rankings.create({name: "featured-first", indexName: "ranked"}), SEARCH_ERRORS.RANKING_PROFILE_INVALID.code)
    const ranked = await kernel.search.query({index: "ranked", q: "phone", rankingProfile: "featured-first"})
    expect(ranked.hits[0].documentId).toBe("d2")
    expect(ranked.trace.rankingProfile).toBe("featured-first")
    expect(ranked.hits[0].score).toBeGreaterThan(ranked.hits[1].score)

    const updated = await kernel.rankings.update(profile.id, {
      boostRules: [{field: "category", value: "normal", weight: 50}],
      phraseBoost: 1.5,
    })
    expect(updated.phraseBoost).toBe(1.5)
    const reversed = await kernel.search.query({index: "ranked", q: "phone", rankingProfile: profile.id})
    expect(reversed.hits[0].documentId).toBe("d1")
    expect((await kernel.rankings.list()).map(item => item.name)).toEqual(["featured-first"])
    await expectReject(kernel.search.query({index: "ranked", q: "phone", rankingProfile: "missing"}), SEARCH_ERRORS.RANKING_PROFILE_NOT_FOUND.code)
    await expectReject(kernel.rankings.update("missing", {name: "x"}), SEARCH_ERRORS.RANKING_PROFILE_NOT_FOUND.code)
    expect((await kernel.rankings.delete(profile.id)).deleted).toBe(true)
    expect(await kernel.rankings.list()).toHaveLength(0)
  })
})

describe("hybrid and vector search", () => {
  it("uses deterministic hash embeddings, cosine similarity and weighted hybrid scoring", async () => {
    const {kernel} = await makeKernel({embeddings: {dimensions: 8}, hybrid: {textWeight: 0.7, vectorWeight: 0.3}})
    await kernel.indexes.create({
      name: "semantic",
      fields: [
        {name: "title", type: "text", searchable: true},
        {name: "category", type: "keyword", filterable: true, facetable: true},
        {name: "embedding", type: "vector", vectorDimensions: 8},
      ],
    })
    await kernel.documents.batch("semantic", [
      {documentId: "d1", fields: {title: "Wireless headphones", category: "audio"}},
      {documentId: "d2", fields: {title: "Wired studio headphones", category: "audio"}},
      {documentId: "d3", fields: {title: "Portable bluetooth speaker", category: "audio"}},
    ])
    const vector = await kernel.search.query({index: "semantic", q: "wireless headphones", mode: "vector"})
    expect(vector.mode).toBe("vector")
    expect(vector.hits[0].documentId).toBe("d1")
    expect(vector.trace.embeddingProvider).toBe("hash")
    expect(vector.trace.vectorWeight).toBe(1)
    expect(vector.hits[0].score).toBeGreaterThan(0.8)

    const explicit = await kernel.search.query({
      index: "semantic",
      vector: hashEmbedding("wireless headphones", 8),
      mode: "vector",
    })
    expect(explicit.hits[0].documentId).toBe("d1")

    const hybrid = await kernel.search.query({index: "semantic", q: "headphones", mode: "hybrid"})
    expect(hybrid.mode).toBe("hybrid")
    expect(hybrid.trace.mode).toBe("hybrid")
    expect(hybrid.trace.textWeight).toBeCloseTo(0.7, 5)
    expect(hybrid.trace.vectorWeight).toBeCloseTo(0.3, 5)
    expect(hybrid.hits.length).toBeGreaterThanOrEqual(2)
    expect(hybrid.trace.reranked).toBe(false)

    const profile = await kernel.rankings.create({
      name: "vector-heavy",
      indexName: "semantic",
      textWeight: 0.2,
      vectorWeight: 0.8,
    })
    const weighted = await kernel.search.query({index: "semantic", q: "headphones", mode: "hybrid", rankingProfile: profile.id})
    expect(weighted.trace.textWeight).toBeCloseTo(0.2, 5)
    expect(weighted.trace.vectorWeight).toBeCloseTo(0.8, 5)

    const reranked = await kernel.search.query({index: "semantic", q: "headphones", mode: "full-text", filters: []})
    expect(reranked.hits.length).toBeGreaterThan(0)

    const {kernel: rerankKernel} = await makeKernel({embeddings: {dimensions: 8}}, {
      hooks: {
        rerank: async ({hits}) => [...hits].reverse().map((hit, index) => ({...hit, score: 100 - index})),
      },
    })
    await rerankKernel.indexes.create({
      name: "semantic",
      fields: [
        {name: "title", type: "text", searchable: true},
        {name: "embedding", type: "vector", vectorDimensions: 8},
      ],
    })
    await rerankKernel.documents.batch("semantic", [
      {documentId: "a", fields: {title: "alpha phone"}},
      {documentId: "b", fields: {title: "beta phone"}},
    ])
    const rerankedResult = await rerankKernel.search.query({index: "semantic", q: "phone", mode: "hybrid"})
    expect(rerankedResult.trace.reranked).toBe(true)
    expect(rerankedResult.hits[0].score).toBe(100)
  })

  it("uses injected embedding providers and refuses missing embeddings", async () => {
    const provider: EmbeddingProvider = {
      name: "fake",
      dimensions: 4,
      embed(texts: string[]) {
        return texts.map(text => {
          const lower = text.toLowerCase()
          if (lower.includes("wireless")) return [1, 0, 0, 0]
          if (lower.includes("speaker")) return [0, 1, 0, 0]
          return [0.6, 0.8, 0, 0]
        })
      },
    }
    const {kernel} = await makeKernel({embeddings: {dimensions: 4}}, {embeddingProvider: provider})
    await kernel.indexes.create({
      name: "semantic",
      fields: [
        {name: "title", type: "text", searchable: true},
        {name: "embedding", type: "vector", vectorDimensions: 4},
      ],
    })
    await kernel.documents.batch("semantic", [
      {documentId: "d1", fields: {title: "Wireless audio"}},
      {documentId: "d2", fields: {title: "Bluetooth speaker"}},
    ])
    const vector = await kernel.search.query({index: "semantic", q: "wireless", mode: "vector"})
    expect(vector.trace.embeddingProvider).toBe("fake")
    expect(vector.hits[0].documentId).toBe("d1")
    expect(vector.hits[0].score).toBeCloseTo(1, 5)

    const mismatch = await expectReject(kernel.search.query({
      index: "semantic",
      vector: [1, 0],
      mode: "vector",
    }), SEARCH_ERRORS.EMBEDDINGS_MISSING.code)
    expect(mismatch.details.reason).toBe("dimensions")
  })

  it("refuses vector search when vectors or provider are missing", async () => {
    const {kernel} = await makeKernel({embeddings: {enabled: false, dimensions: 4}, capabilities: [...["foundation", "full-text", "hybrid", "vector"]]})
    await kernel.indexes.create({
      name: "no-vector",
      fields: [{name: "title", type: "text", searchable: true}],
    })
    await kernel.documents.index("no-vector", {documentId: "d1", fields: {title: "hello"}})
    await expectReject(kernel.search.query({index: "no-vector", q: "hello", mode: "vector"}), SEARCH_ERRORS.EMBEDDINGS_MISSING.code)

    await kernel.indexes.create({
      name: "vectors",
      fields: [
        {name: "title", type: "text", searchable: true},
        {name: "embedding", type: "vector", vectorDimensions: 4},
      ],
    })
    await kernel.documents.index("vectors", {documentId: "d1", fields: {title: "hello"}})
    const noProvider = await expectReject(kernel.search.query({index: "vectors", q: "hello", mode: "vector"}), SEARCH_ERRORS.EMBEDDINGS_MISSING.code)
    expect(noProvider.details.reason).toBe("provider")
    const noDocs = await expectReject(kernel.search.query({
      index: "vectors",
      vector: [1, 0, 0, 0],
      mode: "vector",
    }), SEARCH_ERRORS.EMBEDDINGS_MISSING.code)
    expect(noDocs.details.reason).toBe("documents")
  })
})
