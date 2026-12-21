import fs from "node:fs"
import path from "node:path"
import {SEARCH_ERRORS, SearchError} from "../errors.ts"

export function boolean(value: unknown, fallback = false): boolean {
  if (value === undefined || value === null) return fallback
  if (typeof value === "boolean") return value
  return String(value) === "true" || String(value) === "1"
}

export function list(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(String).flatMap(item => item.split(",")).map(item => item.trim()).filter(Boolean)
  }
  if (typeof value === "string") return value.split(",").map(item => item.trim()).filter(Boolean)
  return []
}

export function readJsonInput(workdir: string, value: unknown, field: string): unknown {
  if (value === undefined || value === null || value === "") return undefined
  if (typeof value !== "string") return value
  const candidate = path.isAbsolute(value) ? value : path.resolve(workdir, value)
  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    try {
      return JSON.parse(fs.readFileSync(candidate, "utf-8"))
    } catch (error: any) {
      throw new SearchError(SEARCH_ERRORS.VALIDATION_FAILED, {
        field,
        file: value,
        message: error?.message ?? String(error),
      })
    }
  }
  try {
    return JSON.parse(value)
  } catch {
    throw new SearchError(SEARCH_ERRORS.VALIDATION_FAILED, {
      field,
      reason: "JSON invalide ou fichier introuvable.",
    })
  }
}

export function readJsonDocument(workdir: string, value: unknown, field: string): unknown {
  if (value === undefined || value === null || value === "") return undefined
  if (typeof value !== "string") return value
  const candidate = path.isAbsolute(value) ? value : path.resolve(workdir, value)
  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    try {
      return JSON.parse(fs.readFileSync(candidate, "utf-8"))
    } catch (error: any) {
      throw new SearchError(SEARCH_ERRORS.VALIDATION_FAILED, {
        field,
        file: value,
        message: error?.message ?? String(error),
      })
    }
  }
  const trimmed = value.trim()
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.parse(trimmed)
    } catch {
      // Treat as a plain string identifier when it is not JSON.
    }
  }
  return value
}
