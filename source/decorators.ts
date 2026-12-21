import "reflect-metadata"
import type {FieldType} from "./types.ts"

const INDEXED = Symbol.for("@raiton/search:indexed-fields")
const SEARCHABLE = Symbol.for("@raiton/search:searchable-fields")
const FACETABLE = Symbol.for("@raiton/search:facetable-fields")
const FILTERABLE = Symbol.for("@raiton/search:filterable-fields")

export interface IndexedOptions {
  index?: string
  type?: FieldType
  filterable?: boolean
  facetable?: boolean
  masked?: boolean
  weight?: number
  required?: boolean
}

export interface IndexedMetadata extends IndexedOptions {
  property: string
}

/** Declare a property as an indexed field. Metadata only. */
export function Indexed(options: IndexedOptions = {}): PropertyDecorator {
  return (target: object, propertyKey: string | symbol) => {
    if (typeof propertyKey !== "string") return
    const fields = indexedFields(target.constructor)
    fields[propertyKey] = {...options, property: propertyKey}
    Reflect.defineMetadata(INDEXED, fields, target.constructor)
  }
}

export function indexedFields(target: Function): Record<string, IndexedMetadata> {
  return {...(Reflect.getMetadata(INDEXED, target) ?? {})}
}

export interface SearchableOptions {
  weight?: number
  analyzer?: string
}

export interface SearchableMetadata extends SearchableOptions {
  property: string
}

/** Declare a property as searchable in the full-text index. */
export function Searchable(options: SearchableOptions = {}): PropertyDecorator {
  return (target: object, propertyKey: string | symbol) => {
    if (typeof propertyKey !== "string") return
    const fields = searchableFields(target.constructor)
    fields[propertyKey] = {...options, property: propertyKey}
    Reflect.defineMetadata(SEARCHABLE, fields, target.constructor)
  }
}

export function searchableFields(target: Function): Record<string, SearchableMetadata> {
  return {...(Reflect.getMetadata(SEARCHABLE, target) ?? {})}
}

export interface FacetableOptions {
  maxValues?: number
}

export interface FacetableMetadata extends FacetableOptions {
  property: string
}

/** Declare a property as facetable (terms and counts). */
export function Facetable(options: FacetableOptions = {}): PropertyDecorator {
  return (target: object, propertyKey: string | symbol) => {
    if (typeof propertyKey !== "string") return
    const fields = facetableFields(target.constructor)
    fields[propertyKey] = {...options, property: propertyKey}
    Reflect.defineMetadata(FACETABLE, fields, target.constructor)
  }
}

export function facetableFields(target: Function): Record<string, FacetableMetadata> {
  return {...(Reflect.getMetadata(FACETABLE, target) ?? {})}
}

/** Declare a property as filterable (eq/in/range/boolean). */
export function Filterable(): PropertyDecorator {
  return (target: object, propertyKey: string | symbol) => {
    if (typeof propertyKey !== "string") return
    const fields = filterableFields(target.constructor)
    fields[propertyKey] = {property: propertyKey}
    Reflect.defineMetadata(FILTERABLE, fields, target.constructor)
  }
}

export function filterableFields(target: Function): Record<string, {property: string}> {
  return {...(Reflect.getMetadata(FILTERABLE, target) ?? {})}
}
