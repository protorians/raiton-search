import "reflect-metadata"
import crypto from "node:crypto"
import {afterEach, describe, expect, it} from "bun:test"
import {SEARCH_ERRORS, SearchError, type FieldDefinition} from "../source/index.ts"
import {clean, makeKernel} from "./helpers.ts"

afterEach(() => clean())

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

describe("multi-tenant isolation", () => {
  const fields: FieldDefinition[] = [
    {name: "title", type: "text", searchable: true},
    {name: "category", type: "keyword", filterable: true, facetable: true},
  ]

  it("requires a tenant and never leaks documents or indexes across tenants", async () => {
    const {kernel, adapter} = await makeKernel({multiTenant: true})
    const alpha = {tenantId: "alpha", actorId: "user-a"}
    const beta = {tenantId: "beta", actorId: "user-b"}

    await expectReject(kernel.indexes.create({name: "products", fields}, {}), SEARCH_ERRORS.TENANT_REQUIRED.code)
    await kernel.indexes.create({name: "products", fields}, alpha)
    await kernel.indexes.create({name: "products", fields}, beta)
    await kernel.documents.batch("products", [
      {documentId: "a1", fields: {title: "Alpha wireless", category: "audio"}},
      {documentId: "a2", fields: {title: "Alpha speaker", category: "audio"}},
    ], alpha)
    await kernel.documents.batch("products", [
      {documentId: "b1", fields: {title: "Beta wireless", category: "audio"}},
    ], beta)

    await expectReject(kernel.search.query({index: "products", q: "wireless"}, {}), SEARCH_ERRORS.TENANT_REQUIRED.code)
    await expectReject(kernel.documents.index("products", {documentId: "x", fields: {title: "x"}}, {}), SEARCH_ERRORS.TENANT_REQUIRED.code)

    const alphaResults = await kernel.search.query({index: "products", q: "wireless"}, alpha)
    expect(alphaResults.total).toBe(1)
    expect(alphaResults.hits.map(hit => hit.documentId)).toEqual(["a1"])
    const betaResults = await kernel.search.query({index: "products", q: "wireless"}, beta)
    expect(betaResults.total).toBe(1)
    expect(betaResults.hits.map(hit => hit.documentId)).toEqual(["b1"])
    const alphaBrowse = await kernel.search.query({index: "products", browse: true}, alpha)
    expect(alphaBrowse.total).toBe(2)

    // Cross-tenant read/delete/index access returns the same not-found refusal.
    await expectReject(kernel.documents.get("products", "b1", alpha), SEARCH_ERRORS.DOCUMENT_NOT_FOUND.code)
    await expectReject(kernel.documents.delete("products", "b1", alpha), SEARCH_ERRORS.DOCUMENT_NOT_FOUND.code)
    await expectReject(kernel.indexes.delete("products", {tenantId: "missing"}), SEARCH_ERRORS.INDEX_NOT_FOUND.code)
    expect((await kernel.indexes.list(alpha)).every(index => index.tenantId === "alpha")).toBe(true)
    expect((await kernel.documents.get("products", "a1", alpha)).documentId).toBe("a1")
    expect(await adapter.documents.count({tenantId: "alpha"})).toBe(2)
    expect(await adapter.documents.count({tenantId: "beta"})).toBe(1)

    // A client-supplied tenant or tenant filter cannot override the server tenant.
    await expectReject(
      kernel.search.query({index: "products", q: "wireless", tenantId: "alpha"}, beta),
      SEARCH_ERRORS.TENANT_FORBIDDEN.code,
    )
    await expectReject(
      kernel.search.query({index: "products", browse: true, filters: [{field: "tenantId", op: "eq", value: "alpha"}]}, beta),
      SEARCH_ERRORS.TENANT_FORBIDDEN.code,
    )
    const auditsAlpha = await kernel.audit.list({tenantId: "alpha"})
    const auditsBeta = await kernel.audit.list({tenantId: "beta"})
    expect(auditsAlpha.every(entry => entry.tenantId === "alpha")).toBe(true)
    expect(auditsBeta.every(entry => entry.tenantId === "beta")).toBe(true)
  })
})

