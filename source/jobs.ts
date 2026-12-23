import "reflect-metadata"
import {Every, Hookable, Scheduler} from "raiton/framework"
import {Process, Processor, QUEUE_PROCESSOR_METADATA} from "raiton/queues"
import type {ProcessorMetadataInterface} from "raiton/types"
import {SearchRuntime} from "./kernel.ts"
import type {SearchConfig} from "./types.ts"

function ProcessCompat(name: string) {
  return (target: any, propertyKey: string): void => {
    const construct = target.constructor
    let metadata = Reflect.getMetadata(QUEUE_PROCESSOR_METADATA, construct) as ProcessorMetadataInterface | undefined
    if (!metadata) {
      metadata = {name: construct.name, queue: "default", processes: [], events: []}
      Reflect.defineMetadata(QUEUE_PROCESSOR_METADATA, metadata, construct)
      Reflect.defineMetadata(QUEUE_PROCESSOR_METADATA, metadata, target)
    }
    metadata.processes.push({name, propertyKey, options: {}})
  }
}

export interface SearchJobDefinition {
  name: string
  queue: string
  description: string
  deduplicationKey: string
  retry: {attempts: number; backoffMs: number}
  dlq: boolean
  timeoutMs: number
  schedule: string | null
}

/**
 * Job descriptors consumed by the host Raiton queue. The module never
 * implements a queue: it declares names, deduplication keys, retries and DLQ
 * semantics, and the host applies its own outbox and retry policy.
 */
export const SEARCH_JOBS: readonly SearchJobDefinition[] = [
  {
    name: "search.reindex.process",
    queue: "search-reindex",
    description: "Traite un lot de réindexation et persiste le curseur de reprise.",
    deduplicationKey: "search:reindex:process:{jobId}:{cursor}",
    retry: {attempts: 5, backoffMs: 30_000},
    dlq: true,
    timeoutMs: 120_000,
    schedule: null,
  },
  {
    name: "search.reindex.recover",
    queue: "search-reindex",
    description: "Reprend les réindexations en attente, en pause ou en échec.",
    deduplicationKey: "search:reindex:recover:{jobId}",
    retry: {attempts: 3, backoffMs: 60_000},
    dlq: true,
    timeoutMs: 300_000,
    schedule: "*/5 * * * *",
  },
  {
    name: "search.synonyms.refresh",
    queue: "search-maintenance",
    description: "Valide et recharge les dictionnaires de synonymes par index et locale.",
    deduplicationKey: "search:synonyms:refresh:{index}:{locale}",
    retry: {attempts: 3, backoffMs: 30_000},
    dlq: true,
    timeoutMs: 60_000,
    schedule: "0 * * * *",
  },
  {
    name: "search.index.optimize",
    queue: "search-maintenance",
    description: "Optimise les structures d'index (zones mortes, statistiques).",
    deduplicationKey: "search:index:optimize:{index}:{date}",
    retry: {attempts: 2, backoffMs: 60_000},
    dlq: true,
    timeoutMs: 300_000,
    schedule: "0 3 * * *",
  },
  {
    name: "search.index.cleanup",
    queue: "search-maintenance",
    description: "Purge les versions archivées au-delà de la politique de rétention.",
    deduplicationKey: "search:index:cleanup:{index}:{date}",
    retry: {attempts: 2, backoffMs: 60_000},
    dlq: true,
    timeoutMs: 120_000,
    schedule: "0 4 * * *",
  },
]

export interface SearchJobPlan {
  jobs: SearchJobDefinition[]
  queues: string[]
  outbox: boolean
}

export function planSearchJobs(config: SearchConfig): SearchJobPlan {
  const enabled = new Set(config.capabilities)
  const jobs = SEARCH_JOBS.filter(job => {
    if (job.name.startsWith("search.reindex.")) return enabled.has("reindex")
    if (job.name.startsWith("search.synonyms.")) return enabled.has("synonyms")
    return enabled.has("full-text")
  })
  return {
    jobs: jobs.map(job => ({...job, retry: {...job.retry}})),
    queues: [...new Set(jobs.map(job => job.queue))],
    outbox: enabled.has("reindex"),
  }
}

@Hookable()
@Scheduler({name: "raiton-search-maintenance"})
export class SearchMaintenanceScheduler {
  @Every("1m", {name: "search:reindex-recover"})
  async recoverReindex(): Promise<void> {
    const kernel = SearchRuntime.current
    if (!kernel || !kernel.config.capabilities.includes("reindex")) return
    const jobs = await kernel.adapter.reindexJobs.findMany()
    for (const job of jobs.filter(entry => entry.status === "pending" || entry.status === "running")) {
      try {
        await kernel.reindex.process(job.id)
      } catch {
        // The failure is persisted on the job and surfaced by health.
      }
    }
  }
}

@Hookable()
@Processor("search-reindex", {concurrency: 2, timeoutMs: 120_000})
export class SearchReindexProcessor {
  @ProcessCompat("reindex-process")
  async process(job: any): Promise<void> {
    const kernel = SearchRuntime.current
    if (!kernel || !kernel.config.capabilities.includes("reindex")) return
    const jobId = job?.data?.jobId
    if (!jobId) return
    try {
      await kernel.reindex.process(String(jobId), {maxBatches: job?.data?.maxBatches}, {
        actorId: job?.data?.actorId ?? "queue",
        tenantId: job?.data?.tenantId ?? null,
        correlationId: job?.data?.correlationId ?? null,
      })
    } catch {
      // Failures are persisted with the cursor for retry/DLQ semantics.
    }
  }
}

@Hookable()
@Processor("search-maintenance", {concurrency: 2, timeoutMs: 60_000})
export class SearchMaintenanceProcessor {
  @ProcessCompat("maintenance")
  async maintain(_job: any): Promise<void> {
    const kernel = SearchRuntime.current
    if (!kernel) return
    await kernel.health()
  }
}

export const SEARCH_QUEUE_NAMES = ["search-reindex", "search-maintenance"] as const
export type SearchProcessDecorator = ReturnType<typeof Process>
