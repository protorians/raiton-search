import crypto from "node:crypto"
import type {
  BoostRule,
  RankingProfile,
  RankingProfileInput,
  RankingProfileUpdateInput,
  SearchOperationContext,
} from "../types.ts"
import {SEARCH_ERRORS, SearchError} from "../errors.ts"
import {SEARCH_EVENTS} from "../events.ts"
import type {SearchKernel} from "../kernel.ts"

export class RankingService {
  constructor(private readonly kernel: SearchKernel) {}

  private tenant(ctx: SearchOperationContext): string | null {
    return this.kernel.tenantOf(ctx)
  }

  private validateWeights(raw: unknown, field: string): Record<string, number> {
    if (raw === undefined) return {}
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new SearchError(SEARCH_ERRORS.RANKING_PROFILE_INVALID, {field, reason: "Objet attendu."})
    }
    const weights: Record<string, number> = {}
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (!key.trim()) {
        throw new SearchError(SEARCH_ERRORS.RANKING_PROFILE_INVALID, {field, reason: "Nom de champ vide."})
      }
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 1000) {
        throw new SearchError(SEARCH_ERRORS.RANKING_PROFILE_INVALID, {
          field: `${field}.${key}`,
          reason: "Pondération strictement positive attendue.",
        })
      }
      weights[key] = value
    }
    return weights
  }

  private validateBoostRules(raw: unknown): BoostRule[] {
    if (raw === undefined) return []
    if (!Array.isArray(raw)) {
      throw new SearchError(SEARCH_ERRORS.RANKING_PROFILE_INVALID, {field: "boostRules", reason: "Tableau attendu."})
    }
    return raw.map((entry, index) => {
      if (!entry || typeof entry !== "object") {
        throw new SearchError(SEARCH_ERRORS.RANKING_PROFILE_INVALID, {field: `boostRules[${index}]`})
      }
      const rule = entry as BoostRule
      if (typeof rule.field !== "string" || !rule.field.trim()) {
        throw new SearchError(SEARCH_ERRORS.RANKING_PROFILE_INVALID, {field: `boostRules[${index}].field`})
      }
      if (typeof rule.weight !== "number" || !Number.isFinite(rule.weight) || rule.weight < 0 || rule.weight > 1000) {
        throw new SearchError(SEARCH_ERRORS.RANKING_PROFILE_INVALID, {
          field: `boostRules[${index}].weight`,
          reason: "Poids positif ou nul attendu.",
        })
      }
      return {...rule, field: rule.field.trim()}
    })
  }

  private validateWeightsForIndex(fieldWeights: Record<string, number>, boostRules: BoostRule[], indexFields: Set<string> | null): void {
    if (!indexFields) return
    for (const field of Object.keys(fieldWeights)) {
      if (!indexFields.has(field)) {
        throw new SearchError(SEARCH_ERRORS.RANKING_PROFILE_INVALID, {
          field: `fieldWeights.${field}`,
          reason: "Champ absent de l'index.",
        })
      }
    }
    for (const rule of boostRules) {
      if (!indexFields.has(rule.field)) {
        throw new SearchError(SEARCH_ERRORS.RANKING_PROFILE_INVALID, {
          field: "boostRules",
          reason: `Champ "${rule.field}" absent de l'index.`,
        })
      }
    }
  }

  private async indexFields(indexName: string | null | undefined, ctx: SearchOperationContext): Promise<Set<string> | null> {
    if (!indexName) return null
    const index = await this.kernel.indexes.requireByName(indexName, ctx)
    return new Set(index.fields.map(field => field.name))
  }

  async create(input: RankingProfileInput, ctx: SearchOperationContext = {}): Promise<RankingProfile> {
    this.kernel.assertCapability("full-text")
    const tenantId = this.tenant(ctx)
    if (!input || typeof input.name !== "string" || !input.name.trim()) {
      throw new SearchError(SEARCH_ERRORS.RANKING_PROFILE_INVALID, {field: "name"})
    }
    const fieldWeights = this.validateWeights(input.fieldWeights, "fieldWeights")
    const boostRules = this.validateBoostRules(input.boostRules)
    const indexName = input.indexName?.trim() || null
    this.validateWeightsForIndex(fieldWeights, boostRules, await this.indexFields(indexName, ctx))
    const phraseBoost = input.phraseBoost ?? this.kernel.config.ranking.phraseBoost
    if (typeof phraseBoost !== "number" || !Number.isFinite(phraseBoost) || phraseBoost < 0 || phraseBoost > 100) {
      throw new SearchError(SEARCH_ERRORS.RANKING_PROFILE_INVALID, {field: "phraseBoost"})
    }
    for (const field of ["textWeight", "vectorWeight"] as const) {
      const value = input[field]
      if (value !== undefined && value !== null && (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100)) {
        throw new SearchError(SEARCH_ERRORS.RANKING_PROFILE_INVALID, {field})
      }
    }
    const existing = (await this.kernel.adapter.rankingProfiles.findMany({tenantId}))
      .filter(profile => profile.name === input.name.trim() && profile.indexName === indexName)
    if (existing.length) {
      throw new SearchError(SEARCH_ERRORS.RANKING_PROFILE_INVALID, {
        field: "name",
        reason: "Un profil porte déjà ce nom pour cet index.",
      })
    }
    const at = this.kernel.iso()
    const record = await this.kernel.adapter.rankingProfiles.create({
      id: crypto.randomUUID(),
      name: input.name.trim(),
      indexName,
      fieldWeights,
      boostRules,
      phraseBoost,
      textWeight: input.textWeight ?? null,
      vectorWeight: input.vectorWeight ?? null,
      tenantId,
      createdAt: at,
      updatedAt: at,
    })
    await this.kernel.audit.record({
      action: "ranking.create",
      resource: "rankingProfile",
      resourceId: record.id,
      decision: "success",
      detail: {name: record.name, indexName: record.indexName},
      tenantId,
    }, ctx)
    await this.kernel.emit(SEARCH_EVENTS.RankingProfileUpdated, {
      profileId: record.id,
      name: record.name,
      action: "created",
    }, ctx)
    return record
  }

  private async require(id: string, ctx: SearchOperationContext): Promise<RankingProfile> {
    this.kernel.assertCapability("full-text")
    const tenantId = this.tenant(ctx)
    const record = await this.kernel.adapter.rankingProfiles.findById(id)
    if (!record || record.tenantId !== tenantId) {
      throw new SearchError(SEARCH_ERRORS.RANKING_PROFILE_NOT_FOUND, {id})
    }
    return record
  }

  async update(id: string, input: RankingProfileUpdateInput, ctx: SearchOperationContext = {}): Promise<RankingProfile> {
    const current = await this.require(id, ctx)
    const name = input.name !== undefined ? String(input.name).trim() : current.name
    if (!name) throw new SearchError(SEARCH_ERRORS.RANKING_PROFILE_INVALID, {field: "name"})
    const indexName = input.indexName !== undefined ? (input.indexName?.trim() || null) : current.indexName
    const fieldWeights = input.fieldWeights !== undefined ? this.validateWeights(input.fieldWeights, "fieldWeights") : current.fieldWeights
    const boostRules = input.boostRules !== undefined ? this.validateBoostRules(input.boostRules) : current.boostRules
    this.validateWeightsForIndex(fieldWeights, boostRules, await this.indexFields(indexName, ctx))
    const phraseBoost = input.phraseBoost ?? current.phraseBoost
    if (typeof phraseBoost !== "number" || !Number.isFinite(phraseBoost) || phraseBoost < 0 || phraseBoost > 100) {
      throw new SearchError(SEARCH_ERRORS.RANKING_PROFILE_INVALID, {field: "phraseBoost"})
    }
    for (const field of ["textWeight", "vectorWeight"] as const) {
      const value = input[field]
      if (value !== undefined && value !== null && (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100)) {
        throw new SearchError(SEARCH_ERRORS.RANKING_PROFILE_INVALID, {field})
      }
    }
    const updated = await this.kernel.adapter.rankingProfiles.update(current.id, {
      name,
      indexName,
      fieldWeights,
      boostRules,
      phraseBoost,
      textWeight: input.textWeight !== undefined ? input.textWeight : current.textWeight,
      vectorWeight: input.vectorWeight !== undefined ? input.vectorWeight : current.vectorWeight,
      updatedAt: this.kernel.iso(),
    })
    if (!updated) throw new SearchError(SEARCH_ERRORS.RANKING_PROFILE_NOT_FOUND, {id})
    await this.kernel.audit.record({
      action: "ranking.update",
      resource: "rankingProfile",
      resourceId: updated.id,
      decision: "success",
      detail: {name: updated.name, indexName: updated.indexName},
      tenantId: updated.tenantId,
    }, ctx)
    await this.kernel.emit(SEARCH_EVENTS.RankingProfileUpdated, {
      profileId: updated.id,
      name: updated.name,
      action: "updated",
    }, ctx)
    return updated
  }

  async list(ctx: SearchOperationContext = {}): Promise<RankingProfile[]> {
    this.kernel.assertCapability("full-text")
    const tenantId = this.tenant(ctx)
    const profiles = await this.kernel.adapter.rankingProfiles.findMany({tenantId})
    return profiles.sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id))
  }

  async get(id: string, ctx: SearchOperationContext = {}): Promise<RankingProfile> {
    return this.require(id, ctx)
  }

  async delete(id: string, ctx: SearchOperationContext = {}): Promise<{deleted: true; id: string}> {
    const current = await this.require(id, ctx)
    await this.kernel.adapter.rankingProfiles.delete(current.id)
    await this.kernel.audit.record({
      action: "ranking.delete",
      resource: "rankingProfile",
      resourceId: current.id,
      decision: "success",
      detail: {name: current.name, indexName: current.indexName},
      tenantId: current.tenantId,
    }, ctx)
    await this.kernel.emit(SEARCH_EVENTS.RankingProfileUpdated, {
      profileId: current.id,
      name: current.name,
      action: "deleted",
    }, ctx)
    return {deleted: true, id: current.id}
  }

  async resolve(
    nameOrId: string | undefined,
    ctx: SearchOperationContext,
    indexName: string,
  ): Promise<RankingProfile | null> {
    if (!nameOrId) return null
    this.kernel.assertCapability("full-text")
    const tenantId = this.tenant(ctx)
    const profiles = (await this.kernel.adapter.rankingProfiles.findMany({tenantId}))
      .filter(profile => profile.indexName === null || profile.indexName === indexName)
    const found = profiles.find(profile => profile.id === nameOrId)
      ?? profiles.find(profile => profile.name === nameOrId)
    if (!found) {
      throw new SearchError(SEARCH_ERRORS.RANKING_PROFILE_NOT_FOUND, {profile: nameOrId, index: indexName})
    }
    return found
  }
}
