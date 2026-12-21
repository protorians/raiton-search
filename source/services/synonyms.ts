import crypto from "node:crypto"
import type {
  MaybeSynonymInput,
  SearchOperationContext,
  SynonymInput,
  SynonymSet,
  SynonymsUpdateInput,
} from "../types.ts"
import {isValidLocale} from "../config.ts"
import {SEARCH_ERRORS, SearchError} from "../errors.ts"
import {SEARCH_EVENTS} from "../events.ts"
import type {SearchKernel} from "../kernel.ts"
import {normalizeText} from "./analyzer.ts"

const MAX_GROUPS = 500
const MAX_TERMS_PER_GROUP = 50
const MAX_TERM_LENGTH = 100

export function normalizeSynonymGroups(raw: unknown): string[][] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new SearchError(SEARCH_ERRORS.SYNONYM_INVALID, {field: "groups", reason: "Au moins un groupe est requis."})
  }
  if (raw.length > MAX_GROUPS) {
    throw new SearchError(SEARCH_ERRORS.SYNONYM_INVALID, {field: "groups", reason: `Maximum ${MAX_GROUPS} groupes.`})
  }
  const seen = new Map<string, number>()
  const groups: string[][] = []
  for (const [groupIndex, rawGroup] of raw.entries()) {
    if (!Array.isArray(rawGroup) || rawGroup.length === 0) {
      throw new SearchError(SEARCH_ERRORS.SYNONYM_INVALID, {
        field: `groups[${groupIndex}]`,
        reason: "Groupe vide ou invalide.",
      })
    }
    if (rawGroup.length < 2) {
      throw new SearchError(SEARCH_ERRORS.SYNONYM_INVALID, {
        field: `groups[${groupIndex}]`,
        reason: "Un groupe de synonymes requiert au moins deux termes.",
      })
    }
    if (rawGroup.length > MAX_TERMS_PER_GROUP) {
      throw new SearchError(SEARCH_ERRORS.SYNONYM_INVALID, {
        field: `groups[${groupIndex}]`,
        reason: `Maximum ${MAX_TERMS_PER_GROUP} termes par groupe.`,
      })
    }
    const terms: string[] = []
    for (const rawTerm of rawGroup) {
      if (typeof rawTerm !== "string") {
        throw new SearchError(SEARCH_ERRORS.SYNONYM_INVALID, {
          field: `groups[${groupIndex}]`,
          reason: "Terme de synonyme invalide.",
        })
      }
      const term = rawTerm.trim().replace(/\s+/g, " ")
      if (!term || term.length > MAX_TERM_LENGTH) {
        throw new SearchError(SEARCH_ERRORS.SYNONYM_INVALID, {
          field: `groups[${groupIndex}]`,
          term: rawTerm,
          reason: term ? "Terme trop long." : "Terme vide.",
        })
      }
      const key = normalizeText(term)
      if (seen.has(key)) {
        throw new SearchError(SEARCH_ERRORS.SYNONYM_INVALID, {
          field: `groups[${groupIndex}]`,
          term,
          reason: seen.get(key) === groupIndex
            ? "Terme dupliqué dans le groupe."
            : "Terme présent dans plusieurs groupes (boucle ou doublon).",
        })
      }
      seen.set(key, groupIndex)
      terms.push(term)
    }
    groups.push(terms)
  }
  return groups
}

export class SynonymService {
  constructor(private readonly kernel: SearchKernel) {}

  private tenant(ctx: SearchOperationContext): string | null {
    return this.kernel.tenantOf(ctx)
  }

  private pickGroups(input: MaybeSynonymInput): string[][] | undefined {
    return input.groups ?? input.terms
  }

  async create(input: SynonymInput, ctx: SearchOperationContext = {}): Promise<SynonymSet> {
    this.kernel.assertCapability("synonyms")
    const tenantId = this.tenant(ctx)
    const indexName = input.index ?? input.indexName
    const index = await this.kernel.indexes.requireByName(indexName, ctx)
    if (!input.locale || !isValidLocale(input.locale)) {
      throw new SearchError(SEARCH_ERRORS.SYNONYM_INVALID, {field: "locale", value: input.locale})
    }
    const status = input.status ?? "active"
    if (status !== "active" && status !== "disabled") {
      throw new SearchError(SEARCH_ERRORS.SYNONYM_INVALID, {field: "status", value: status})
    }
    const groups = normalizeSynonymGroups(this.pickGroups(input))
    const at = this.kernel.iso()
    const record = await this.kernel.adapter.synonyms.create({
      id: crypto.randomUUID(),
      indexName: index.name,
      locale: input.locale,
      groups,
      status,
      tenantId,
      createdAt: at,
      updatedAt: at,
    })
    await this.kernel.audit.record({
      action: "synonyms.create",
      resource: "synonyms",
      resourceId: record.id,
      decision: "success",
      detail: {index: index.name, locale: record.locale, groups: record.groups.length},
      tenantId,
    }, ctx)
    await this.kernel.emit(SEARCH_EVENTS.SynonymsUpdated, {
      index: record.indexName,
      locale: record.locale,
      synonymSetId: record.id,
      action: "created",
      groups: record.groups.length,
    }, ctx)
    return record
  }

