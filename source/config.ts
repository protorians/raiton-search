import fs from "node:fs"
import path from "node:path"
import {pathToFileURL} from "node:url"
import {
  CAPABILITIES,
  CAPABILITY_BY_CODE,
  CAPABILITY_BY_ID,
  CAPABILITY_DEFINITIONS,
  IMPLEMENTED_CAPABILITIES,
  type CapabilityCode,
  type CapabilityId,
  type CapabilityInput,
  type SearchConfig,
  type SearchConfigInput,
} from "./types.ts"
import {SEARCH_ERRORS, SearchError} from "./errors.ts"

export const CONTRACT_VERSION = "1.0.0"
export const RAITON_SUPPORTED_RANGE = ">=6.23.2-beta.51 <7.0.0"
export const CONFIG_VERSION = 1
export const CONFIG_FILE = "raiton-search.config.json"
export const MANIFEST_FILE = "raiton-search.persistence.json"

export const DEFAULT_STOP_WORDS: Record<string, string[]> = {
  fr: [
    "le", "la", "les", "un", "une", "des", "de", "du", "et", "ou", "a", "au", "aux",
    "en", "dans", "pour", "par", "sur", "avec", "est", "sont", "ce", "cette", "ces",
    "que", "qui", "quoi", "dont", "ne", "pas", "plus", "se", "sa", "son", "ses",
    "il", "elle", "ils", "elles", "nous", "vous", "je", "tu", "on", "mais", "comme",
  ],
  en: [
    "the", "a", "an", "and", "or", "of", "to", "in", "for", "on", "with", "at", "by",
    "from", "is", "are", "was", "were", "be", "been", "being", "this", "that", "these",
    "those", "it", "its", "as", "but", "not", "no", "if", "then", "than", "so", "we",
    "you", "they", "he", "she", "i", "do", "does", "did", "has", "have", "had",
  ],
}

export const DEFAULT_ANALYZERS = {
  standard: {
    locale: "fr",
    lowercase: true,
    normalizeDiacritics: true,
    tokenizer: "unicode",
    stemming: true,
    minTokenLength: 2,
    prefix: false,
  },
  fr: {
    locale: "fr",
    lowercase: true,
    normalizeDiacritics: true,
    tokenizer: "unicode",
    stemming: true,
    minTokenLength: 2,
    prefix: false,
  },
  en: {
    locale: "en",
    lowercase: true,
    normalizeDiacritics: false,
    tokenizer: "unicode",
    stemming: true,
    minTokenLength: 2,
    prefix: false,
  },
} as const

const DIALECTS = ["postgres", "mysql", "sqlite"]
const ORMS = ["prisma", "drizzle", "typeorm", "kysely", "sequelize", "generic"]
const LOG_LEVELS = ["debug", "info", "warn", "error"]
const NAME_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/
const LOCALE_PATTERN = /^[a-z]{2,3}(?:-[A-Z]{2})?$/

export const DEFAULT_SEARCH_CONFIG: SearchConfig = {
  multiTenant: false,
  capabilities: [...IMPLEMENTED_CAPABILITIES],
  defaultIndex: "default",
  analyzers: JSON.parse(JSON.stringify(DEFAULT_ANALYZERS)),
  defaultAnalyzer: "standard",
  tokenizer: {lowercase: true, normalizeDiacritics: true},
  stopWords: JSON.parse(JSON.stringify(DEFAULT_STOP_WORDS)),
  stemming: true,
  maxPageSize: 100,
  defaultPageSize: 10,
  maxQueryLength: 512,
  hybrid: {textWeight: 0.7, vectorWeight: 0.3},
  embeddings: {enabled: true, dimensions: 16, fallbackHash: true, provider: null},
  facets: {maxFacets: 5, maxValues: 20},
  ranking: {phraseBoost: 2},
  synonyms: {expansionWeight: 0.5},
  reindex: {batchSize: 50, keepOldVersions: true, staleAfterSeconds: 3600},
  quotas: {maxIndexes: 100, maxDocumentsPerIndex: 10_000, maxReindexJobs: 500},
  persistence: {
    orm: null,
    dialect: "postgres",
    directory: "source/database",
    tablePrefix: "search_",
    manifest: MANIFEST_FILE,
  },
  secrets: {
    signingKeyEnv: "SEARCH_SIGNING_KEY",
    encryptionKeyEnv: "SEARCH_ENCRYPTION_KEY",
    requireSigningKey: false,
    requireEncryptionKey: false,
  },
  observability: {metrics: true, traces: false, logLevel: "info"},
  audit: {enabled: true},
}

