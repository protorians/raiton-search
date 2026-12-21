import crypto from "node:crypto"
import type {
  DocumentInput,
  FieldDefinition,
  SearchAdapter,
  SearchDocumentRecord,
  SearchDocumentView,
  SearchIndex,
  SearchOperationContext,
} from "../types.ts"
import {SEARCH_ERRORS, SearchError} from "../errors.ts"
import {SEARCH_EVENTS, sanitizeSecrets} from "../events.ts"
import type {SearchKernel} from "../kernel.ts"
import {documentEmbeddingText} from "./analyzer.ts"
import {canAccessDocument} from "./access.ts"

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`)
  return `{${entries.join(",")}}`
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function hashValue(value: unknown): string {
  return crypto.createHash("sha256").update(stableStringify(value)).digest("hex")
}

export class DocumentService {
  constructor(private readonly kernel: SearchKernel) {}

  maskFields(fields: Record<string, unknown>, index: SearchIndex): Record<string, unknown> {
    const masked = new Set(index.fields.filter(field => field.masked).map(field => field.name))
    const output: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(fields)) {
      output[key] = masked.has(key) ? "[masked]" : value
    }
    return output
  }

  maskedView(record: SearchDocumentRecord, index: SearchIndex): SearchDocumentView {
    return {
      documentId: record.documentId,
      index: record.indexName,
      indexVersion: record.indexVersion,
      version: record.version,
      fields: this.maskFields(record.fields, index),
      ownerId: record.ownerId,
      organizationId: record.organizationId,
      updatedAt: record.updatedAt,
    }
  }

  private validateAcl(input: DocumentInput): string[] {
    const raw = [...(input.acl ?? []), ...(input.principals ?? [])]
    if (!Array.isArray(raw)) return ["*"]
    const values = raw.map(entry => String(entry).trim()).filter(Boolean)
    return values.length ? [...new Set(values)] : ["*"]
  }

  async prepareDocument(
    index: SearchIndex,
    input: DocumentInput,
    ctx: SearchOperationContext = {},
    tenantOverride?: string | null,
  ): Promise<{
    documentId: string
    fields: Record<string, unknown>
    ownerId: string | null
    organizationId: string | null
    acl: string[]
    checksum: string
    blindIndexes: Record<string, string>
  }> {
    if (!input || typeof input.documentId !== "string" || !input.documentId.trim()) {
      throw new SearchError(SEARCH_ERRORS.DOCUMENT_INVALID, {
        field: "documentId",
        hint: "Un identifiant de document non vide est requis.",
      })
    }
    if (!isPlainObject(input.fields)) {
      throw new SearchError(SEARCH_ERRORS.DOCUMENT_INVALID, {field: "fields"})
    }
    const issues: Array<{field: string; message: string}> = []
    const fields: Record<string, unknown> = {...input.fields}
    const original: Record<string, unknown> = {...input.fields}
    const tenantId = tenantOverride !== undefined ? tenantOverride : this.kernel.tenantOf(ctx)

    for (const definition of index.fields) {
      if (definition.type === "vector") continue
      const value = fields[definition.name]
      const missing = value === undefined || value === null || value === ""
      if (missing) {
        if (definition.required) issues.push({field: definition.name, message: "Champ requis manquant."})
        continue
      }
      this.validateType(definition, value, issues)
    }

    for (const definition of index.fields.filter(field => field.type === "vector")) {
      let value = fields[definition.name]
      if (value === undefined || value === null) {
        if (this.kernel.config.embeddings.enabled) {
          const provider = this.kernel.embeddingProvider()
          if (provider) {
            const text = documentEmbeddingText(original, index.fields)
            try {
              const embedded = await provider.embed([text])
              const vector = embedded?.[0]
              if (!Array.isArray(vector)) throw new Error("embedding provider returned no vector")
              fields[definition.name] = vector
              value = vector
            } catch (error: any) {
              if (definition.required) {
                issues.push({field: definition.name, message: `Embedding indisponible: ${error?.message ?? String(error)}`})
              }
            }
          } else if (definition.required) {
            issues.push({field: definition.name, message: "Aucun fournisseur d'embeddings configuré."})
          }
        } else if (definition.required) {
          issues.push({field: definition.name, message: "Champ vecteur requis manquant."})
        }
        if ((value === undefined || value === null) && definition.required) continue
        if (value === undefined || value === null) continue
      }
      this.validateType(definition, value, issues)
    }

    if (issues.length) {
      throw new SearchError(SEARCH_ERRORS.DOCUMENT_INVALID, {
        index: index.name,
        issues,
        hint: "Corrigez les champs signalés ou mettez à jour le schéma de l'index.",
      })
    }

    const blindIndexes: Record<string, string> = {}
    const vault = this.kernel.hooks.vault
    for (const definition of index.fields) {
      if (!definition.masked && !definition.blindIndex) continue
      const value = fields[definition.name]
      if (value === undefined || value === null) continue
      if (definition.blindIndex) {
        try {
          const hashed = vault?.blindIndex
            ? await vault.blindIndex({field: definition.name, value})
            : hashValue(value)
          blindIndexes[definition.name] = String(hashed)
        } catch {
          blindIndexes[definition.name] = hashValue(value)
        }
      }
      if (definition.masked && vault?.encrypt) {
        try {
          fields[definition.name] = await vault.encrypt({
            field: definition.name,
            value,
            indexName: index.name,
            documentId: input.documentId,
            tenantId,
          })
        } catch {
          // Encryption hook failure leaves the raw field stored and masked on read.
        }
      }
    }

    const ownerId = input.ownerId ? String(input.ownerId) : null
    const organizationId = input.organizationId ? String(input.organizationId) : null
    const acl = this.validateAcl(input)
    const checksum = hashValue({fields, ownerId, organizationId, acl: [...acl].sort()})
    return {documentId: input.documentId.trim(), fields, ownerId, organizationId, acl, checksum, blindIndexes}
  }

  private validateType(definition: FieldDefinition, value: unknown, issues: Array<{field: string; message: string}>): void {
    switch (definition.type) {
      case "text":
        if (typeof value !== "string") issues.push({field: definition.name, message: "Chaîne attendue."})
        break
      case "keyword":
        if (typeof value !== "string" && !(Array.isArray(value) && value.every(entry => typeof entry === "string"))) {
          issues.push({field: definition.name, message: "Chaîne ou tableau de chaînes attendu."})
        }
        break
      case "number":
        if (typeof value !== "number" || !Number.isFinite(value)) issues.push({field: definition.name, message: "Nombre attendu."})
        break
      case "boolean":
        if (typeof value !== "boolean") issues.push({field: definition.name, message: "Booléen attendu."})
        break
      case "date":
        if (typeof value !== "string" || Number.isNaN(Date.parse(value))) issues.push({field: definition.name, message: "Date ISO attendue."})
        break
      case "vector": {
        const expected = definition.vectorDimensions ?? this.kernel.config.embeddings.dimensions
        if (!Array.isArray(value) || value.some(entry => typeof entry !== "number" || !Number.isFinite(entry))) {
          issues.push({field: definition.name, message: "Tableau de nombres attendu."})
        } else if (expected && value.length !== expected) {
          issues.push({field: definition.name, message: `Dimension attendue: ${expected}, reçue: ${value.length}.`})
        }
        break
      }
    }
  }

  private async upsertOn(
    adapter: SearchAdapter,
    index: SearchIndex,
    input: DocumentInput,
    ctx: SearchOperationContext,
    tenantOverride?: string | null,
  ): Promise<{record: SearchDocumentRecord; upserted: boolean}> {
    const tenantId = tenantOverride !== undefined ? tenantOverride : this.kernel.tenantOf(ctx)
    const prepared = await this.prepareDocument(index, input, ctx, tenantId)
    const existing = (await adapter.documents.findMany({
      indexId: index.id,
      documentId: prepared.documentId,
      tenantId,
    }))[0]
    if (!existing) {
      const count = await adapter.documents.count({indexId: index.id})
      if (count >= this.kernel.config.quotas.maxDocumentsPerIndex) {
        throw new SearchError(SEARCH_ERRORS.QUOTA_EXCEEDED, {
          dimension: "maxDocumentsPerIndex",
          limit: this.kernel.config.quotas.maxDocumentsPerIndex,
          index: index.name,
        })
      }
    }
    const at = this.kernel.iso()
    const payload = {
      indexId: index.id,
      indexName: index.name,
      indexVersion: index.version,
      documentId: prepared.documentId,
      fields: prepared.fields,
      ownerId: prepared.ownerId,
      organizationId: prepared.organizationId,
      acl: prepared.acl,
      version: existing ? existing.version + 1 : 1,
      checksum: prepared.checksum,
      blindIndexes: prepared.blindIndexes,
      tenantId,
      updatedAt: at,
    }
    const record = existing
      ? await adapter.documents.update(existing.id, payload)
      : await adapter.documents.create({...payload, id: crypto.randomUUID(), createdAt: at})
    if (!record) throw new SearchError(SEARCH_ERRORS.DOCUMENT_NOT_FOUND, {documentId: prepared.documentId})
    return {record, upserted: Boolean(existing)}
  }

  private async afterWrite(
    index: SearchIndex,
    record: SearchDocumentRecord,
    upserted: boolean,
    ctx: SearchOperationContext,
  ): Promise<void> {
    await this.kernel.audit.record({
      action: "document.index",
      resource: "document",
      resourceId: record.documentId,
      decision: "success",
      detail: sanitizeSecrets({index: index.name, version: record.version, upserted}),
      tenantId: record.tenantId ?? null,
    }, ctx)
    await this.kernel.emit(SEARCH_EVENTS.DocumentIndexed, {
      index: index.name,
      documentId: record.documentId,
      version: record.version,
      upserted,
    }, ctx)
  }

  async index(indexName: string | undefined, input: DocumentInput, ctx: SearchOperationContext = {}): Promise<SearchDocumentView> {
    this.kernel.assertCapability("full-text")
    const index = await this.kernel.indexes.requireByName(indexName, ctx)
    const {record, upserted} = await this.upsertOn(this.kernel.adapter, index, input, ctx)
    await this.afterWrite(index, record, upserted, ctx)
    return this.maskedView(record, index)
  }

  async validateOnly(indexName: string | undefined, input: DocumentInput, ctx: SearchOperationContext = {}): Promise<{documentId: string; index: string; fields: string[]}> {
    this.kernel.assertCapability("full-text")
    const index = await this.kernel.indexes.requireByName(indexName, ctx)
    const prepared = await this.prepareDocument(index, input, ctx)
    return {documentId: prepared.documentId, index: index.name, fields: Object.keys(prepared.fields)}
  }

  async batch(
    indexName: string | undefined,
    documents: DocumentInput[],
    ctx: SearchOperationContext = {},
  ): Promise<{index: string; indexed: number; documents: SearchDocumentView[]}> {
    this.kernel.assertCapability("full-text")
    const index = await this.kernel.indexes.requireByName(indexName, ctx)
    if (!Array.isArray(documents)) {
      throw new SearchError(SEARCH_ERRORS.DOCUMENT_INVALID, {field: "documents"})
    }
    if (documents.length === 0) return {index: index.name, indexed: 0, documents: []}
    const written = await this.kernel.adapter.transaction(async adapter => {
      const results: Array<{record: SearchDocumentRecord; upserted: boolean}> = []
      for (const input of documents) {
        results.push(await this.upsertOn(adapter, index, input, ctx))
      }
      return results
    })
    for (const result of written) {
      await this.afterWrite(index, result.record, result.upserted, ctx)
    }
    return {
      index: index.name,
      indexed: written.length,
      documents: written.map(result => this.maskedView(result.record, index)),
    }
  }

  /** Used by reindexing to write a document into a specific (building) index version. */
  async writeReindexed(
    adapter: SearchAdapter,
    index: SearchIndex,
    input: DocumentInput,
    tenantId: string | null,
  ): Promise<{record: SearchDocumentRecord; upserted: boolean}> {
    return this.upsertOn(adapter, index, input, {}, tenantId)
  }

  async delete(indexName: string | undefined, documentId: string, ctx: SearchOperationContext = {}): Promise<{deleted: true; index: string; documentId: string}> {
    this.kernel.assertCapability("full-text")
    const index = await this.kernel.indexes.requireByName(indexName, ctx)
    const tenantId = this.kernel.tenantOf(ctx)
    const existing = (await this.kernel.adapter.documents.findMany({
      indexId: index.id,
      documentId,
      tenantId,
    }))[0]
    if (!existing || !canAccessDocument(existing, ctx)) {
      throw new SearchError(SEARCH_ERRORS.DOCUMENT_NOT_FOUND, {documentId})
    }
    await this.kernel.adapter.documents.delete(existing.id)
    await this.kernel.audit.record({
      action: "document.delete",
      resource: "document",
      resourceId: documentId,
      decision: "success",
      detail: {index: index.name},
      tenantId,
    }, ctx)
    await this.kernel.emit(SEARCH_EVENTS.DocumentDeleted, {index: index.name, documentId}, ctx)
    return {deleted: true, index: index.name, documentId}
  }

  async get(indexName: string | undefined, documentId: string, ctx: SearchOperationContext = {}): Promise<SearchDocumentView> {
    this.kernel.assertCapability("full-text")
    const index = await this.kernel.indexes.requireByName(indexName, ctx)
    const tenantId = this.kernel.tenantOf(ctx)
    const record = (await this.kernel.adapter.documents.findMany({
      indexId: index.id,
      documentId,
      tenantId,
    }))[0]
    if (!record || !canAccessDocument(record, ctx)) {
      throw new SearchError(SEARCH_ERRORS.DOCUMENT_NOT_FOUND, {documentId})
    }
    return this.maskedView(record, index)
  }
}