  private async require(id: string, ctx: SearchOperationContext): Promise<SynonymSet> {
    this.kernel.assertCapability("synonyms")
    const tenantId = this.tenant(ctx)
    const record = await this.kernel.adapter.synonyms.findById(id)
    if (!record || record.tenantId !== tenantId) {
      throw new SearchError(SEARCH_ERRORS.SYNONYM_NOT_FOUND, {id})
    }
    return record
  }

  async update(id: string, input: SynonymsUpdateInput, ctx: SearchOperationContext = {}): Promise<SynonymSet> {
    const current = await this.require(id, ctx)
    if (input.locale !== undefined && (!input.locale || !isValidLocale(input.locale))) {
      throw new SearchError(SEARCH_ERRORS.SYNONYM_INVALID, {field: "locale", value: input.locale})
    }
    if (input.status !== undefined && input.status !== "active" && input.status !== "disabled") {
      throw new SearchError(SEARCH_ERRORS.SYNONYM_INVALID, {field: "status", value: input.status})
    }
    const groups = this.pickGroups(input) !== undefined ? normalizeSynonymGroups(this.pickGroups(input)) : current.groups
    const updated = await this.kernel.adapter.synonyms.update(current.id, {
      locale: input.locale ?? current.locale,
      groups,
      status: input.status ?? current.status,
      updatedAt: this.kernel.iso(),
    })
    if (!updated) throw new SearchError(SEARCH_ERRORS.SYNONYM_NOT_FOUND, {id})
    await this.kernel.audit.record({
      action: "synonyms.update",
      resource: "synonyms",
      resourceId: updated.id,
      decision: "success",
      detail: {index: updated.indexName, locale: updated.locale, groups: updated.groups.length},
      tenantId: updated.tenantId,
    }, ctx)
    await this.kernel.emit(SEARCH_EVENTS.SynonymsUpdated, {
      index: updated.indexName,
      locale: updated.locale,
      synonymSetId: updated.id,
      action: "updated",
      groups: updated.groups.length,
    }, ctx)
    return updated
  }

  async delete(id: string, ctx: SearchOperationContext = {}): Promise<{deleted: true; id: string}> {
    const current = await this.require(id, ctx)
    await this.kernel.adapter.synonyms.delete(current.id)
    await this.kernel.audit.record({
      action: "synonyms.delete",
      resource: "synonyms",
      resourceId: current.id,
      decision: "success",
      detail: {index: current.indexName, locale: current.locale},
      tenantId: current.tenantId,
    }, ctx)
    await this.kernel.emit(SEARCH_EVENTS.SynonymsUpdated, {
      index: current.indexName,
      locale: current.locale,
      synonymSetId: current.id,
      action: "deleted",
      groups: current.groups.length,
    }, ctx)
    return {deleted: true, id: current.id}
  }

  async get(id: string, ctx: SearchOperationContext = {}): Promise<SynonymSet> {
    return this.require(id, ctx)
  }

  async list(
    indexName?: string,
    locale?: string,
    ctx: SearchOperationContext = {},
  ): Promise<SynonymSet[]> {
    this.kernel.assertCapability("synonyms")
    const tenantId = this.tenant(ctx)
    const records = await this.kernel.adapter.synonyms.findMany({tenantId})
    return records
      .filter(record => {
        if (indexName && record.indexName !== indexName) return false
        if (locale && record.locale !== locale) return false
        return true
      })
      .sort((left, right) => left.indexName.localeCompare(right.indexName)
        || left.locale.localeCompare(right.locale)
        || left.id.localeCompare(right.id))
  }

  /** Active synonym groups for query expansion (locale optional). */
  async activeGroups(indexName: string, locale: string | undefined, tenantId: string | null): Promise<string[][]> {
    if (!this.kernel.config.capabilities.includes("synonyms")) return []
    const records = await this.kernel.adapter.synonyms.findMany({tenantId, indexName, status: "active"})
    return records
      .filter(record => !locale || record.locale === locale)
      .sort((left, right) => left.locale.localeCompare(right.locale) || left.id.localeCompare(right.id))
      .flatMap(record => record.groups)
  }
}