const ALIASES: Record<string, CapabilityId> = Object.fromEntries(
  CAPABILITY_DEFINITIONS.flatMap(definition => [
    [definition.id, definition.id],
    ...definition.aliases.map(alias => [alias.toLowerCase(), definition.id]),
  ]),
) as Record<string, CapabilityId>

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function mergeDefined<T extends Record<string, any>>(base: T, patch?: Record<string, any>): T {
  const result: Record<string, any> = {...base}
  if (!patch) return result as T
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    if (isPlainObject(value) && isPlainObject(base[key])) {
      result[key] = mergeDefined(base[key], value)
    } else {
      result[key] = value
    }
  }
  return result as T
}

/** Normalize a capability spelling (canonical name, 3-digit code or alias). */
export function normalizeCapability(value: CapabilityInput): CapabilityId {
  const raw = String(value ?? "").trim().toLowerCase().replace(/[\s_]+/g, "-")
  if (!raw) {
    throw new SearchError(SEARCH_ERRORS.CAPABILITY_UNKNOWN, {
      capability: value,
      available: CAPABILITIES,
    })
  }
  const canonical = ALIASES[raw]
  if (canonical) return canonical
  const padded = raw.length <= 3 && /^[0-9]+$/.test(raw) ? raw.padStart(3, "0") : raw
  const byCode = CAPABILITY_BY_CODE[padded as CapabilityCode]
  if (byCode) return byCode.id
  throw new SearchError(SEARCH_ERRORS.CAPABILITY_UNKNOWN, {
    capability: value,
    available: CAPABILITIES,
    hint: `Utilisez un nom canonique: ${CAPABILITIES.join(", ")}.`,
  })
}

export function capabilityCode(capability: CapabilityInput): CapabilityCode {
  return CAPABILITY_BY_ID[normalizeCapability(capability)].code
}

/**
 * Resolve a capability list to canonical declaration order. `foundation` is
 * always included; missing dependencies are a fail-closed configuration error.
 */
export function resolveCapabilities(input?: CapabilityInput[] | string): CapabilityId[] {
  const values = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(",")
      : []
  const selected = new Set<CapabilityId>(["foundation"])
  for (const value of values) {
    if (value === undefined || value === null || String(value).trim() === "") continue
    selected.add(normalizeCapability(value))
  }
  for (const capability of selected) {
    for (const dependency of CAPABILITY_BY_ID[capability].requires) {
      if (!selected.has(dependency)) {
        throw new SearchError(SEARCH_ERRORS.CAPABILITY_DEPENDENCY, {
          capability,
          dependency,
          hint: `Activez "${dependency}" ou retirez "${capability}".`,
        })
      }
    }
  }
  return CAPABILITIES.filter(capability => selected.has(capability))
}

export function validateCapabilityComposition(config: SearchConfig): void {
  for (const capability of config.capabilities) {
    const definition = CAPABILITY_BY_ID[capability]
    if (!definition) throw new SearchError(SEARCH_ERRORS.CAPABILITY_UNKNOWN, {capability})
    for (const dependency of definition.requires) {
      if (!config.capabilities.includes(dependency)) {
        throw new SearchError(SEARCH_ERRORS.CAPABILITY_DEPENDENCY, {capability, dependency})
      }
    }
  }
}

function assertRange(value: unknown, field: string, min: number, max: number, issues: Array<{field: string; message: string}>): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    issues.push({field, message: `Doit être un nombre entre ${min} et ${max}.`})
  }
}

function assertPositiveInt(value: unknown, field: string, issues: Array<{field: string; message: string}>): void {
  if (!Number.isInteger(value) || (value as number) < 1) {
    issues.push({field, message: "Doit être un entier positif."})
  }
}

