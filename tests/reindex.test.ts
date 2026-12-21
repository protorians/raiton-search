import "reflect-metadata"
import {afterEach, describe, expect, it} from "bun:test"
import {SEARCH_ERRORS, SearchError} from "../source/index.ts"
import {clean, makeKernel, TestClock} from "./helpers.ts"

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

async function seedIndex(clock: TestClock, docs = 5) {
  const harness = await makeKernel({reindex: {batchSize: 2, keepOldVersions: true}}, {clock})
  const {kernel} = harness
  await kernel.indexes.create({
    name: "products",
    fields: [
      {name: "title", type: "text", searchable: true},
      {name: "category", type: "keyword", filterable: true, facetable: true},
    ],
  })
  for (let index = 1; index <= docs; index++) {
    clock.advance(1000)
    await kernel.documents.index("products", {
      documentId: `d${index}`,
      fields: {title: `Product ${index} wireless`, category: index % 2 === 0 ? "even" : "odd"},
    })
  }
  return harness
}

describe("reindexing", () => {
  it("builds a new version in batches, keeps the old index serving, and switches atomically", async () => {
    const clock = new TestClock()
    const {kernel, adapter} = await seedIndex(clock)
    const events: string[] = []
    kernel.on("ReindexStarted", () => {
      events.push("started")
    })
    kernel.on("ReindexCompleted", () => {
      events.push("completed")
    })
    kernel.on("ReindexSwitched", () => {
      events.push("switched")
    })

    const job = await kernel.reindex.start({index: "products", mode: "full"})
    expect(job.status).toBe("pending")
    expect(job.sourceVersion).toBe(1)
    expect(job.targetVersion).toBe(2)
    expect(job.total).toBe(5)
    expect(events).toEqual(["started"])

    const targetBefore = await adapter.indices.findById(job.targetIndexId)
    expect(targetBefore?.active).toBe(false)
    expect(targetBefore?.status).toBe("building")
    // Old version keeps serving while the new one is built.
    const before = await kernel.search.query({index: "products", q: "wireless"})
    expect(before.indexVersion).toBe(1)
    expect(before.total).toBe(5)

    const paused = await kernel.reindex.process(job.id, {maxBatches: 1})
    expect(paused.status).toBe("paused")
    expect(paused.processed).toBe(2)
    expect(paused.cursor).toBeTruthy()
    expect((await kernel.search.query({index: "products", q: "wireless"})).indexVersion).toBe(1)

    const completed = await kernel.reindex.process(job.id)
    expect(completed.status).toBe("completed")
    expect(completed.processed).toBe(5)
    expect(events).toEqual(["started", "completed"])
    expect((await kernel.search.query({index: "products", q: "wireless"})).indexVersion).toBe(1)

    await expectReject(kernel.reindex.switch("missing"), SEARCH_ERRORS.REINDEX_NOT_FOUND.code)
    const switched = await kernel.reindex.switch(job.id)
    expect(switched.targetIndex.active).toBe(true)
    expect(switched.targetIndex.version).toBe(2)
    expect(switched.targetIndex.status).toBe("active")
    expect(switched.sourceIndex?.active).toBe(false)
    expect(switched.sourceIndex?.status).toBe("archived")
    expect(switched.job.switchedAt).toBeTruthy()
    expect(events).toEqual(["started", "completed", "switched"])

    const after = await kernel.search.query({index: "products", q: "wireless"})
    expect(after.indexVersion).toBe(2)
    expect(after.total).toBe(5)
    const indices = await kernel.indexes.list(undefined, {includeArchived: true})
    expect(indices.map(index => `${index.version}:${index.status}`).sort()).toEqual(["1:archived", "2:active"])
    // Switching again is idempotent.
    const again = await kernel.reindex.switch(job.id)
    expect(again.targetIndex.version).toBe(2)
    // Completed jobs are idempotent when processed again.
    expect((await kernel.reindex.process(job.id)).status).toBe("completed")
    const audits = await kernel.audit.list({action: "reindex.switched"})
    expect(audits.length).toBeGreaterThan(0)
  })

  it("resumes from the cursor without loss or duplicate after a batch failure", async () => {
    const clock = new TestClock()
    const {kernel, adapter} = await seedIndex(clock)
    const job = await kernel.reindex.start({index: "products", mode: "full"})
    let batchCalls = 0
    const dispose = kernel.registerHooks({
      beforeReindexBatch: () => {
        batchCalls++
        if (batchCalls === 2) throw new Error("embedding provider unavailable")
      },
    })
    const failure = await expectReject(kernel.reindex.process(job.id), SEARCH_ERRORS.REINDEX_FAILED.code)
    expect(failure.details.jobId).toBe(job.id)
    const failed = await kernel.reindex.status(job.id)
    expect(failed.status).toBe("failed")
    expect(failed.processed).toBe(2)
    expect(failed.cursor).toBeTruthy()
    expect(failed.error?.code).toBe("SEARCH_REINDEX_FAILED")
    // The old version remains active and serving after failure.
    const serving = await kernel.search.query({index: "products", q: "wireless"})
    expect(serving.indexVersion).toBe(1)
    expect(serving.total).toBe(5)
    const targetDuringFailure = await adapter.indices.findById(job.targetIndexId)
    expect(targetDuringFailure?.active).toBe(false)

    dispose()
    const resumed = await kernel.reindex.process(job.id)
    expect(resumed.status).toBe("completed")
    expect(resumed.processed).toBe(5)
    expect(await adapter.documents.count({indexId: job.targetIndexId})).toBe(5)
    await kernel.reindex.switch(job.id)
    const after = await kernel.search.query({index: "products", q: "wireless"})
    expect(after.indexVersion).toBe(2)
    expect(after.total).toBe(5)
  })

  it("fails explicitly on schema drift and leaves the old index active", async () => {
    const clock = new TestClock()
    const {kernel, adapter} = await seedIndex(clock, 3)
    const job = await kernel.reindex.start({
      index: "products",
      mode: "full",
      targetFields: [
        {name: "title", type: "text", searchable: true, required: true},
        {name: "slug", type: "keyword", required: true},
      ],
    })
    await expectReject(kernel.reindex.process(job.id), SEARCH_ERRORS.REINDEX_FAILED.code)
    const failed = await kernel.reindex.status(job.id)
    expect(failed.status).toBe("failed")
    expect(failed.error?.code).toBe(SEARCH_ERRORS.DOCUMENT_INVALID.code)
    await expectReject(kernel.reindex.switch(job.id), SEARCH_ERRORS.REINDEX_NOT_READY.code)
    expect((await adapter.indices.findById(job.targetIndexId))?.active).toBe(false)
    const oldActive = (await kernel.indexes.list()).find(index => index.active)
    expect(oldActive?.version).toBe(1)
    const serving = await kernel.search.query({index: "products", q: "wireless"})
    expect(serving.indexVersion).toBe(1)
    expect(serving.total).toBe(3)
    const events = kernel.events.published().map(event => event.name)
    expect(events).toContain("search.reindex.failed")
    // A new job is allowed after a failed one because it is not active.
    const next = await kernel.reindex.start({index: "products", mode: "full"})
    expect(next.status).toBe("pending")
  })

  it("supports incremental reindexing with carry-over and a delta cursor", async () => {
    const clock = new TestClock()
    const {kernel, adapter} = await seedIndex(clock, 4)
    const full = await kernel.reindex.start({index: "products", mode: "full"})
    await kernel.reindex.process(full.id)
    await kernel.reindex.switch(full.id)
    expect((await kernel.search.query({index: "products", q: "wireless"})).indexVersion).toBe(2)

    clock.advance(5000)
    await kernel.documents.index("products", {
      documentId: "d5",
      fields: {title: "Product 5 wireless", category: "odd"},
    })
    const incremental = await kernel.reindex.start({index: "products", mode: "incremental"})
    expect(incremental.mode).toBe("incremental")
    expect(incremental.since).toBeTruthy()
    expect(incremental.total).toBe(1)
    expect(incremental.targetVersion).toBe(3)
    expect(await adapter.documents.count({indexId: incremental.targetIndexId})).toBe(4)
    // Old active version still serves the pre-switch dataset.
    const before = await kernel.search.query({index: "products", browse: true})
    expect(before.indexVersion).toBe(2)
    expect(before.total).toBe(5)

    const processed = await kernel.reindex.process(incremental.id)
    expect(processed.status).toBe("completed")
    expect(processed.processed).toBe(1)
    expect(await adapter.documents.count({indexId: incremental.targetIndexId})).toBe(5)
    const stillOld = await kernel.search.query({index: "products", browse: true})
    expect(stillOld.indexVersion).toBe(2)
    await kernel.reindex.switch(incremental.id)
    const after = await kernel.search.query({index: "products", browse: true})
    expect(after.indexVersion).toBe(3)
    expect(after.total).toBe(5)
  })

  it("rejects concurrent jobs for the same index and enforces quotas", async () => {
    const clock = new TestClock()
    const {kernel} = await makeKernel({reindex: {batchSize: 2}, quotas: {maxReindexJobs: 1}}, {clock})
    await kernel.indexes.create({
      name: "products",
      fields: [{name: "title", type: "text", searchable: true}],
    })
    await kernel.documents.index("products", {documentId: "d1", fields: {title: "one"}})
    const first = await kernel.reindex.start({index: "products"})
    await expectReject(kernel.reindex.start({index: "products"}), SEARCH_ERRORS.REINDEX_CONFLICT.code)
    await kernel.reindex.process(first.id)
    await expectReject(kernel.reindex.start({index: "products"}), SEARCH_ERRORS.QUOTA_EXCEEDED.code)
    expect((await kernel.reindex.list(undefined, "products")).length).toBe(1)
  })
})
