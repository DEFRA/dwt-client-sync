import { randomUUID } from 'node:crypto'

/**
 * The audit event model, as designed in DWTSPI-534: "Audit Event structure"
 * on Confluence (https://eaflood.atlassian.net/wiki/spaces/SP2/pages/6653707383).
 * Events are append-only: nothing edits or deletes one once it's written.
 * Never put a secret value in one, only a count or a secret's id.
 * @typedef {'success' | 'failure' | 'unknown'} AuditOutcome - As ECS's
 * event.outcome. unknown means the action may have happened
 * @typedef {object} AuditActor - Who acted
 * @property {'service_team_user' | 'software_provider' | 'system'} type - What
 * kind of thing acted, which says how to read id
 * @property {string} id - Entra username, provider contact id or service name
 * @property {string} name - Display name at the time
 * @property {string | null} role - Role at the time, if they have one
 * @typedef {object} AuditTarget - The software provider acted on
 * @property {string | null} id - Its client id. Null when a create's outcome
 * isn't known, as there's no client to name
 * @property {string | null} name - Its client name at the time, when known
 * @typedef {object} AuditDetails - The state the action changed
 * @property {object} previous - Before the action
 * @property {object} [new] - After it, when it's known
 * @typedef {object} AuditContext - Where the event was recorded
 * @property {string} serviceName - CDP name of the service writing it
 * @property {string} environment - The environment it's recorded in
 * @property {string | null} serviceVersion - That service's version
 * @property {string | null} userAgent - The user's browser, if known
 * @property {string | null} traceId - Links it to its log lines
 */

/** The version of the event structure that events are written with */
export const AUDIT_EVENT_VERSION = 1

/** The actions recorded, as noun.verb */
export const AuditAction = Object.freeze({
  CREATED: 'credential.created',
  DELETED: 'credential.deleted',
  SECRET_ADDED: 'credential.secret_added',
  SECRET_REMOVED: 'credential.secret_removed',
  SECRET_REPLACED: 'credential.secret_replaced',
  VIEWED: 'credential.viewed',
  SECRET_VIEWED: 'credential.secret_viewed'
})

/**
 * Builds an audit event, as stored. Today the target is always a software
 * provider's credential, so the scope and target name the same client.
 * @param {object} options
 * @param {string} options.action - One of AuditAction
 * @param {AuditOutcome} options.outcome - Whether the action happened
 * @param {string} [options.reason] - Why, when it failed or isn't known
 * @param {AuditTarget} options.target - The software provider acted on
 * @param {AuditActor} options.actor - Who acted
 * @param {AuditContext} options.context - Where it was recorded
 * @param {AuditDetails} [options.details] - The state it changed
 * @param {Date} [options.occurredAt] - When it happened. Now by default
 * @returns {object} The event, as stored
 */
export function buildAuditEvent({
  action,
  outcome,
  reason,
  target,
  actor,
  context,
  details = { previous: {} },
  occurredAt = new Date()
}) {
  const client = { id: target.id ?? null, name: target.name ?? null }

  return {
    event_id: randomUUID(),
    version: AUDIT_EVENT_VERSION,
    // A Date, so events sort by it and a retention TTL index can use it
    occurred_at: occurredAt,
    action,
    outcome,
    ...(outcome !== 'success' && reason && { reason }),
    scope: { software_provider: client },
    actor,
    target: { type: 'credential', ...client },
    context: {
      service_name: context.serviceName,
      environment: context.environment,
      service_version: context.serviceVersion ?? null,
      // CDP doesn't pass the user's IP through
      ip_address: null,
      user_agent: context.userAgent ?? null,
      trace_id: context.traceId ?? null
    },
    details: { previous: details.previous ?? {}, new: details.new ?? {} }
  }
}
