import Boom from '@hapi/boom'

import { actorOf } from '#/common/helpers/audit-actor.js'
import { createLogger } from '#/common/helpers/logging/logger.js'
import { AuditAction } from '#/domain/audit-event.js'
import { attachAuditRecord } from '#/routes/handlers/audit.js'
import { clientNotFound } from '#/routes/handlers/common.js'
import { findClient } from '#/services/clients.js'

const logger = createLogger()

const NO_CONTENT = 204

// Cognito's secret ids are short; this only stops anything absurd being stored
const MAX_SECRET_ID_LENGTH = 128

/**
 * @param {import('@hapi/hapi').Request} request - A secret view
 * @returns {string | null} The secretId the admin UI sent, or null when it
 * sent none, or one that can't be a secret's id, which is logged
 */
function secretIdOf(request) {
  const secretId = /** @type {{ secretId?: unknown } | null} */ (
    request.payload
  )?.secretId

  if (secretId === undefined || secretId === null) {
    return null
  }

  if (typeof secretId !== 'string' || secretId.length > MAX_SECRET_ID_LENGTH) {
    logger.warn('Ignored a secretId that cannot be a secret id')
    return null
  }

  return secretId
}

/**
 * POST /clients/{tenantServiceName}/{clientId}/viewed, and /secret-viewed:
 * records that the admin UI's signed-in user viewed a client, or was shown
 * its new secret, whose id comes in the payload as secretId. A secretId
 * that can't be one is recorded as null, as the secret was still seen. The admin UI
 * shows what it fetched itself, then says so here, as nothing else tells
 * Client Sync it was seen. Refused with a 400 without a user to name, as a
 * view only matters for who looked.
 *
 * A client view is refused with a 404 for a client that isn't stored, as
 * the admin UI only shows stored clients. A secret is shown even when saving
 * its client failed, so its view is recorded whatever's stored, as it is
 * when looking the client up fails
 * @param {string} action - AuditAction.VIEWED or AuditAction.SECRET_VIEWED
 * @returns {import('@hapi/hapi').Lifecycle.Method} The handler
 */
export function recordViewHandler(action) {
  return async function (request, h) {
    const { db } = request
    const { tenantServiceName, clientId } =
      /** @type {{ tenantServiceName: string, clientId: string }} */ (
        request.params
      )

    if (actorOf(request).actor.type !== 'service_team_user') {
      return Boom.badRequest('A view is only recorded for a signed-in user')
    }

    let client
    let lookupFailed = false

    try {
      client = await findClient(tenantServiceName, clientId, db)
    } catch (err) {
      // It was still seen, so it's recorded without the client's name
      logger.error(
        `Failed to look up client ${clientId} for its ${action} event: ${err.message}`
      )
      lookupFailed = true
    }

    if (!client && !lookupFailed && action === AuditAction.VIEWED) {
      return clientNotFound(tenantServiceName, clientId)
    }

    const audit = attachAuditRecord(request, action, {
      id: clientId,
      name: client?.clientName ?? null
    })

    if (action === AuditAction.SECRET_VIEWED) {
      audit.details.new = { secret_ref: secretIdOf(request) }
    }

    return h.response().code(NO_CONTENT)
  }
}
