import {defineEvent, t} from "raiton/contracts"

const envelope = {
  eventId: t.string(),
  occurredAt: t.string(),
  tenantId: t.optional(t.string()),
  actorId: t.optional(t.string()),
  correlationId: t.optional(t.string()),
}

export const SearchInstallationCompleted = defineEvent({
  name: "search.installation.completed",
  version: 1,
  payload: t.object({
    ...envelope,
    capabilities: t.array(t.string()),
    adapter: t.string(),
    defaultIndex: t.string(),
  }),
})

export const SearchStarted = defineEvent({
  name: "search.started",
  version: 1,
  payload: t.object({
    ...envelope,
    capabilities: t.array(t.string()),
    adapter: t.string(),
    defaultIndex: t.string(),
  }),
})

export const IndexCreated = defineEvent({
  name: "search.index.created",
  version: 1,
  payload: t.object({
    ...envelope,
    index: t.string(),
    version: t.number(),
    fields: t.number(),
  }),
})

export const IndexUpdated = defineEvent({
  name: "search.index.updated",
  version: 1,
  payload: t.object({
    ...envelope,
    index: t.string(),
    version: t.number(),
    fields: t.number(),
  }),
})

export const IndexDeleted = defineEvent({
  name: "search.index.deleted",
  version: 1,
  payload: t.object({
    ...envelope,
    index: t.string(),
  }),
})

export const DocumentIndexed = defineEvent({
  name: "search.document.indexed",
  version: 1,
  payload: t.object({
    ...envelope,
    index: t.string(),
    documentId: t.string(),
    version: t.number(),
    upserted: t.boolean(),
  }),
})

export const DocumentDeleted = defineEvent({
  name: "search.document.deleted",
  version: 1,
  payload: t.object({
    ...envelope,
    index: t.string(),
    documentId: t.string(),
  }),
})

export const QueryExecuted = defineEvent({
  name: "search.query.executed",
  version: 1,
  payload: t.object({
    ...envelope,
    index: t.string(),
    mode: t.string(),
    resultCount: t.number(),
    total: t.number(),
    tookMs: t.number(),
    filters: t.number(),
    facets: t.array(t.string()),
  }),
})

export const SynonymsUpdated = defineEvent({
  name: "search.synonyms.updated",
  version: 1,
  payload: t.object({
    ...envelope,
    index: t.string(),
    locale: t.string(),
    synonymSetId: t.string(),
    action: t.string(),
    groups: t.number(),
  }),
})

export const ReindexStarted = defineEvent({
  name: "search.reindex.started",
  version: 1,
  payload: t.object({
    ...envelope,
    jobId: t.string(),
    index: t.string(),
    mode: t.string(),
    sourceVersion: t.number(),
    targetVersion: t.number(),
  }),
})

export const ReindexCompleted = defineEvent({
  name: "search.reindex.completed",
  version: 1,
  payload: t.object({
    ...envelope,
    jobId: t.string(),
    index: t.string(),
    processed: t.number(),
    total: t.number(),
  }),
})

export const ReindexSwitched = defineEvent({
  name: "search.reindex.switched",
  version: 1,
  payload: t.object({
    ...envelope,
    jobId: t.string(),
    index: t.string(),
    sourceVersion: t.number(),
    targetVersion: t.number(),
  }),
})

export const ReindexFailed = defineEvent({
  name: "search.reindex.failed",
  version: 1,
  payload: t.object({
    ...envelope,
    jobId: t.string(),
    index: t.string(),
    code: t.string(),
    message: t.string(),
  }),
})

export const RankingProfileUpdated = defineEvent({
  name: "search.ranking.profile.updated",
  version: 1,
  payload: t.object({
    ...envelope,
    profileId: t.string(),
    name: t.string(),
    action: t.string(),
  }),
})

export const AuditRecorded = defineEvent({
  name: "search.audit.recorded",
  version: 1,
  payload: t.object({
    ...envelope,
    auditId: t.string(),
    resource: t.string(),
    resourceId: t.string(),
    action: t.string(),
    decision: t.string(),
  }),
})

export const SEARCH_EVENTS = {
  InstallationCompleted: SearchInstallationCompleted,
  Started: SearchStarted,
  IndexCreated,
  IndexUpdated,
  IndexDeleted,
  DocumentIndexed,
  DocumentDeleted,
  QueryExecuted,
  SynonymsUpdated,
  ReindexStarted,
  ReindexCompleted,
  ReindexSwitched,
  ReindexFailed,
  RankingProfileUpdated,
  AuditRecorded,
} as const

export type SearchEventDefinition = {name: string; version?: number}

export interface PublishedSearchEvent {
  name: string
  version: number
  occurredAt: string
  payload: Record<string, unknown>
  metadata: {
    actorId?: string | null
    tenantId?: string | null
    correlationId?: string | null
  }
}

type EventListener = (event: PublishedSearchEvent) => void | Promise<void>

const SECRET_KEY = /pass(word|wd)?|token|secret|pin|api[-_]?key|authorization|cookie|credential|signing|encryption/i

export function sanitizeSecrets<T>(value: T): T {
  if (value === null || value === undefined) return value
  if (Array.isArray(value)) return value.map(item => sanitizeSecrets(item)) as unknown as T
  if (typeof value !== "object") return value
  const output: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY.test(key)) output[key] = "[redacted]"
    else output[key] = sanitizeSecrets(entry)
  }
  return output as T
}

/**
 * Lifecycle event publisher. Publishes typed, timestamped envelopes to local
 * subscribers and never fails when no listener is registered.
 */
export class SearchEventPublisher {
  private readonly listeners = new Set<EventListener>()
  private readonly history: PublishedSearchEvent[] = []
  private host?: (definition: any, payload: any, metadata: any) => Promise<unknown>

  constructor(
    host?: (definition: any, payload: any, metadata: any) => Promise<unknown>,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.host = host
  }

  setHost(host: ((definition: any, payload: any, metadata: any) => Promise<unknown>) | undefined): this {
    this.host = host
    return this
  }

  on(listener: EventListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  onEvent(name: string, listener: EventListener): () => void {
    return this.on(event => {
      if (event.name === name) return listener(event)
    })
  }

  published(): PublishedSearchEvent[] {
    return this.history.map(event => structuredClone(event))
  }

  async publish(
    definition: SearchEventDefinition,
    payload: Record<string, unknown>,
    metadata: PublishedSearchEvent["metadata"] = {},
  ): Promise<PublishedSearchEvent> {
    const occurredAt = new Date(this.now()).toISOString()
    const event: PublishedSearchEvent = {
      name: definition.name,
      version: definition.version ?? 1,
      occurredAt,
      payload: sanitizeSecrets({...payload, occurredAt}),
      metadata: {...metadata},
    }
    this.history.push(event)
    for (const listener of this.listeners) {
      try {
        await listener(event)
      } catch {
        // A failing consumer never breaks a search transition.
      }
    }
    if (this.host) {
      try {
        await this.host(definition, event.payload, metadata)
      } catch {
        // Host bus outages are retried by the host; local consistency remains.
      }
    }
    return event
  }
}
