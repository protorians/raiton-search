import crypto from "node:crypto"
import type {
  AnalyzerConfig,
  EmbeddingProvider,
  FieldDefinition,
  ResolvedAnalyzerConfig,
  SearchConfig,
  Token,
} from "../types.ts"
import {SEARCH_ERRORS, SearchError} from "../errors.ts"

export function normalizeText(
  value: string,
  options: {lowercase?: boolean; normalizeDiacritics?: boolean} = {},
): string {
  let output = value
  if (options.normalizeDiacritics !== false) output = output.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  if (options.lowercase !== false) output = output.toLowerCase()
  return output
}

/** Conservative deterministic stemmer shared by indexing and querying. */
export function stemToken(token: string): string {
  if (token.length <= 3) return token
  let stem = token
  if (stem.endsWith("s") && !stem.endsWith("ss")) stem = stem.slice(0, -1)
  if (stem.length > 5 && stem.endsWith("ing")) stem = stem.slice(0, -3)
  else if (stem.length > 5 && stem.endsWith("ed")) stem = stem.slice(0, -2)
  if (stem.length > 4 && stem.endsWith("e")) stem = stem.slice(0, -1)
  return stem || token
}

export function resolveAnalyzer(
  config: SearchConfig,
  input?: string | AnalyzerConfig,
): ResolvedAnalyzerConfig {
  const name = typeof input === "string" ? input : input?.name ?? config.defaultAnalyzer
  const base = config.analyzers[name]
  if (!base && typeof input === "string") {
    throw new SearchError(SEARCH_ERRORS.INDEX_INVALID, {
      field: "analyzer",
      analyzer: name,
      available: Object.keys(config.analyzers),
    })
  }
  const patch = typeof input === "object" && input ? input : {}
  const merged = {...(base ?? config.analyzers[config.defaultAnalyzer] ?? {}), ...patch}
  const locale = String(merged.locale ?? "fr")
  const stopWords = Array.isArray(merged.stopWords)
    ? merged.stopWords
    : [...(config.stopWords[locale] ?? [])]
  return {
    name,
    locale,
    lowercase: merged.lowercase ?? config.tokenizer.lowercase,
    normalizeDiacritics: merged.normalizeDiacritics ?? config.tokenizer.normalizeDiacritics,
    tokenizer: merged.tokenizer ?? "unicode",
    stopWords,
    stemming: merged.stemming ?? config.stemming,
    minTokenLength: merged.minTokenLength ?? 2,
    prefix: merged.prefix ?? false,
  }
}

export function rawTokens(text: string, analyzer: ResolvedAnalyzerConfig): Token[] {
  if (!text) return []
  const spaced = analyzer.tokenizer === "whitespace"
    ? text.split(/\s+/)
    : text.match(/[\p{L}\p{N}]+/gu) ?? []
  return spaced.map((raw, position) => ({raw, position, term: raw}))
}

export function analyzeTokens(text: string, analyzer: ResolvedAnalyzerConfig): Token[] {
  if (!text) return []
  const stops = new Set(
    analyzer.stopWords.map(word => normalizeText(word, {
      lowercase: analyzer.lowercase,
      normalizeDiacritics: analyzer.normalizeDiacritics,
    })),
  )
  const tokens: Token[] = []
  let position = 0
  for (const token of rawTokens(text, analyzer)) {
    let value = normalizeText(token.raw, {
      lowercase: analyzer.lowercase,
      normalizeDiacritics: analyzer.normalizeDiacritics,
    }).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
    if (analyzer.tokenizer === "whitespace") {
      value = value.replace(/[^\p{L}\p{N}]+/gu, "")
    }
    if (!value || value.length < analyzer.minTokenLength) continue
    if (stops.has(value)) continue
    const term = analyzer.stemming ? stemToken(value) : value
    tokens.push({term, position: position++, raw: token.raw})
  }
  return tokens
}

export function analyzeTerms(text: string, analyzer: ResolvedAnalyzerConfig): string[] {
  return analyzeTokens(text, analyzer).map(token => token.term)
}

export function normalizePhrase(text: string, analyzer: ResolvedAnalyzerConfig): string {
  return analyzeTokens(text, analyzer).map(token => token.term).join(" ")
}

/** Deterministic bag-of-token hash embedding used for tests and local usage. */
export function hashEmbedding(text: string, dimensions = 16): number[] {
  const vector = new Array<number>(dimensions).fill(0)
  const tokens = normalizeText(text).match(/[\p{L}\p{N}]+/gu) ?? []
  if (!tokens.length) return vector
  for (const token of tokens) {
    const digest = crypto.createHash("sha256").update(token).digest()
    for (let index = 0; index < dimensions; index++) {
      const sign = digest[(index * 2) % digest.length] & 1 ? 1 : -1
      const weight = 0.1 + digest[(index * 2 + 1) % digest.length] / 255
      vector[index] += sign * weight
    }
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0))
  return norm === 0 ? vector : vector.map(value => value / norm)
}

export function createHashEmbeddingProvider(dimensions = 16): EmbeddingProvider {
  return {
    name: "hash",
    dimensions,
    embed(texts: string[]): number[][] {
      return texts.map(text => hashEmbedding(text, dimensions))
    },
  }
}

export function cosineSimilarity(left: number[], right: number[]): number {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length || left.length === 0) {
    throw new SearchError(SEARCH_ERRORS.EMBEDDINGS_MISSING, {
      left: Array.isArray(left) ? left.length : typeof left,
      right: Array.isArray(right) ? right.length : typeof right,
    })
  }
  let dot = 0
  let leftNorm = 0
  let rightNorm = 0
  for (let index = 0; index < left.length; index++) {
    const a = Number(left[index])
    const b = Number(right[index])
    if (!Number.isFinite(a) || !Number.isFinite(b)) {
      throw new SearchError(SEARCH_ERRORS.EMBEDDINGS_MISSING, {reason: "non-finite"})
    }
    dot += a * b
    leftNorm += a * a
    rightNorm += b * b
  }
  if (leftNorm === 0 || rightNorm === 0) return 0
  return Math.max(-1, Math.min(1, dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm))))
}

export function documentEmbeddingText(fields: Record<string, unknown>, indexFields: FieldDefinition[]): string {
  const searchable = indexFields.filter(field => field.searchable && !field.masked && field.type !== "vector")
  const selected = searchable.length ? searchable : indexFields.filter(field => field.type === "text" || field.type === "keyword")
  return selected
    .map(field => fields[field.name])
    .filter(value => typeof value === "string" || typeof value === "number")
    .map(value => String(value))
    .join(" ")
}