function validateConfigValues(config: SearchConfig): void {
  const issues: Array<{field: string; message: string}> = []
  if (!NAME_PATTERN.test(config.defaultIndex)) {
    issues.push({field: "defaultIndex", message: "Nom d'index invalide (minuscules, chiffres, - et _)."})
  }
  if (!config.analyzers[config.defaultAnalyzer]) {
    issues.push({field: "defaultAnalyzer", message: `Analyseur "${config.defaultAnalyzer}" introuvable.`})
  }
  for (const [name, analyzer] of Object.entries(config.analyzers)) {
    if (!isPlainObject(analyzer)) {
      issues.push({field: `analyzers.${name}`, message: "Doit être un objet."})
      continue
    }
    if (analyzer.tokenizer !== undefined && !["unicode", "whitespace"].includes(analyzer.tokenizer)) {
      issues.push({field: `analyzers.${name}.tokenizer`, message: "Valeur attendue: unicode ou whitespace."})
    }
    if (analyzer.locale !== undefined && !LOCALE_PATTERN.test(String(analyzer.locale))) {
      issues.push({field: `analyzers.${name}.locale`, message: "Locale invalide."})
    }
    if (analyzer.stopWords !== undefined && (!Array.isArray(analyzer.stopWords) || analyzer.stopWords.some(word => typeof word !== "string" || !word.trim()))) {
      issues.push({field: `analyzers.${name}.stopWords`, message: "Liste de mots vides attendue."})
    }
    if (analyzer.minTokenLength !== undefined) assertRange(analyzer.minTokenLength, `analyzers.${name}.minTokenLength`, 1, 50, issues)
  }
  for (const [locale, words] of Object.entries(config.stopWords)) {
    if (!LOCALE_PATTERN.test(locale)) issues.push({field: `stopWords.${locale}`, message: "Locale invalide."})
    if (!Array.isArray(words) || words.some(word => typeof word !== "string" || !word.trim())) {
      issues.push({field: `stopWords.${locale}`, message: "Liste de mots vides attendue."})
    }
  }
  assertRange(config.maxPageSize, "maxPageSize", 1, 1000, issues)
  assertRange(config.defaultPageSize, "defaultPageSize", 1, 1000, issues)
  if (config.defaultPageSize > config.maxPageSize) {
    issues.push({field: "defaultPageSize", message: "Doit être inférieur ou égal à maxPageSize."})
  }
  assertRange(config.maxQueryLength, "maxQueryLength", 1, 10_000, issues)
  for (const field of ["textWeight", "vectorWeight"] as const) {
    const value = config.hybrid[field]
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) {
      issues.push({field: `hybrid.${field}`, message: "Doit être un nombre positif ou nul."})
    }
  }
  if (config.hybrid.textWeight + config.hybrid.vectorWeight <= 0) {
    issues.push({field: "hybrid", message: "La somme des pondérations doit être strictement positive."})
  }
  assertRange(config.embeddings.dimensions, "embeddings.dimensions", 1, 4096, issues)
  assertRange(config.facets.maxFacets, "facets.maxFacets", 1, 50, issues)
  assertRange(config.facets.maxValues, "facets.maxValues", 1, 500, issues)
  assertRange(config.ranking.phraseBoost, "ranking.phraseBoost", 0, 100, issues)
  assertRange(config.synonyms.expansionWeight, "synonyms.expansionWeight", 0, 1, issues)
  assertPositiveInt(config.reindex.batchSize, "reindex.batchSize", issues)
  assertPositiveInt(config.reindex.staleAfterSeconds, "reindex.staleAfterSeconds", issues)
  assertPositiveInt(config.quotas.maxIndexes, "quotas.maxIndexes", issues)
  assertPositiveInt(config.quotas.maxDocumentsPerIndex, "quotas.maxDocumentsPerIndex", issues)
  assertPositiveInt(config.quotas.maxReindexJobs, "quotas.maxReindexJobs", issues)
  if (!DIALECTS.includes(config.persistence.dialect)) {
    issues.push({field: "persistence.dialect", message: "Valeur attendue: postgres, mysql ou sqlite."})
  }
  if (config.persistence.orm !== null && !ORMS.includes(config.persistence.orm)) {
    issues.push({field: "persistence.orm", message: `Valeur attendue: ${ORMS.join(", ")} ou null.`})
  }
  if (!config.secrets.signingKeyEnv.trim()) issues.push({field: "secrets.signingKeyEnv", message: "Nom de variable requis."})
  if (!config.secrets.encryptionKeyEnv.trim()) issues.push({field: "secrets.encryptionKeyEnv", message: "Nom de variable requis."})
  if (!LOG_LEVELS.includes(config.observability.logLevel)) {
    issues.push({field: "observability.logLevel", message: `Valeur attendue: ${LOG_LEVELS.join(", ")}.`})
  }
  if (issues.length) {
    throw new SearchError(SEARCH_ERRORS.CONFIG_INVALID, {
      issues,
      hint: "Corrigez les champs signalés dans raiton-search.config.json.",
    })
  }
}

export function resolveSearchConfig(input: SearchConfigInput = {}): SearchConfig {
  const rawCapabilities = input.capabilities ?? DEFAULT_SEARCH_CONFIG.capabilities
  const capabilities = resolveCapabilities(rawCapabilities as CapabilityInput[] | string)
  const merged = mergeDefined(DEFAULT_SEARCH_CONFIG as any, input as any) as SearchConfig
  const config: SearchConfig = {
    ...merged,
    capabilities,
    analyzers: mergeDefined(DEFAULT_SEARCH_CONFIG.analyzers as any, input.analyzers as any),
    stopWords: mergeDefined(DEFAULT_SEARCH_CONFIG.stopWords as any, input.stopWords as any),
    tokenizer: mergeDefined(DEFAULT_SEARCH_CONFIG.tokenizer as any, input.tokenizer as any),
    hybrid: mergeDefined(DEFAULT_SEARCH_CONFIG.hybrid as any, input.hybrid as any),
    embeddings: mergeDefined(DEFAULT_SEARCH_CONFIG.embeddings as any, input.embeddings as any),
    facets: mergeDefined(DEFAULT_SEARCH_CONFIG.facets as any, input.facets as any),
    ranking: mergeDefined(DEFAULT_SEARCH_CONFIG.ranking as any, input.ranking as any),
    synonyms: mergeDefined(DEFAULT_SEARCH_CONFIG.synonyms as any, input.synonyms as any),
    reindex: mergeDefined(DEFAULT_SEARCH_CONFIG.reindex as any, input.reindex as any),
    quotas: mergeDefined(DEFAULT_SEARCH_CONFIG.quotas as any, input.quotas as any),
    persistence: mergeDefined(DEFAULT_SEARCH_CONFIG.persistence as any, input.persistence as any),
    secrets: mergeDefined(DEFAULT_SEARCH_CONFIG.secrets as any, input.secrets as any),
    observability: mergeDefined(DEFAULT_SEARCH_CONFIG.observability as any, input.observability as any),
    audit: mergeDefined(DEFAULT_SEARCH_CONFIG.audit as any, input.audit as any),
  }
  validateConfigValues(config)
  validateCapabilityComposition(config)
  return config
}

