import crypto from "node:crypto"
import type {
  FieldDefinition,
  FieldType,
  IndexCreateInput,
  IndexUpdateInput,
  SearchIndex,
  SearchOperationContext,
} from "../types.ts"
import {isValidIndexName, isValidLocale} from "../config.ts"
import {SEARCH_ERRORS, SearchError} from "../errors.ts"
import {SEARCH_EVENTS} from "../events.ts"
import type {SearchKernel} from "../kernel.ts"
import type {AnalyzerConfig} from "../types.ts"
import {resolveAnalyzer} from "./analyzer.ts"

const FIELD_TYPES: FieldType[] = ["text", "keyword", "number", "boolean", "date", "vector"]
const FIELD_NAME = /^[a-zA-Z][a-zA-Z0-9_]*$/
const RESERVED_FIELDS = new Set([
  "id", "tenantId", "ownerId", "organizationId", "acl", "version", "createdAt", "updatedAt", "_id",
])

export function normalizeFieldDefinitions(fields: unknown): FieldDefinition[] {
  if (!Array.isArray(fields) || fields.length === 0) {
    throw new SearchError(SEARCH_ERRORS.INDEX_INVALID, {field: "fields", reason: "Au moins un champ est requis."})
  }
  const issues: Array<{field: string; message: string}> = []
  const names = new Set<string>()
  const normalized: FieldDefinition[] = []
  for (const [position, raw] of fields.entries()) {
    if (!raw || typeof raw !== "object") {
      issues.push({field: `fields[${position}]`, message: "Définition de champ invalide."})
      continue
    }
    const field = raw as FieldDefinition
    if (typeof field.name !== "string" || !FIELD_NAME.test(field.name)) {
      issues.push({field: `fields[${position}].name`, message: "Nom de champ invalide."})
      continue
    }
    if (RESERVED_FIELDS.has(field.name)) {
      issues.push({field: `fields[${position}].name`, message: `Le champ "${field.name}" est réservé.`})
      continue
    }
    if (names.has(field.name)) {
      issues.push({field: `fields[${position}].name`, message: `Champ dupliqué "${field.name}".`})
      continue
    }
    names.add(field.name)
    if (!FIELD_TYPES.includes(field.type)) {
      issues.push({field: `fields[${position}].type`, message: `Type attendu: ${FIELD_TYPES.join(", ")}.`})
      continue
    }
    if (field.weight !== undefined && (typeof field.weight !== "number" || !Number.isFinite(field.weight) || field.weight <= 0 || field.weight > 1000)) {
      issues.push({field: `fields[${position}].weight`, message: "Le poids doit être un nombre strictement positif."})
    }
    if (field.type === "vector") {
      const dimensions = field.vectorDimensions
      if (dimensions !== undefined && (!Number.isInteger(dimensions) || dimensions < 1 || dimensions > 4096)) {
        issues.push({field: `fields[${position}].vectorDimensions`, message: "Dimensions invalides."})
      }
    } else if (field.vectorDimensions !== undefined) {
      issues.push({field: `fields[${position}].vectorDimensions`, message: "Réservé aux champs vector."})
    }
    if (field.masked !== undefined && typeof field.masked !== "boolean") {
      issues.push({field: `fields[${position}].masked`, message: "Booléen attendu."})
    }
    if (field.analyzer !== undefined && (typeof field.analyzer !== "string" || !field.analyzer.trim())) {
      issues.push({field: `fields[${position}].analyzer`, message: "Analyseur invalide."})
    }
    const type = field.type
    const defaults = {
      searchable: type === "text" ? true : false,
      filterable: type === "keyword" || type === "number" || type === "boolean" || type === "date" ? true : false,
      facetable: false,
      weight: 1,
    }
    normalized.push({
      name: field.name,
      type,
      searchable: field.searchable ?? defaults.searchable,
      filterable: field.filterable ?? defaults.filterable,
      facetable: field.facetable ?? defaults.facetable,
      weight: field.weight ?? defaults.weight,
      required: field.required ?? false,
      masked: field.masked ?? false,
      blindIndex: field.blindIndex ?? false,
      acl: field.acl ?? false,
      ...(type === "vector" ? {vectorDimensions: field.vectorDimensions} : {}),
      ...(field.analyzer ? {analyzer: field.analyzer} : {}),
    })
  }
  if (issues.length) {
    throw new SearchError(SEARCH_ERRORS.INDEX_INVALID, {issues})
  }
  return normalized
}

