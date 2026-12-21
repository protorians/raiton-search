import type {SearchActor, SearchDocumentRecord} from "../types.ts"

export function actorPrincipals(actor: SearchActor = {}): string[] {
  const values = new Set<string>()
  if (actor.actorId) values.add(String(actor.actorId))
  for (const value of actor.roles ?? []) if (value) values.add(String(value))
  for (const value of actor.principals ?? []) if (value) values.add(String(value))
  return [...values]
}

/**
 * Fail-closed document authorization:
 * - ACL `"*"` makes the document public inside its tenant;
 * - otherwise the actor must own at least one ACL principal/role;
 * - a document scoped to an organization is only visible inside that
 *   organization or to its owner.
 */
export function canAccessDocument(document: SearchDocumentRecord, actor: SearchActor = {}): boolean {
  const acl = Array.isArray(document.acl) ? document.acl : []
  const isPublic = acl.includes("*")
  if (!isPublic) {
    const principals = actorPrincipals(actor)
    if (principals.length === 0) return false
    if (!acl.some(entry => principals.includes(entry))) return false
  }
  if (document.organizationId) {
    const owner = Boolean(actor.actorId && document.ownerId && actor.actorId === document.ownerId)
    if (!owner && actor.organizationId !== document.organizationId) return false
  }
  return true
}
