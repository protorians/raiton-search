import {CAPABILITIES} from "../types.ts"
import type {
  BaseRecord,
  CapabilityId,
  RankingProfile,
  ReindexJob,
  Repository,
  RepositoryQuery,
  SearchAdapter,
  SearchAudit,
  SearchDocumentRecord,
  SearchIndex,
  SynonymSet,
} from "../types.ts"
import {SEARCH_ERRORS, SearchError} from "../errors.ts"

export type RepositoryData<T extends BaseRecord> = Omit<T, "id" | "createdAt" | "updatedAt">
  & Partial<Pick<T, "id" | "createdAt" | "updatedAt">>

function clone<T>(value: T): T {
  if (typeof structuredClone === "function") return structuredClone(value)
  return JSON.parse(JSON.stringify(value))
}

function matches<T extends BaseRecord>(record: T, where?: Partial<T>): boolean {
  if (!where) return true
  for (const [key, expected] of Object.entries(where)) {
    if (expected === undefined) continue
    const actual = (record as any)[key]
    if (expected && typeof expected === "object") {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) return false
    } else if (actual !== expected) return false
  }
  return true
}

function compareRecords<T extends BaseRecord>(left: T, right: T, orderBy?: string): number {
  if (!orderBy) return 0
  const a = (left as any)[orderBy]
  const b = (right as any)[orderBy]
  if (a === b) return 0
  return a > b ? 1 : -1
}

export class MemoryRepository<T extends BaseRecord> implements Repository<T> {
  private readonly records = new Map<string, T>()

  async findById(id: string): Promise<T | null> {
    const record = this.records.get(id)
    return record ? clone(record) : null
  }

  async findOne(where: Partial<T>): Promise<T | null> {
    for (const record of this.records.values()) {
      if (matches(record, where)) return clone(record)
    }
    return null
  }

  async findMany(where?: Partial<T>, query: RepositoryQuery = {}): Promise<T[]> {
    let items = [...this.records.values()].filter(record => matches(record, where))
    if (query.orderBy) {
      const direction = query.order === "desc" ? -1 : 1
      items = items.sort((left, right) => direction * compareRecords(left, right, query.orderBy))
    }
    const offset = Math.max(0, query.offset ?? 0)
    const limit = query.limit === undefined ? items.length : Math.max(0, query.limit)
    return items.slice(offset, offset + limit).map(clone)
  }

  async count(where?: Partial<T>): Promise<number> {
    return [...this.records.values()].filter(record => matches(record, where)).length
  }

  async create(data: RepositoryData<T>): Promise<T> {
    const now = new Date().toISOString()
    const record = {
      ...clone(data),
      id: data.id ?? crypto.randomUUID(),
      createdAt: data.createdAt ?? now,
      updatedAt: data.updatedAt ?? now,
    } as T
    this.records.set(record.id, record)
    return clone(record)
  }

  async update(id: string, patch: Partial<T>): Promise<T | null> {
    const current = this.records.get(id)
    if (!current) return null
    const next = {
      ...current,
      ...clone(patch),
      id,
      createdAt: current.createdAt,
      updatedAt: patch.updatedAt ?? new Date().toISOString(),
    } as T
    this.records.set(id, next)
    return clone(next)
  }

  async delete(id: string): Promise<boolean> {
    return this.records.delete(id)
  }

  async deleteWhere(where: Partial<T>): Promise<number> {
    let deleted = 0
    for (const [id, record] of [...this.records.entries()]) {
      if (!matches(record, where)) continue
      this.records.delete(id)
      deleted++
    }
    return deleted
  }

  async clear(): Promise<void> {
    this.records.clear()
  }

  snapshot(): Map<string, T> {
    return new Map([...this.records].map(([id, record]) => [id, clone(record)]))
  }

  restore(snapshot: Map<string, T>): void {
    this.records.clear()
    for (const [id, record] of snapshot) this.records.set(id, clone(record))
  }
}

/**
 * Dependency-free in-memory adapter for tests, demos and local development.
 * Transactions are serialized and roll back every collection on failure.
 */
export class MemorySearchAdapter implements SearchAdapter {
  readonly name = "memory"
  readonly version = "0.1.0-beta.2"
  readonly capabilities: CapabilityId[] = [...CAPABILITIES]

  readonly indices = new MemoryRepository<SearchIndex>()
  readonly documents = new MemoryRepository<SearchDocumentRecord>()
  readonly synonyms = new MemoryRepository<SynonymSet>()
  readonly rankingProfiles = new MemoryRepository<RankingProfile>()
  readonly reindexJobs = new MemoryRepository<ReindexJob>()
  readonly audit = new MemoryRepository<SearchAudit>()

  private queue: Promise<unknown> = Promise.resolve()

  async transaction<T>(fn: (adapter: SearchAdapter) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const repositories = [
        this.indices, this.documents, this.synonyms,
        this.rankingProfiles, this.reindexJobs, this.audit,
      ] as Array<MemoryRepository<any>>
      const snapshots = repositories.map(repository => repository.snapshot())
      try {
        return await fn(this)
      } catch (error) {
        repositories.forEach((repository, index) => repository.restore(snapshots[index]))
        throw error
      }
    }
    const next = this.queue.then(run, run)
    this.queue = next.then(() => undefined, () => undefined)
    return next
  }
}

export const ADAPTER_COLLECTIONS = [
  "indices", "documents", "synonyms", "rankingProfiles", "reindexJobs", "audit",
] as const

const REPOSITORY_METHODS = [
  "findById", "findOne", "findMany", "count", "create", "update", "delete",
] as const

/** Fail-closed adapter validation: every missing operation is named. */
export function validateSearchAdapter(adapter: unknown): asserts adapter is SearchAdapter {
  if (!adapter || typeof adapter !== "object") {
    throw new SearchError(SEARCH_ERRORS.ADAPTER_MISSING, {
      hint: "Fournissez MemorySearchAdapter ou un adaptateur généré via setSearchAdapter().",
    })
  }
  const candidate = adapter as Record<string, any>
  const missing: string[] = []
  if (typeof candidate.name !== "string" || !candidate.name) missing.push("name")
  if (typeof candidate.version !== "string" || !candidate.version) missing.push("version")
  if (!Array.isArray(candidate.capabilities)) missing.push("capabilities")
  if (typeof candidate.transaction !== "function") missing.push("transaction")
  for (const collection of ADAPTER_COLLECTIONS) {
    if (!candidate[collection] || typeof candidate[collection] !== "object") {
      for (const method of REPOSITORY_METHODS) missing.push(`${collection}.${method}`)
      continue
    }
    for (const method of REPOSITORY_METHODS) {
      if (typeof candidate[collection][method] !== "function") missing.push(`${collection}.${method}`)
    }
  }
  if (missing.length) {
    throw new SearchError(SEARCH_ERRORS.ADAPTER_INCOMPLETE, {
      adapter: typeof candidate.name === "string" ? candidate.name : "unknown",
      missing,
      hint: `Implémentez les opérations manquantes: ${missing.join(", ")}.`,
    })
  }
}