export class IndexService {
  constructor(private readonly kernel: SearchKernel) {}

  private tenant(ctx: SearchOperationContext): string | null {
    return this.kernel.tenantOf(ctx)
  }

  private async requireActive(name: string, ctx: SearchOperationContext): Promise<SearchIndex> {
    this.kernel.assertCapability("full-text")
    const tenantId = this.tenant(ctx)
    if (!name) {
      throw new SearchError(SEARCH_ERRORS.INDEX_NOT_FOUND, {index: name})
    }
    const matches = (await this.kernel.adapter.indices.findMany({name, tenantId}))
      .filter(index => index.active && index.status === "active")
      .sort((left, right) => right.version - left.version)
    if (!matches[0]) throw new SearchError(SEARCH_ERRORS.INDEX_NOT_FOUND, {index: name, tenantId})
    return matches[0]
  }

  async requireByName(name: string | undefined, ctx: SearchOperationContext): Promise<SearchIndex> {
    return this.requireActive(name ?? this.kernel.config.defaultIndex, ctx)
  }

  async requireForQuery(name: string | undefined, ctx: SearchOperationContext): Promise<SearchIndex> {
    return this.requireByName(name, ctx)
  }

  private resolveAnalyzerInput(input: IndexCreateInput["analyzer"]): {name: string; config: AnalyzerConfig} {
    if (input === undefined) {
      return {name: this.kernel.config.defaultAnalyzer, config: resolveAnalyzer(this.kernel.config, this.kernel.config.defaultAnalyzer)}
    }
    const resolved = resolveAnalyzer(this.kernel.config, input)
    return {name: resolved.name, config: resolved as AnalyzerConfig}
  }

  async create(input: IndexCreateInput, ctx: SearchOperationContext = {}): Promise<SearchIndex> {
    this.kernel.assertCapability("full-text")
    if (!input || typeof input.name !== "string" || !isValidIndexName(input.name)) {
      throw new SearchError(SEARCH_ERRORS.INDEX_INVALID, {
        field: "name",
        value: input?.name,
        hint: "Utilisez des minuscules, chiffres, - ou _ (max 64 caractères).",
      })
    }
    const tenantId = this.tenant(ctx)
    const fields = normalizeFieldDefinitions(input.fields)
    const analyzer = this.resolveAnalyzerInput(input.analyzer)
    const tenantIndices = await this.kernel.adapter.indices.findMany({tenantId})
    const existing = tenantIndices.filter(index => index.name === input.name)
    if (existing.some(index => index.active && index.status === "active")) {
      throw new SearchError(SEARCH_ERRORS.INDEX_EXISTS, {index: input.name})
    }
    const activeCount = tenantIndices.filter(index => index.status !== "archived").length
    if (activeCount >= this.kernel.config.quotas.maxIndexes) {
      throw new SearchError(SEARCH_ERRORS.QUOTA_EXCEEDED, {
        dimension: "maxIndexes",
        limit: this.kernel.config.quotas.maxIndexes,
      })
    }
    const maxVersion = existing.reduce((max, index) => Math.max(max, index.version), 0)
    const at = this.kernel.iso()
    const record = await this.kernel.adapter.indices.create({
      id: crypto.randomUUID(),
      name: input.name,
      version: maxVersion + 1,
      status: "active",
      active: true,
      fields,
      analyzer: analyzer.name,
      analyzerConfig: analyzer.config,
      description: input.description,
      lastReindexedAt: null,
      tenantId,
      createdAt: at,
      updatedAt: at,
    })
    await this.kernel.audit.record({
      action: "index.create",
      resource: "index",
      resourceId: record.id,
      decision: "success",
      detail: {index: record.name, version: record.version, fields: record.fields.length},
      tenantId,
    }, ctx)
    await this.kernel.emit(SEARCH_EVENTS.IndexCreated, {
      index: record.name,
      version: record.version,
      fields: record.fields.length,
    }, ctx)
    return record
  }

