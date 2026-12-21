import crypto from "node:crypto"
import type {AuditDecision, AuditFilter, SearchAudit, SearchOperationContext} from "../types.ts"
import {SEARCH_EVENTS, sanitizeSecrets} from "../events.ts"
import type {SearchKernel} from "../kernel.ts"

/** Append-only audit trail for sensitive search actions. */
export class AuditService {
  constructor(private readonly kernel: SearchKernel) {}

  async record(input: {
    action: string
    resource: string
    resourceId?: string | null
    decision: AuditDecision
    detail?: Record<string, unknown>
    tenantId?: string | null
  }, ctx: SearchOperationContext = {}): Promise<SearchAudit> {
    const at = this.kernel.iso()
    const tenantId = input.tenantId !== undefined
      ? input.tenantId
      : this.kernel.tenantOfOptional(ctx)
    let detail = input.detail ? sanitizeSecrets(input.detail) as Record<string, unknown> : undefined
    const vault = this.kernel.hooks.vault
    if (vault?.sign) {
      try {
        const signature = await vault.sign({
          resource: input.resource,
          resourceId: input.resourceId ?? undefined,
          payload: {action: input.action, decision: input.decision, actorId: ctx.actorId ?? null, tenantId},
          tenantId,
        })
        if (typeof signature === "string" && signature.length) {
          detail = {...(detail ?? {}), signature}
        }
      } catch {
        // A failing signer must not break the action; the audit stays unsigned.
      }
    }
    const payload = {
      action: input.action,
      actorId: ctx.actorId ?? null,
      correlationId: ctx.correlationId ?? ctx.requestId ?? null,
      resource: input.resource,
      resourceId: input.resourceId ?? null,
      decision: input.decision,
      detail,
      at,
      tenantId,
      createdAt: at,
      updatedAt: at,
    }
    const entry = this.kernel.config.audit.enabled
      ? await this.kernel.adapter.audit.create({...payload, id: crypto.randomUUID()})
      : {id: crypto.randomUUID(), ...payload}
    await this.kernel.emit(SEARCH_EVENTS.AuditRecorded, {
      auditId: entry.id,
      resource: entry.resource,
      resourceId: entry.resourceId ?? "",
      action: entry.action,
      decision: entry.decision,
    }, ctx)
    if (this.kernel.hooks.compliance?.evidence) {
      try {
        await this.kernel.hooks.compliance.evidence({
          resourceType: entry.resource,
          resourceId: entry.resourceId ?? null,
          action: entry.action,
          decision: entry.decision,
          actorId: entry.actorId ?? null,
          tenantId: entry.tenantId ?? null,
          correlationId: entry.correlationId ?? null,
          metadata: entry.detail,
        })
      } catch {
        // Compliance hook outages are observable by the host.
      }
    }
    return entry
  }

  async list(filter: AuditFilter = {}): Promise<SearchAudit[]> {
    const tenantId = filter.tenantId !== undefined ? filter.tenantId : null
    const entries = await this.kernel.adapter.audit.findMany()
    return entries
      .filter(entry => {
        if (tenantId !== null && entry.tenantId !== tenantId) return false
        if (filter.action && entry.action !== filter.action) return false
        if (filter.actorId && entry.actorId !== filter.actorId) return false
        if (filter.resource && entry.resource !== filter.resource) return false
        return true
      })
      .sort((left, right) => left.at.localeCompare(right.at) || left.id.localeCompare(right.id))
      .slice(0, filter.limit && filter.limit > 0 ? filter.limit : undefined)
  }
}
