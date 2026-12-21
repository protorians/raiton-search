import crypto from "node:crypto"
import type {
  DocumentInput,
  FieldDefinition,
  ReindexError,
  ReindexJob,
  ReindexMode,
  ReindexStartInput,
  SearchAdapter,
  SearchDocumentRecord,
  SearchIndex,
  SearchOperationContext,
} from "../types.ts"
import {SEARCH_ERRORS, SearchError, isSearchError} from "../errors.ts"
import {SEARCH_EVENTS} from "../events.ts"
import type {SearchKernel} from "../kernel.ts"
import {resolveAnalyzer} from "./analyzer.ts"
import {normalizeFieldDefinitions} from "./indexes.ts"

export interface ReindexProcessOptions {
  maxBatches?: number
}

export interface ReindexSwitchResult {
  job: ReindexJob
  targetIndex: SearchIndex
  sourceIndex: SearchIndex | null
}

function cursorKey(document: SearchDocumentRecord): string {
  return `${document.updatedAt}|${document.id}`
}

function isActiveStatus(status: ReindexJob["status"]): boolean {
  return status === "pending" || status === "running" || status === "paused"
}

export class ReindexService {
  constructor(private readonly kernel: SearchKernel) {}

  private tenant(ctx: SearchOperationContext): string | null {
    return this.kernel.tenantOf(ctx)
  }

  private async requireJob(jobId: string, ctx: SearchOperationContext): Promise<ReindexJob> {
    this.kernel.assertCapability("reindex")
    const tenantId = this.tenant(ctx)
    const job = await this.kernel.adapter.reindexJobs.findById(jobId)
    if (!job || job.tenantId !== tenantId) {
      throw new SearchError(SEARCH_ERRORS.REINDEX_NOT_FOUND, {jobId})
    }
    return job
  }

  async start(input: ReindexStartInput, ctx: SearchOperationContext = {}): Promise<ReindexJob> {
    this.kernel.assertCapability("reindex")
    if (!input || typeof input.index !== "string" || !input.index.trim()) {
      throw new SearchError(SEARCH_ERRORS.VALIDATION_FAILED, {field: "index"})
    }
    const mode: ReindexMode = input.mode ?? "full"
    if (mode !== "full" && mode !== "incremental") {
      throw new SearchError(SEARCH_ERRORS.VALIDATION_FAILED, {field: "mode", value: mode})
    }
    const tenantId = this.tenant(ctx)
    const source = await this.kernel.indexes.requireByName(input.index, ctx)
    const existingJobs = (await this.kernel.adapter.reindexJobs.findMany({indexName: source.name, tenantId}))
    const activeJob = existingJobs.find(job => isActiveStatus(job.status))
    if (activeJob) {
      throw new SearchError(SEARCH_ERRORS.REINDEX_CONFLICT, {
        index: source.name,
        jobId: activeJob.id,
        status: activeJob.status,
      })
    }
    if (existingJobs.length >= this.kernel.config.quotas.maxReindexJobs) {
      throw new SearchError(SEARCH_ERRORS.QUOTA_EXCEEDED, {
        dimension: "maxReindexJobs",
        limit: this.kernel.config.quotas.maxReindexJobs,
      })
    }
    const fields: FieldDefinition[] = input.targetFields !== undefined
      ? normalizeFieldDefinitions(input.targetFields)
      : source.fields.map(field => ({...field}))
    const analyzer = input.targetAnalyzer !== undefined
      ? resolveAnalyzer(this.kernel.config, input.targetAnalyzer)
      : resolveAnalyzer(this.kernel.config, source.analyzerConfig)
    const batchSize = input.batchSize ?? this.kernel.config.reindex.batchSize
    if (!Number.isInteger(batchSize) || batchSize < 1) {
      throw new SearchError(SEARCH_ERRORS.VALIDATION_FAILED, {field: "batchSize", value: batchSize})
    }
    const allVersions = await this.kernel.adapter.indices.findMany({name: source.name, tenantId})
    const targetVersion = allVersions.reduce((max, index) => Math.max(max, index.version), 0) + 1
    const at = this.kernel.iso()
    const target: SearchIndex = {
      id: crypto.randomUUID(),
      name: source.name,
      version: targetVersion,
      status: "building",
      active: false,
      fields,
      analyzer: analyzer.name,
      analyzerConfig: analyzer,
      description: source.description,
      lastReindexedAt: source.lastReindexedAt ?? null,
      tenantId,
      createdAt: at,
      updatedAt: at,
    }
    const since = mode === "incremental" ? (input.since ?? source.lastReindexedAt ?? null) : null
    const sourceDocuments = (await this.kernel.adapter.documents.findMany({indexId: source.id}))
      .filter(document => document.tenantId === tenantId)
    const carryOver = mode === "incremental" && since
      ? sourceDocuments.filter(document => document.updatedAt <= since)
      : []
    const delta = mode === "incremental" && since
      ? sourceDocuments.filter(document => document.updatedAt > since)
      : sourceDocuments
    const job = await this.kernel.adapter.transaction(async adapter => {
      await adapter.indices.create({...target})
      for (const document of carryOver) {
        await adapter.documents.create({
          ...document,
          id: crypto.randomUUID(),
          indexId: target.id,
          indexName: target.name,
          indexVersion: target.version,
          tenantId,
          createdAt: at,
          updatedAt: at,
        })
      }
      return adapter.reindexJobs.create({
        id: crypto.randomUUID(),
        indexName: source.name,
        mode,
        status: "pending",
        sourceIndexId: source.id,
        targetIndexId: target.id,
        sourceVersion: source.version,
        targetVersion: target.version,
        cursor: null,
        since,
        total: delta.length,
        processed: 0,
        batchSize,
        error: null,
        startedAt: null,
        completedAt: null,
        switchedAt: null,
        tenantId,
        createdAt: at,
        updatedAt: at,
      })
    })
    await this.kernel.audit.record({
      action: "reindex.start",
      resource: "reindexJob",
      resourceId: job.id,
      decision: "success",
      detail: {
        index: job.indexName,
        mode,
        sourceVersion: job.sourceVersion,
        targetVersion: job.targetVersion,
        total: job.total,
      },
      tenantId,
    }, ctx)
    await this.kernel.emit(SEARCH_EVENTS.ReindexStarted, {
      jobId: job.id,
      index: job.indexName,
      mode,
      sourceVersion: job.sourceVersion,
      targetVersion: job.targetVersion,
    }, ctx)
    return job
  }