describe("ACL, principal, organization and request context security", () => {
  async function secureKernel() {
    const harness = await makeKernel()
    const {kernel} = harness
    await kernel.indexes.create({
      name: "secure",
      fields: [{name: "title", type: "text", searchable: true}],
    })
    await kernel.documents.batch("secure", [
      {documentId: "docA", fields: {title: "alpha secret"}, acl: ["user-a"], ownerId: "user-a"},
      {documentId: "docB", fields: {title: "beta secret"}, acl: ["user-b"], ownerId: "user-b"},
      {documentId: "docPublic", fields: {title: "public document"}, acl: ["*"]},
      {documentId: "docOrg", fields: {title: "organization document"}, organizationId: "org-1", acl: ["*"]},
      {documentId: "docOwner", fields: {title: "owner document"}, ownerId: "owner-1", organizationId: "org-2", acl: ["owner-1"]},
      {documentId: "docRole", fields: {title: "editors document"}, acl: ["editors"]},
    ])
    return harness
  }

  it("filters results fail-closed by principal, role, organization and ACL", async () => {
    const {kernel} = await secureKernel()
    const asA = await kernel.search.query({index: "secure", q: "secret"}, {actorId: "user-a"})
    expect(asA.hits.map(hit => hit.documentId)).toEqual(["docA"])
    const asB = await kernel.search.query({index: "secure", q: "secret"}, {actorId: "user-b"})
    expect(asB.hits.map(hit => hit.documentId)).toEqual(["docB"])
    const anonymous = await kernel.search.query({index: "secure", q: "secret"})
    expect(anonymous.total).toBe(0)
    const publicQuery = await kernel.search.query({index: "secure", q: "public"})
    expect(publicQuery.hits.map(hit => hit.documentId)).toEqual(["docPublic"])
    const asEditor = await kernel.search.query({index: "secure", q: "editors"}, {actorId: "someone", roles: ["editors"]})
    expect(asEditor.hits.map(hit => hit.documentId)).toEqual(["docRole"])

    const deniedOrg = await kernel.search.query({index: "secure", q: "organization"}, {actorId: "user-a"})
    expect(deniedOrg.total).toBe(0)
    const allowedOrg = await kernel.search.query({index: "secure", q: "organization"}, {actorId: "user-a", organizationId: "org-1"})
    expect(allowedOrg.hits.map(hit => hit.documentId)).toEqual(["docOrg"])
    const owner = await kernel.search.query({index: "secure", q: "owner"}, {actorId: "owner-1"})
    expect(owner.hits.map(hit => hit.documentId)).toEqual(["docOwner"])
    const otherUser = await kernel.search.query({index: "secure", q: "owner"}, {actorId: "intruder", organizationId: "org-2"})
    expect(otherUser.total).toBe(0)

    // Metadata filters cannot bypass access checks.
    const bypass = await kernel.search.query({
      index: "secure",
      q: "owner",
      filters: [{field: "ownerId", op: "eq", value: "owner-1"}],
    }, {actorId: "user-a", organizationId: "org-2"})
    expect(bypass.total).toBe(0)
    const orgBypass = await kernel.search.query({
      index: "secure",
      q: "organization",
      filters: [{field: "organizationId", op: "eq", value: "org-1"}],
    }, {actorId: "user-a"})
    expect(orgBypass.total).toBe(0)

    await expectReject(kernel.documents.get("secure", "docB", {actorId: "user-a"}), SEARCH_ERRORS.DOCUMENT_NOT_FOUND.code)
    expect((await kernel.documents.get("secure", "docA", {actorId: "user-a"})).documentId).toBe("docA")
    await expectReject(kernel.documents.delete("secure", "docB", {actorId: "user-a"}), SEARCH_ERRORS.DOCUMENT_NOT_FOUND.code)
    expect((await kernel.documents.get("secure", "docB", {actorId: "user-b"})).documentId).toBe("docB")
  })

  it("writes sanitized audits with actor, tenant, resource, decision and correlation", async () => {
    const {kernel} = await secureKernel()
    const ctx = {actorId: "user-a", correlationId: "corr-42"}
    await kernel.documents.index("secure", {
      documentId: "docC",
      fields: {title: "audited"},
      acl: ["user-a"],
    }, ctx)
    const entry = await kernel.audit.record({
      action: "test.sensitive",
      resource: "document",
      resourceId: "docC",
      decision: "allow",
      detail: {password: "hunter2", token: "abc", reason: "ok"},
      tenantId: "tenant-1",
    }, ctx)
    expect(entry.actorId).toBe("user-a")
    expect(entry.tenantId).toBe("tenant-1")
    expect(entry.correlationId).toBe("corr-42")
    expect(entry.resource).toBe("document")
    expect(entry.resourceId).toBe("docC")
    expect(entry.decision).toBe("allow")
    expect(entry.detail?.password).toBe("[redacted]")
    expect(entry.detail?.token).toBe("[redacted]")
    expect(entry.detail?.reason).toBe("ok")
    const recorded = await kernel.audit.list({actorId: "user-a"})
    expect(recorded.some(item => item.action === "document.index")).toBe(true)
    const published = kernel.events.published()
    expect(published.some(event => event.name === "search.audit.recorded")).toBe(true)
    expect(JSON.stringify(published)).not.toContain("hunter2")
  })
})

