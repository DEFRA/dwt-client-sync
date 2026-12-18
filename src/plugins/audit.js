import { getTraceId } from '@defra/hapi-tracing'

import { config } from '#/config.js'
import { actorOf } from '#/common/helpers/audit-actor.js'
import { createLogger } from '#/common/helpers/logging/logger.js'
import { buildAuditEvent } from '#/domain/audit-event.js'
import { recordAuditEvent } from '#/services/audit-events.js'

const logger = createLogger()

/**
 * What a handler records about its action, in request.app.audit. Set as soon
 * as the handler knows which client it's acting on, and updated as it learns
 * more, so the event says as much as it can whatever the outcome.
 * @typedef {object} AuditRecord
 * @property {string} action - One of AuditAction
 * @property {import('#/domain/audit-event.js').AuditTarget} target - The client
 * @property {import('#/domain/audit-event.js').AuditDetails} [details] - The
 * state it changed
 */

/**
 * Starts the audit record for a handler's action. The handler fills in the
 * record it returns as it learns more.
 * @param {import('@hapi/hapi').Request} request - The request
 * @param {string} action - One of AuditAction
 * @param {Partial<import('#/domain/audit-event.js').AuditTarget>} target - The
 * client, as far as it's known
 * @returns {Required<AuditRecord>} The record
 */
export function startAudit(request, action, target) {
  const record = {
    action,
    target: { id: null, name: null, ...target },
    details: { previous: {} }
  }

  request.app ??= {}
  request.app.audit = record

  return record
}

/**
 * Whether the action happened, from the handler's response: as the 502's
 * outcome when it says, success for any other response, failure when a 4xx
 * says nothing changed, and unknown for an unexpected error, which may have
 * come after CDP acted.
 * @param {import('@hapi/hapi').ResponseObject | import('@hapi/boom').Boom} response
 * - The handler's response
 * @returns {import('#/domain/audit-event.js').AuditOutcome} The outcome
 */
export function outcomeOf(response) {
  if (!response.isBoom) {
    return 'success'
  }

  const { statusCode, payload } = response.output

  if (payload.outcome) {
    return payload.outcome
  }

  return statusCode >= 500 ? 'unknown' : 'failure'
}

/**
 * @param {import('@hapi/hapi').Request} request - The request
 * @param {AuditRecord} record - What the handler recorded
 * @returns {object} The event to store
 */
function eventFor(request, record) {
  const { response } = request
  const outcome = outcomeOf(response)
  const { actor, userAgent } = actorOf(request)
  const { previous, new: after } = record.details

  return buildAuditEvent({
    ...record,
    // Nothing changed on a failure, so the state after is the state before,
    // as the design asks. Equal counts confirm no secret was added
    details: {
      previous,
      new:
        outcome === 'failure' && Object.keys(after ?? {}).length === 0
          ? previous
          : after
    },
    outcome,
    // The handler's own message, which never holds a secret
    reason: response.isBoom ? response.output.payload.message : undefined,
    actor,
    context: {
      serviceName: config.get('serviceName'),
      environment: config.get('cdpEnvironment'),
      serviceVersion: config.get('serviceVersion'),
      userAgent,
      traceId: getTraceId()
    }
  })
}

/**
 * Records an audit event for each request whose handler set
 * request.app.audit, once its response is known. The write happens after the
 * action, as DWTSPI-540 says, and never changes the response.
 */
export const audit = {
  plugin: {
    name: 'audit',
    dependencies: ['mongodb'],
    /**
     * @param {import('@hapi/hapi').Server} server - The server
     * @returns {void}
     */
    register(server) {
      server.ext('onPreResponse', async (request, h) => {
        /** @type {AuditRecord | undefined} */
        const record = request.app.audit

        if (!record) {
          return h.continue
        }

        // Nothing here may change the response: the action has happened
        try {
          await recordAuditEvent(request.db, eventFor(request, record))
        } catch (err) {
          logger.error(
            `Failed to record audit event (${record.action}, client ${record.target?.id}): ${err.message}`
          )
        }

        return h.continue
      })
    }
  }
}
