import Boom from '@hapi/boom'

import { actorOf } from '#/common/helpers/audit-actor.js'
import { newestSecretId } from '#/domain/audit-details.js'
import { AuditAction } from '#/domain/audit-event.js'
import { attachAuditRecord } from '#/routes/handlers/audit.js'
import { clientNotFound } from '#/routes/handlers/common.js'
import { findClient } from '#/services/clients.js'

/**
 * POST /clients/{tenantServiceName}/{clientId}/viewed, and /secret-viewed:
 * records that the admin UI's signed-in user viewed a client, or was shown
 * its new secret. The admin UI shows what it fetched itself, then says so
 * here, as nothing else tells Client Sync it was seen. Refused with a 400
 * without a user to name, as a view only matters for who looked, and with a
 * 404, recording nothing, for a client that isn't stored
 * @param {string} action - AuditAction.VIEWED or AuditAction.SECRET_VIEWED
 * @returns {import('@hapi/hapi').Lifecycle.Method} The handler
 */
export function recordViewHandler(action) {
  return async function (request, h) {
    const {
      db,
      params: { tenantServiceName, clientId }
    } = request

    if (actorOf(request).actor.type !== 'service_team_user') {
      return Boom.badRequest('A view is only recorded for a signed-in user')
    }

    const client = await findClient(tenantServiceName, clientId, db)

    if (!client) {
      return clientNotFound(tenantServiceName, clientId)
    }

    const audit = attachAuditRecord(request, action, {
      id: clientId,
      name: client.clientName
    })

    // The secret page shows a secret just made, so the newest is the one
    // seen, unless another was added before the page was viewed
    if (action === AuditAction.SECRET_VIEWED) {
      audit.details.new = { secret_ref: newestSecretId(client.secrets) ?? null }
    }

    return h.response().code(204)
  }
}
