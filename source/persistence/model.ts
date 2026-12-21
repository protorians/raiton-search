/**
 * Canonical persistence model of @raiton/search.
 *
 * The core never imports an ORM. Generated adapters map these entities to the
 * host project's database through the SearchAdapter contract.
 */
import type {CapabilityId} from "../types.ts"

export const MODEL_VERSION = 1
export const GENERATOR_VERSION = "0.1.0-beta.1"

export type ColumnType = "uuid" | "text" | "integer" | "real" | "json" | "timestamp" | "boolean"

export interface ColumnDefinition {
  name: string
  type: ColumnType
  nullable?: boolean
  primary?: boolean
  indexed?: boolean
  unique?: boolean
}

export interface EntityDefinition {
  entity: string
  table: string
  capability: CapabilityId
  description: string
  columns: ColumnDefinition[]
  indexes?: string[][]
  dependencies?: string[]
}

const base: ColumnDefinition[] = [
  {name: "id", type: "uuid", primary: true},
  {name: "created_at", type: "timestamp"},
  {name: "updated_at", type: "timestamp"},
]

const tenant: ColumnDefinition = {name: "tenant_id", type: "text", nullable: true, indexed: true}

export const CANONICAL_ENTITIES: EntityDefinition[] = [
  {
    entity: "Index",
    table: "indices",
    capability: "full-text",
    description: "Index nommé, schéma, analyse, permissions, version et statut d'activation.",
    columns: [
      ...base,
      tenant,
      {name: "name", type: "text", indexed: true},
      {name: "version", type: "integer"},
      {name: "status", type: "text", indexed: true},
      {name: "active", type: "boolean", indexed: true},
      {name: "fields", type: "json"},
      {name: "analyzer", type: "text"},
      {name: "analyzer_config", type: "json"},
      {name: "description", type: "text", nullable: true},
      {name: "last_reindexed_at", type: "timestamp", nullable: true},
    ],
    indexes: [["tenant_id", "name", "version"], ["tenant_id", "active"]],
  },
  {
    entity: "Field",
    table: "fields",
    capability: "full-text",
    description: "Champ indexé : type, recherche, filtre, facette, masquage, poids et ACL.",
    columns: [
      ...base,
      tenant,
      {name: "index_id", type: "uuid", indexed: true},
      {name: "name", type: "text", indexed: true},
      {name: "type", type: "text"},
      {name: "searchable", type: "boolean"},
      {name: "filterable", type: "boolean"},
      {name: "facetable", type: "boolean"},
      {name: "weight", type: "real"},
      {name: "required", type: "boolean"},
      {name: "masked", type: "boolean"},
      {name: "blind_index", type: "boolean"},
      {name: "acl", type: "boolean"},
      {name: "vector_dimensions", type: "integer", nullable: true},
      {name: "analyzer", type: "text", nullable: true},
      {name: "position", type: "integer"},
    ],
    indexes: [["index_id", "name"]],
    dependencies: ["Index"],
  },
  {
    entity: "Document",
    table: "documents",
    capability: "full-text",
    description: "Document indexé, champs, propriétaire, organisation, ACL et version.",
    columns: [
      ...base,
      tenant,
      {name: "index_id", type: "uuid", indexed: true},
      {name: "index_name", type: "text", indexed: true},
      {name: "index_version", type: "integer"},
      {name: "document_id", type: "text", indexed: true},
      {name: "fields", type: "json"},
      {name: "owner_id", type: "text", nullable: true, indexed: true},
      {name: "organization_id", type: "text", nullable: true, indexed: true},
      {name: "acl", type: "json"},
      {name: "version", type: "integer"},
      {name: "checksum", type: "text"},
      {name: "blind_indexes", type: "json"},
    ],
    indexes: [["index_id", "document_id", "tenant_id"], ["tenant_id", "document_id"]],
    dependencies: ["Index"],
  },
  {
    entity: "QueryLog",
    table: "query_logs",
    capability: "full-text",
    description: "Trace de requête : index, mode, filtres, totaux et latence.",
    columns: [
      ...base,
      tenant,
      {name: "index_name", type: "text", indexed: true},
      {name: "mode", type: "text"},
      {name: "query_hash", type: "text"},
      {name: "filters_count", type: "integer"},
      {name: "facets", type: "json", nullable: true},
      {name: "result_count", type: "integer"},
      {name: "total", type: "integer"},
      {name: "took_ms", type: "real"},
      {name: "actor_id", type: "text", nullable: true},
      {name: "correlation_id", type: "text", nullable: true},
    ],
  },
  {
    entity: "Audit",
    table: "audit",
    capability: "foundation",
    description: "Journal append-only des actions sensibles du module.",
    columns: [
      ...base,
      tenant,
      {name: "action", type: "text", indexed: true},
      {name: "actor_id", type: "text", nullable: true, indexed: true},
      {name: "correlation_id", type: "text", nullable: true},
      {name: "resource", type: "text"},
      {name: "resource_id", type: "text", nullable: true, indexed: true},
      {name: "decision", type: "text"},
      {name: "detail", type: "json", nullable: true},
      {name: "at", type: "timestamp", indexed: true},
    ],
  },
  {
    entity: "FacetConfig",
    table: "facet_configs",
    capability: "facets",
    description: "Configuration de facettes : champ, plages numériques et cardinalité.",
    columns: [
      ...base,
      tenant,
      {name: "index_id", type: "uuid", indexed: true},
      {name: "field", type: "text", indexed: true},
      {name: "ranges", type: "json", nullable: true},
      {name: "max_values", type: "integer"},
    ],
    indexes: [["index_id", "field"]],
    dependencies: ["Index"],
  },
  {
    entity: "SynonymSet",
    table: "synonyms",
    capability: "synonyms",
    description: "Ensemble de synonymes par index et locale, avec statut.",
    columns: [
      ...base,
      tenant,
      {name: "index_name", type: "text", indexed: true},
      {name: "locale", type: "text", indexed: true},
      {name: "groups", type: "json"},
      {name: "status", type: "text", indexed: true},
    ],
    indexes: [["tenant_id", "index_name", "locale"]],
  },
  {
    entity: "RankingProfile",
    table: "ranking_profiles",
    capability: "full-text",
    description: "Profil de classement : pondérations de champs, boosts et phrase.",
    columns: [
      ...base,
      tenant,
      {name: "name", type: "text", indexed: true},
      {name: "index_name", type: "text", nullable: true, indexed: true},
      {name: "field_weights", type: "json"},
      {name: "boost_rules", type: "json"},
      {name: "phrase_boost", type: "real"},
      {name: "text_weight", type: "real", nullable: true},
      {name: "vector_weight", type: "real", nullable: true},
    ],
    indexes: [["tenant_id", "name"]],
  },
  {
    entity: "ReindexJob",
    table: "reindex_jobs",
    capability: "reindex",
    description: "Réindexation complète ou incrémentale : source, cible, curseur, statut et bascule.",
    columns: [
      ...base,
      tenant,
      {name: "index_name", type: "text", indexed: true},
      {name: "mode", type: "text"},
      {name: "status", type: "text", indexed: true},
      {name: "source_index_id", type: "uuid", indexed: true},
      {name: "target_index_id", type: "uuid", indexed: true},
      {name: "source_version", type: "integer"},
      {name: "target_version", type: "integer"},
      {name: "cursor", type: "text", nullable: true},
      {name: "since", type: "timestamp", nullable: true},
      {name: "total", type: "integer"},
      {name: "processed", type: "integer"},
      {name: "batch_size", type: "integer"},
      {name: "error", type: "json", nullable: true},
      {name: "started_at", type: "timestamp", nullable: true},
      {name: "completed_at", type: "timestamp", nullable: true},
      {name: "switched_at", type: "timestamp", nullable: true},
    ],
    indexes: [["tenant_id", "index_name", "status"]],
    dependencies: ["Index"],
  },
]

export function entityForCapabilities(capabilities: readonly string[]): EntityDefinition[] {
  const set = new Set(capabilities)
  return CANONICAL_ENTITIES.filter(entity => set.has(entity.capability))
}