export function validateSearchSecrets(
  config: SearchConfig,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const missing: Array<{name: string; description: string}> = []
  if (config.secrets.requireSigningKey && !String(env[config.secrets.signingKeyEnv] ?? "").trim()) {
    missing.push({name: config.secrets.signingKeyEnv, description: "Clé de signature des preuves et événements sensibles."})
  }
  if (config.secrets.requireEncryptionKey && !String(env[config.secrets.encryptionKeyEnv] ?? "").trim()) {
    missing.push({name: config.secrets.encryptionKeyEnv, description: "Clé de chiffrement des champs masqués."})
  }
  if (missing.length) {
    throw new SearchError(SEARCH_ERRORS.SECRET_MISSING, {
      missing: missing.map(entry => entry.name),
      issues: missing,
      hint: `Définissez ${missing.map(entry => entry.name).join(" et ")} dans l'environnement.`,
    })
  }
}

export function capabilitySummary(
  config: SearchConfig,
): Array<{id: CapabilityId; code: CapabilityCode; enabled: boolean; implemented: boolean}> {
  return CAPABILITIES.map(id => ({
    id,
    code: CAPABILITY_BY_ID[id].code,
    enabled: config.capabilities.includes(id),
    implemented: IMPLEMENTED_CAPABILITIES.includes(id),
  }))
}

export function configPath(workdir: string): string | null {
  for (const candidate of [CONFIG_FILE, "raiton.search.json"]) {
    const target = path.join(workdir, candidate)
    if (fs.existsSync(target)) return target
  }
  return null
}

export async function loadProjectConfig(workdir: string): Promise<SearchConfigInput> {
  const file = configPath(workdir)
  if (file) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf-8"))
      if (!isPlainObject(parsed)) throw new Error("La configuration doit être un objet JSON.")
      if (parsed.configVersion !== undefined && parsed.configVersion !== CONFIG_VERSION) {
        throw new SearchError(SEARCH_ERRORS.CONTRACT_INCOMPATIBLE, {
          file: path.relative(workdir, file),
          configVersion: parsed.configVersion,
          supported: CONFIG_VERSION,
        })
      }
      return parsed as SearchConfigInput
    } catch (error: any) {
      if (error instanceof SearchError) throw error
      throw new SearchError(SEARCH_ERRORS.CONFIG_INVALID, {
        file: path.relative(workdir, file),
        message: error?.message ?? String(error),
      })
    }
  }
  for (const candidate of ["raiton.config.ts", "raiton.config.js", "raiton.config.mjs"]) {
    const target = path.join(workdir, candidate)
    if (!fs.existsSync(target)) continue
    try {
      const module = await import(pathToFileURL(target).href)
      const value = module.default ?? module.config ?? {}
      const search = value.search ?? value.searchModule ?? {}
      return isPlainObject(search) ? search as SearchConfigInput : {}
    } catch (error: any) {
      throw new SearchError(SEARCH_ERRORS.CONFIG_INVALID, {
        file: candidate,
        message: error?.message ?? String(error),
      })
    }
  }
  return {}
}

export async function loadResolvedConfig(workdir: string): Promise<SearchConfig> {
  return resolveSearchConfig(await loadProjectConfig(workdir))
}

export function writeProjectConfig(workdir: string, config: SearchConfigInput): string {
  const target = path.join(workdir, CONFIG_FILE)
  const payload = {configVersion: CONFIG_VERSION, ...config}
  fs.writeFileSync(target, `${JSON.stringify(payload, null, 2)}\n`, "utf-8")
  return target
}

export function isValidIndexName(name: string): boolean {
  return NAME_PATTERN.test(name)
}

export function isValidLocale(locale: string): boolean {
  return LOCALE_PATTERN.test(locale)
}