describe("capability gating, quotas and ecosystem hooks", () => {
  it("refuses disabled capabilities without writing records", async () => {
    const {kernel, adapter} = await makeKernel({capabilities: ["foundation", "full-text"]})
    await kernel.indexes.create({
      name: "products",
      fields: [{name: "title", type: "text", searchable: true}],
    })
    await kernel.documents.index("products", {documentId: "d1", fields: {title: "hello"}})
    expect((await kernel.search.query({index: "products", q: "hello"})).total).toBe(1)

    await expectReject(kernel.search.query({index: "products", q: "hello", facets: ["title"]}), SEARCH_ERRORS.CAPABILITY_DISABLED.code)
    await expectReject(kernel.search.facets({index: "products", q: "hello", facets: ["title"]}), SEARCH_ERRORS.CAPABILITY_DISABLED.code)
    await expectReject(kernel.search.query({index: "products", q: "hello", mode: "hybrid"}), SEARCH_ERRORS.CAPABILITY_DISABLED.code)
    await expectReject(kernel.search.query({index: "products", q: "hello", mode: "vector"}), SEARCH_ERRORS.CAPABILITY_DISABLED.code)
    await expectReject(kernel.synonyms.create({index: "products", locale: "en", groups: [["a", "b"]]}), SEARCH_ERRORS.CAPABILITY_DISABLED.code)
    await expectReject(kernel.synonyms.list("products"), SEARCH_ERRORS.CAPABILITY_DISABLED.code)
    await expectReject(kernel.reindex.start({index: "products"}), SEARCH_ERRORS.CAPABILITY_DISABLED.code)
    await expectReject(kernel.reindex.list(), SEARCH_ERRORS.CAPABILITY_DISABLED.code)
    expect(await adapter.synonyms.count()).toBe(0)
    expect(await adapter.reindexJobs.count()).toBe(0)

    const {kernel: foundationOnly} = await makeKernel({capabilities: ["foundation"]})
    await expectReject(foundationOnly.indexes.create({
      name: "products",
      fields: [{name: "title", type: "text"}],
    }), SEARCH_ERRORS.CAPABILITY_DISABLED.code)
    await expectReject(foundationOnly.search.query({q: "hello"}), SEARCH_ERRORS.CAPABILITY_DISABLED.code)
    expect((await foundationOnly.health()).status).toBe("healthy")
  })

  it("enforces index, document and page quotas with explicit dimensions", async () => {
    const {kernel} = await makeKernel({
      quotas: {maxIndexes: 1, maxDocumentsPerIndex: 2},
      maxPageSize: 2,
      defaultPageSize: 2,
    })
    await kernel.indexes.create({
      name: "products",
      fields: [{name: "title", type: "text", searchable: true}],
    })
    const indexQuota = await expectReject(kernel.indexes.create({
      name: "other",
      fields: [{name: "title", type: "text"}],
    }), SEARCH_ERRORS.QUOTA_EXCEEDED.code)
    expect(indexQuota.details.dimension).toBe("maxIndexes")

    await kernel.documents.batch("products", [
      {documentId: "d1", fields: {title: "one"}},
      {documentId: "d2", fields: {title: "two"}},
    ])
    const docQuota = await expectReject(kernel.documents.index("products", {documentId: "d3", fields: {title: "three"}}), SEARCH_ERRORS.QUOTA_EXCEEDED.code)
    expect(docQuota.details.dimension).toBe("maxDocumentsPerIndex")
    // Updating an existing document does not consume extra quota.
    expect((await kernel.documents.index("products", {documentId: "d1", fields: {title: "one updated"}})).version).toBe(2)
    const pageQuota = await expectReject(kernel.search.query({index: "products", browse: true, limit: 3}), SEARCH_ERRORS.QUOTA_EXCEEDED.code)
    expect(pageQuota.details.dimension).toBe("maxPageSize")
  })

  it("applies injected embeddings, vault encryption/signing/blind index and compliance evidence", async () => {
    const evidence: any[] = []
    const hooks = {
      vault: {
        encrypt: async ({field, value}: any) => `enc:${field}:${Buffer.from(String(value)).toString("base64")}`,
        sign: async ({resource}: any) => `sig:${resource}`,
        blindIndex: ({field, value}: any) => crypto.createHash("sha256")
          .update(`${field}:${String(value)}`)
          .digest("hex"),
      },
      compliance: {
        evidence: async (input: any) => {
          evidence.push(input)
        },
      },
    }
    const {kernel, adapter} = await makeKernel({}, {
      hooks,
      embeddingProvider: {name: "zero", dimensions: 4, embed: texts => texts.map(() => [0, 0, 0, 0])},
    })
    await kernel.indexes.create({
      name: "vaulted",
      fields: [
        {name: "title", type: "text", searchable: true},
        {name: "email", type: "keyword", filterable: true, masked: true, blindIndex: true},
      ],
    })
    await kernel.documents.index("vaulted", {
      documentId: "v1",
      fields: {title: "Alice profile", email: "Alice@Example.com"},
    })
    const stored = await adapter.documents.findOne({documentId: "v1"})
    expect(String(stored?.fields.email)).toStartWith("enc:email:")
    expect(JSON.stringify(stored?.fields)).not.toContain("Alice@Example.com")
    expect(stored?.blindIndexes.email).toBeTruthy()

    const result = await kernel.search.query({
      index: "vaulted",
      q: "alice",
      filters: [{field: "email", op: "eq", value: "Alice@Example.com"}],
    })
    expect(result.total).toBe(1)
    expect(result.hits[0].fields.email).toBe("[masked]")
    expect(JSON.stringify(result.hits[0])).not.toContain("Alice@Example.com")
    expect((await kernel.search.query({
      index: "vaulted",
      q: "alice",
      filters: [{field: "email", op: "eq", value: "bob@example.com"}],
    })).total).toBe(0)

    expect(evidence.length).toBeGreaterThan(0)
    expect(evidence.every(item => typeof item.action === "string" && item.decision)).toBe(true)
    const audits = await kernel.audit.list()
    expect(audits.some(entry => typeof entry.detail?.signature === "string" && String(entry.detail?.signature).startsWith("sig:"))).toBe(true)
  })
})
