import Boom from '@hapi/boom'

import { config } from '#/config.js'
import { actorOf } from '#/common/helpers/audit-actor.js'
import { getTraceId } from '#/common/helpers/defra-modules.js'
import { createLogger } from '#/common/helpers/logging/logger.js'
import { buildAuditEvent } from '#/domain/audit-event.js'
import { recordAuditEvent } from '#/services/audit-events.js'
import { errorMessageOrStringify } from '../../common/helpers/validation.js'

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
 * @property {boolean} [cdpAsked] - Whether CDP has been asked to act. Until
 * it has, an unexpected error means nothing changed
 * @typedef {{ audit?: AuditRecord }} AuditAppState
 */

/**
 * Attaches an audit record for a handler's action to the request, for
 * audited() to store once the handler has its response. Records nothing by
 * itself. The handler fills in the record it returns as it learns more.
 * @param {import('@hapi/hapi').Request} request - The request
 * @param {string} action - One of AuditAction
 * @param {Partial<import('#/domain/audit-event.js').AuditTarget>} target - The
 * client, as far as it's known
 * @returns {Required<AuditRecord>} The record
 */
export function attachAuditRecord(request, action, target) {
  const record = {
    action,
    target: { id: null, name: null, ...target },
    details: { previous: {} },
    cdpAsked: false
  }

  request.app ??= {}
  const app = /** @type {AuditAppState} */ (request.app)
  app.audit = record

  return record
}

/**
 * Whether the action happened, from the handler's response: as the 502's
 * outcome when it says, success for any other response, and failure when a
 * 4xx says nothing changed. An unexpected error is unknown once CDP has been
 * asked, as CDP may have acted, and a failure before then.
 * @param {import('@hapi/hapi').ResponseObject | import('@hapi/boom').Boom} response
 * - The handler's response
 * @param {AuditRecord} record - What the handler recorded
 * @returns {import('#/domain/audit-event.js').AuditOutcome} The outcome
 */
export function outcomeOf(response, record) {
  if (!Boom.isBoom(response)) {
    return 'success'
  }

  const { payload } = response.output

  if (payload.outcome) {
    return /** @type {import('#/domain/audit-event.js').AuditOutcome} */ (
      payload.outcome
    )
  }

  // isServer: a 5xx
  return response.isServer && record.cdpAsked ? 'unknown' : 'failure'
}

/**
 * @param {import('@hapi/hapi').Request} request - The request
 * @param {AuditRecord} record - What the handler recorded
 * @param {import('@hapi/hapi').ResponseObject | import('@hapi/boom').Boom} response
 * - The handler's response
 * @returns {object} The event to store
 */
function eventFor(request, record, response) {
  const outcome = outcomeOf(response, record)
  const { actor, userAgent } = actorOf(request)
  const { action, target, details } = record
  const { previous, new: after } = details ?? { previous: {} }

  return buildAuditEvent({
    action,
    target,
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
    reason: Boom.isBoom(response) ? response.output.payload.message : undefined,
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
 * Wraps a handler so it records an audit event once it has its response, if
 * it set request.app.audit. Recorded in the handler, not in a request
 * extension, as hapi skips those when the caller has gone, and a caller
 * giving up on a slow CDP call is when an action's outcome most needs
 * recording. The write happens after the action, as DWTSPI-540 says. The
 * response waits for it, but never changes because of it.
 * @param {import('#/types.js').AppHandler} handler - The handler
 * @returns {import('#/types.js').AppHandler} The handler, recording
 * its action
 */
export function audited(handler) {
  /**
   * @param {import('#/types.js').AppRequest} request - The request
   * @param {import('@hapi/hapi').ResponseToolkit} h - The response toolkit
   * @returns {Promise<import('@hapi/hapi').ResponseObject | import('@hapi/boom').Boom>} The handler's response
   */
  async function auditedHandler(request, h) {
    /** @type {import('@hapi/hapi').ResponseObject | import('@hapi/boom').Boom | undefined} */
    let response

    try {
      response =
        /** @type {import('@hapi/hapi').ResponseObject | import('@hapi/boom').Boom} */ (
          await handler(request, h)
        )
      return response
    } catch (err) {
      response = Boom.isBoom(err) ? err : Boom.internal()
      throw err
    } finally {
      if (response) {
        await recordAudit(request, response)
      }
    }
  }

  return auditedHandler
}

/**
 * @param {import('#/types.js').AppRequest} request - The request
 * @param {import('@hapi/hapi').ResponseObject | import('@hapi/boom').Boom} response
 * - The handler's response
 * @returns {Promise<void>}
 */
async function recordAudit(request, response) {
  /** @type {AuditRecord | undefined} */
  const record = /** @type {AuditAppState} */ (request.app).audit

  if (!record) {
    return
  }

  let event

  // The action has happened, so a failure here is only logged, with the
  // whole event, which never holds a secret, so it's still on record
  try {
    event = eventFor(request, record, response)
    await recordAuditEvent(request.db, event)
  } catch (err) {
    logger.error(
      `Failed to store audit event: ${errorMessageOrStringify(err)}. The event: ${JSON.stringify(event ?? record)}`
    )
  }
}
