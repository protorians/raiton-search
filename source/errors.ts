/**
 * Stable public error catalogue.
 *
 * Codes never reveal whether a record or tenant exists, and are safe to expose
 * to API clients. Messages are French by default.
 */
export interface SearchErrorDefinition {
  code: string
  status: number
  message: string
  docsUrl?: string
}

const DOCS = "https://github.com/protorians/raiton-search/blob/main/docs/errors.md"

function define(code: string, status: number, message: string): SearchErrorDefinition {
  return {code, status, message, docsUrl: `${DOCS}#${code.toLowerCase()}`}
}

export const SEARCH_ERRORS = {
  CONFIG_INVALID: define("SEARCH_CONFIG_INVALID", 500, "La configuration de recherche est invalide."),
  CONTRACT_INCOMPATIBLE: define("SEARCH_CONTRACT_INCOMPATIBLE", 500, "Le contrat du module est incompatible avec cette version du runtime."),
  CAPABILITY_UNKNOWN: define("SEARCH_CAPABILITY_UNKNOWN", 500, "La capacité demandée est inconnue."),
  CAPABILITY_DEPENDENCY: define("SEARCH_CAPABILITY_DEPENDENCY", 500, "Une dépendance de capacité est manquante."),
  CAPABILITY_DISABLED: define("SEARCH_CAPABILITY_DISABLED", 403, "Cette capacité de recherche est désactivée."),
  SECRET_MISSING: define("SEARCH_SECRET_MISSING", 500, "Un secret requis est absent de l'environnement."),
  ADAPTER_MISSING: define("SEARCH_ADAPTER_MISSING", 500, "Aucun adaptateur de recherche n'est configuré."),
  ADAPTER_INCOMPLETE: define("SEARCH_ADAPTER_INCOMPLETE", 500, "L'adaptateur de recherche est incomplet."),
  TENANT_REQUIRED: define("SEARCH_TENANT_REQUIRED", 403, "Un tenant est requis pour cette opération."),
  TENANT_FORBIDDEN: define("SEARCH_TENANT_FORBIDDEN", 403, "Accès refusé."),
  PERMISSION_DENIED: define("SEARCH_PERMISSION_DENIED", 403, "Permission refusée."),
  INDEX_NOT_FOUND: define("SEARCH_INDEX_NOT_FOUND", 404, "Index introuvable."),
  INDEX_EXISTS: define("SEARCH_INDEX_EXISTS", 409, "Un index actif existe déjà pour ce nom."),
  INDEX_INVALID: define("SEARCH_INDEX_INVALID", 422, "La définition de l'index est invalide."),
  DOCUMENT_NOT_FOUND: define("SEARCH_DOCUMENT_NOT_FOUND", 404, "Document introuvable."),
  DOCUMENT_INVALID: define("SEARCH_DOCUMENT_INVALID", 422, "Le document ne respecte pas le schéma de l'index."),
  QUERY_INVALID: define("SEARCH_QUERY_INVALID", 422, "La requête de recherche est invalide."),
  QUERY_EMPTY: define("SEARCH_QUERY_EMPTY", 422, "La requête est vide ; activez browse pour parcourir l'index."),
  QUERY_TOO_LONG: define("SEARCH_QUERY_TOO_LONG", 422, "La requête dépasse la longueur maximale autorisée."),
  SYNONYM_INVALID: define("SEARCH_SYNONYM_INVALID", 422, "L'ensemble de synonymes est invalide."),
  SYNONYM_NOT_FOUND: define("SEARCH_SYNONYM_NOT_FOUND", 404, "Ensemble de synonymes introuvable."),
  RANKING_PROFILE_INVALID: define("SEARCH_RANKING_PROFILE_INVALID", 422, "Le profil de classement est invalide."),
  RANKING_PROFILE_NOT_FOUND: define("SEARCH_RANKING_PROFILE_NOT_FOUND", 404, "Profil de classement introuvable."),
  REINDEX_NOT_FOUND: define("SEARCH_REINDEX_NOT_FOUND", 404, "Tâche de réindexation introuvable."),
  REINDEX_CONFLICT: define("SEARCH_REINDEX_CONFLICT", 409, "Une réindexation est déjà en cours pour cet index."),
  REINDEX_FAILED: define("SEARCH_REINDEX_FAILED", 409, "La réindexation a échoué ; l'index actif reste servi."),
  REINDEX_NOT_READY: define("SEARCH_REINDEX_NOT_READY", 409, "La réindexation n'est pas terminée et ne peut pas être basculée."),
  EMBEDDINGS_MISSING: define("SEARCH_EMBEDDINGS_MISSING", 422, "Les embeddings requis sont absents ou invalides."),
  QUOTA_EXCEEDED: define("SEARCH_QUOTA_EXCEEDED", 429, "Le quota de recherche est dépassé."),
  VALIDATION_FAILED: define("SEARCH_VALIDATION_FAILED", 422, "La requête est invalide."),
  IDEMPOTENCY_CONFLICT: define("SEARCH_IDEMPOTENCY_CONFLICT", 409, "Cette opération est en conflit avec un état existant."),
  NOT_IMPLEMENTED: define("SEARCH_NOT_IMPLEMENTED", 501, "Cette opération n'est pas encore implémentée."),
} as const

export type SearchErrorCode = (typeof SEARCH_ERRORS)[keyof typeof SEARCH_ERRORS]["code"]

export interface SearchErrorDetails {
  [key: string]: unknown
}

export class SearchError extends Error {
  public readonly code: string
  public readonly status: number
  public readonly details: SearchErrorDetails
  public readonly docsUrl: string

  constructor(
    definition: SearchErrorDefinition | string,
    details: SearchErrorDetails = {},
    message?: string,
  ) {
    const resolved = typeof definition === "string"
      ? Object.values(SEARCH_ERRORS).find(error => error.code === definition) ?? SEARCH_ERRORS.NOT_IMPLEMENTED
      : definition
    const hint = details.hint ? ` ${String(details.hint)}` : ""
    super(`${message ?? resolved.message}${hint}`)
    this.name = "SearchError"
    this.code = resolved.code
    this.status = resolved.status
    this.details = details
    this.docsUrl = resolved.docsUrl ?? DOCS
  }

  toJSON(): Record<string, unknown> {
    return {
      error: true,
      name: this.name,
      code: this.code,
      status: this.status,
      message: this.message,
      ...(Object.keys(this.details).length ? {details: this.details} : {}),
      docsUrl: this.docsUrl,
    }
  }
}

export function isSearchError(error: unknown): error is SearchError {
  return error instanceof SearchError
    || Boolean(error && typeof error === "object" && (error as any).name === "SearchError" && typeof (error as any).code === "string")
}

export function toSearchError(error: unknown): SearchError {
  if (isSearchError(error)) return error
  const message = error instanceof Error ? error.message : String(error)
  return new SearchError(SEARCH_ERRORS.CONFIG_INVALID, {message})
}

export function searchErrorFor(code: string): SearchErrorDefinition {
  return Object.values(SEARCH_ERRORS).find(error => error.code === code) ?? SEARCH_ERRORS.NOT_IMPLEMENTED
}