  async update(name: string, input: IndexUpdateInput, ctx: SearchOperationContext = {}): Promise<SearchIndex> {
    const current = await this.requireActive(name, ctx)
    const tenantId = this.tenant(ctx)
    const fields = input.fields !== undefined ? normalizeFieldDefinitions(input.fields) : current.fields
    const analyzer = input.analyzer !== undefined
      ? (() => {
          const resolved = resolveAnalyzer(this.kernel.config, input.analyzer)
          return {name: resolved.name, config: resolved as AnalyzerConfig}
        })()
      : {name: current.analyzer, config: current.analyzerConfig}
    const updated = await this.kernel.adapter.indices.update(current.id, {
      fields,
      analyzer: analyzer.name,
      analyzerConfig: analyzer.config,
      description: input.description ?? current.description,
      version: current.version + 1,
      updatedAt: this.kernel.iso(),
    })
    if (!updated) throw new SearchError(SEARCH_ERRORS.INDEX_NOT_FOUND, {index: name})
    await this.kernel.audit.record({
      action: "index.update",
      resource: "index",
      resourceId: updated.id,
      decision: "success",
      detail: {index: updated.name, version: updated.version, fields: updated.fields.length},
      tenantId,
    }, ctx)
    await this.kernel.emit(SEARCH_EVENTS.IndexUpdated, {
      index: updated.name,
      version: updated.version,
      fields: updated.fields.length,
    }, ctx)
    return updated
  }

  async get(nameOrId: string, ctx: SearchOperationContext = {}): Promise<SearchIndex> {
    this.kernel.assertCapability("full-text")
    const tenantId = this.tenant(ctx)
    const candidates = await this.kernel.adapter.indices.findMany({tenantId})
    const active = candidates
      .filter(index => index.name === nameOrId && index.active && index.status === "active")
      .sort((left, right) => right.version - left.version)[0]
    if (active) return active
    const byId = candidates.find(index => index.id === nameOrId)
    if (byId) return byId
    throw new SearchError(SEARCH_ERRORS.INDEX_NOT_FOUND, {index: nameOrId})
  }

  async list(ctx: SearchOperationContext = {}, options: {includeArchived?: boolean} = {}): Promise<SearchIndex[]> {
    this.kernel.assertCapability("full-text")
    const tenantId = this.tenant(ctx)
    const indices = await this.kernel.adapter.indices.findMany({tenantId})
    return indices
      .filter(index => options.includeArchived || index.active)
      .sort((left, right) => left.name.localeCompare(right.name) || right.version - left.version)
  }

  async delete(name: string, ctx: SearchOperationContext = {}): Promise<{deleted: true; index: string}> {
    const current = await this.requireActive(name, ctx)
    const tenantId = this.tenant(ctx)
    const documents = await this.kernel.adapter.documents.findMany({indexId: current.id})
    for (const document of documents) {
      await this.kernel.adapter.documents.delete(document.id)
    }
    await this.kernel.adapter.indices.delete(current.id)
    await this.kernel.audit.record({
      action: "index.delete",
      resource: "index",
      resourceId: current.id,
      decision: "success",
      detail: {index: current.name, version: current.version, documents: documents.length},
      tenantId,
    }, ctx)
    await this.kernel.emit(SEARCH_EVENTS.IndexDeleted, {index: current.name}, ctx)
    return {deleted: true, index: current.name}
  }

  resolveAnalyzerFor(index: SearchIndex, fieldName?: string): ReturnType<typeof resolveAnalyzer> {
    if (fieldName) {
      const field = index.fields.find(item => item.name === fieldName)
      if (field?.analyzer) {
        const configured = this.kernel.config.analyzers[field.analyzer]
        return resolveAnalyzer(this.kernel.config, configured ?? field.analyzer)
      }
    }
    return resolveAnalyzer(this.kernel.config, index.analyzerConfig)
  }
}

export function assertValidLocale(locale: string): void {
  if (!isValidLocale(locale)) {
    throw new SearchError(SEARCH_ERRORS.VALIDATION_FAILED, {field: "locale", value: locale})
  }
}