  private documentInputFor(source: SearchDocumentRecord, target: SearchIndex): DocumentInput {
    const vectorFields = new Set(target.fields.filter(field => field.type === "vector").map(field => field.name))
    const fields: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(source.fields)) {
      if (!vectorFields.has(key)) fields[key] = value
    }
    return {
      documentId: source.documentId,
      fields,
      ownerId: source.ownerId,
      organizationId: source.organizationId,
      acl: source.acl,
    }
  }

  async process(
    jobId: string,
    options: ReindexProcessOptions = {},
    ctx: SearchOperationContext = {},
  ): Promise<ReindexJob> {
    const maxBatches = options.maxBatches
    if (maxBatches !== undefined && (!Number.isInteger(maxBatches) || maxBatches < 1)) {
      throw new SearchError(SEARCH_ERRORS.VALIDATION_FAILED, {field: "maxBatches", value: maxBatches})
    }
    let job = await this.requireJob(jobId, ctx)
    if (job.status === "completed") return job
    const startedAt = this.kernel.iso()
    if (job.status !== "running") {
      const updated = await this.kernel.adapter.reindexJobs.update(job.id, {
        status: "running",
        error: null,
        startedAt: job.startedAt ?? startedAt,
        updatedAt: startedAt,
      })
      if (updated) job = updated
    }
    try {
      const target = await this.kernel.adapter.indices.findById(job.targetIndexId)
      if (!target) throw new SearchError(SEARCH_ERRORS.REINDEX_FAILED, {jobId: job.id, reason: "target-missing"})
      const sourceDocuments = (await this.kernel.adapter.documents.findMany({indexId: job.sourceIndexId}))
        .filter(document => document.tenantId === job.tenantId)
      const delta = (job.mode === "incremental" && job.since
        ? sourceDocuments.filter(document => document.updatedAt > job.since!)
        : sourceDocuments)
        .sort((left, right) => cursorKey(left).localeCompare(cursorKey(right)))
      let batches = 0
      while (true) {
        const remaining = delta.filter(document => cursorKey(document) > (job.cursor ?? ""))
        if (remaining.length === 0) {
          const completedAt = this.kernel.iso()
          const completed = await this.kernel.adapter.reindexJobs.update(job.id, {
            status: "completed",
            completedAt,
            updatedAt: completedAt,
            error: null,
          })
          const finalJob = completed ?? job
          await this.kernel.audit.record({
            action: "reindex.completed",
            resource: "reindexJob",
            resourceId: finalJob.id,
            decision: "success",
            detail: {index: finalJob.indexName, processed: finalJob.processed, total: finalJob.total},
            tenantId: finalJob.tenantId,
          }, ctx)
          await this.kernel.emit(SEARCH_EVENTS.ReindexCompleted, {
            jobId: finalJob.id,
            index: finalJob.indexName,
            processed: finalJob.processed,
            total: finalJob.total,
          }, ctx)
          return finalJob
        }
        if (maxBatches !== undefined && batches >= maxBatches) {
          const pausedAt = this.kernel.iso()
          const paused = await this.kernel.adapter.reindexJobs.update(job.id, {
            status: "paused",
            updatedAt: pausedAt,
          })
          return paused ?? job
        }
        const batch = remaining.slice(0, job.batchSize)
        if (this.kernel.hooks.beforeReindexBatch) {
          await this.kernel.hooks.beforeReindexBatch({job, batch})
        }
        const lastCursor = cursorKey(batch[batch.length - 1])
        const updatedJob = await this.kernel.adapter.transaction(async (adapter: SearchAdapter) => {
          for (const document of batch) {
            await this.kernel.documents.writeReindexed(
              adapter,
              target,
              this.documentInputFor(document, target),
              job.tenantId,
            )
          }
          return adapter.reindexJobs.update(job.id, {
            cursor: lastCursor,
            processed: job.processed + batch.length,
            updatedAt: this.kernel.iso(),
          })
        })
        if (updatedJob) job = updatedJob
        batches++
      }
    } catch (error) {
      const failure = isSearchError(error)
        ? {code: error.code, message: error.message}
        : {code: SEARCH_ERRORS.REINDEX_FAILED.code, message: error instanceof Error ? error.message : String(error)}
      const failedAt = this.kernel.iso()
      const failed = await this.kernel.adapter.reindexJobs.update(job.id, {
        status: "failed",
        error: failure,
        updatedAt: failedAt,
      })
      const finalJob = failed ?? job
      await this.kernel.audit.record({
        action: "reindex.failed",
        resource: "reindexJob",
        resourceId: finalJob.id,
        decision: "failure",
        detail: {index: finalJob.indexName, code: failure.code, message: failure.message},
        tenantId: finalJob.tenantId,
      }, ctx)
      await this.kernel.emit(SEARCH_EVENTS.ReindexFailed, {
        jobId: finalJob.id,
        index: finalJob.indexName,
        code: failure.code,
        message: failure.message,
      }, ctx)
      throw new SearchError(SEARCH_ERRORS.REINDEX_FAILED, {
        jobId: finalJob.id,
        index: finalJob.indexName,
        cause: failure.code,
        message: failure.message,
      })
    }
  }

  async status(jobId: string, ctx: SearchOperationContext = {}): Promise<ReindexJob> {
    return this.requireJob(jobId, ctx)
  }

  async list(ctx: SearchOperationContext = {}, indexName?: string): Promise<ReindexJob[]> {
    this.kernel.assertCapability("reindex")
    const tenantId = this.tenant(ctx)
    const jobs = await this.kernel.adapter.reindexJobs.findMany({tenantId})
    return jobs
      .filter(job => !indexName || job.indexName === indexName)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
  }

  async switch(jobId: string, ctx: SearchOperationContext = {}): Promise<ReindexSwitchResult> {
    const job = await this.requireJob(jobId, ctx)
    if (job.status !== "completed") {
      throw new SearchError(SEARCH_ERRORS.REINDEX_NOT_READY, {jobId, status: job.status})
    }
    if (job.switchedAt) {
      const target = await this.kernel.adapter.indices.findById(job.targetIndexId)
      const source = await this.kernel.adapter.indices.findById(job.sourceIndexId)
      if (!target) throw new SearchError(SEARCH_ERRORS.INDEX_NOT_FOUND, {index: job.indexName})
      return {job, targetIndex: target, sourceIndex: source ?? null}
    }
    const now = this.kernel.iso()
    const result = await this.kernel.adapter.transaction(async adapter => {
      const source = await adapter.indices.findById(job.sourceIndexId)
      const target = await adapter.indices.findById(job.targetIndexId)
      if (!target) throw new SearchError(SEARCH_ERRORS.REINDEX_NOT_FOUND, {jobId, reason: "target-missing"})
      const updatedTarget = await adapter.indices.update(target.id, {
        active: true,
        status: "active",
        lastReindexedAt: job.completedAt ?? now,
        updatedAt: now,
      })
      if (!updatedTarget) throw new SearchError(SEARCH_ERRORS.REINDEX_FAILED, {jobId})
      let sourceIndex: SearchIndex | null = null
      if (source) {
        if (this.kernel.config.reindex.keepOldVersions) {
          sourceIndex = await adapter.indices.update(source.id, {
            active: false,
            status: "archived",
            updatedAt: now,
          })
        } else {
          const documents = await adapter.documents.findMany({indexId: source.id})
          for (const document of documents) await adapter.documents.delete(document.id)
          await adapter.indices.delete(source.id)
          sourceIndex = null
        }
      }
      const updatedJob = await adapter.reindexJobs.update(job.id, {
        switchedAt: now,
        updatedAt: now,
      })
      if (!updatedJob) throw new SearchError(SEARCH_ERRORS.REINDEX_NOT_FOUND, {jobId})
      return {job: updatedJob, targetIndex: updatedTarget, sourceIndex}
    })
    await this.kernel.audit.record({
      action: "reindex.switched",
      resource: "index",
      resourceId: result.targetIndex.name,
      decision: "success",
      detail: {
        jobId: job.id,
        index: job.indexName,
        sourceVersion: job.sourceVersion,
        targetVersion: job.targetVersion,
        keptOldVersion: this.kernel.config.reindex.keepOldVersions,
      },
      tenantId: job.tenantId,
    }, ctx)
    await this.kernel.emit(SEARCH_EVENTS.ReindexSwitched, {
      jobId: job.id,
      index: job.indexName,
      sourceVersion: job.sourceVersion,
      targetVersion: job.targetVersion,
    }, ctx)
    return result
  }
}
