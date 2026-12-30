import Boom from '@hapi/boom'

import { actorOf } from '#/common/helpers/audit-actor.js'
import { createLogger } from '#/common/helpers/logging/logger.js'
import { AuditAction } from '#/domain/audit-event.js'
import { attachAuditRecord } from '#/routes/handlers/audit.js'
import { clientNotFound } from '#/routes/handlers/common.js'
import { findClient } from '#/services/clients.js'
import { errorMessageOrStringify } from '../../common/helpers/validation.js'

const logger = createLogger()

const NO_CONTENT = 204

/**
 * POST /clients/{tenantServiceName}/{clientId}/viewed, and /secret-viewed:
 * records that the admin UI's signed-in user viewed a client, or was shown
 * its new secret. The admin UI shows what it fetched itself, then says so
 * here, as nothing else tells Client Sync it was seen. Refused with a 400
 * without a user to name, as a view only matters for who looked.
 *
 * A client view is refused with a 404 for a client that isn't stored, as
 * the admin UI only shows stored clients. A secret is shown even when saving
 * its client failed, so its view is recorded whatever's stored, as it is
 * when looking the client up fails
 * @param {string} action - AuditAction.VIEWED or AuditAction.SECRET_VIEWED
 * @returns {import('#/types.js').AppHandler} The handler
 */
export function recordViewHandler(action) {
  /**
   * @param {import('#/types.js').AppRequest} request - The request
   * @param {import('@hapi/hapi').ResponseToolkit} h - The response toolkit
   * @returns {Promise<import('@hapi/hapi').ResponseObject | import('@hapi/boom').Boom>} A 204 once recorded, or why not
   */
  async function recordView(request, h) {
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
        `Failed to look up client ${clientId} for its ${action} event: ${errorMessageOrStringify(err)}`
      )
      lookupFailed = true
    }

    if (!client && !lookupFailed && action === AuditAction.VIEWED) {
      return clientNotFound(tenantServiceName, clientId)
    }

    attachAuditRecord(request, action, {
      id: clientId,
      name: client?.clientName ?? null
    })

    return h.response().code(NO_CONTENT)
  }

  return recordView
}
