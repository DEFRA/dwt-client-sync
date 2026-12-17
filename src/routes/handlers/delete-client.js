import Boom from '@hapi/boom'

import {
  CdpError,
  deleteCognitoCredential
} from '#/common/helpers/cognito-client.js'
import { createLogger } from '#/common/helpers/logging/logger.js'
import { sharesExactName } from '#/domain/client-names.js'
import {
  cdpFailed,
  clientNotFound,
  DELETE_OUTCOME_UNKNOWN_MESSAGE
} from '#/routes/handlers/common.js'
import { deleteClient } from '#/services/client-delete.js'
import { listClients } from '#/services/client-directory.js'
import { findClient } from '#/services/clients.js'
import { AuditAction } from '#/domain/audit-event.js'
import { known, secretCount } from '#/domain/audit-details.js'
import { attachAuditRecord } from '#/routes/handlers/audit.js'

const logger = createLogger()

/**
 * DELETE /clients/{tenantServiceName}/{clientId}: asks CDP to delete the
 * client, unless it's already gone from CDP, then removes its stored record.
 * Refused with a 409 if another client has exactly the same name, as CDP
 * deletes by name. If only removing the stored record fails, it still
 * succeeds, and the next sync removes it
 * @param {import('@hapi/hapi').Request} request - The request
 * @param {import('@hapi/hapi').ResponseToolkit} h - The response toolkit
 * @returns {Promise<import('@hapi/hapi').ResponseObject | import('@hapi/boom').Boom>} An empty response once deleted, or why not
 */
export async function deleteClientHandler(request, h) {
  try {
    const { db, auth } = /** @type {import('#/types.js').AppRequest} */ (
      request
    )
    const { tenantServiceName, clientId } =
      /** @type {{ tenantServiceName: string, clientId: string }} */ (
        request.params
      )
    const audit = attachAuditRecord(request, AuditAction.DELETED, {
      id: clientId
    })

    logger.info(
      `Client deletion requested by ${auth.credentials.username} for client ${clientId} of ${tenantServiceName}`
    )

    const client = await findClient(tenantServiceName, clientId, db)

    if (!client) {
      return clientNotFound(tenantServiceName, clientId)
    }

    // The only record of what the provider was once it's gone
    audit.target.name = client.clientName
    audit.details.previous = known({
      name: client.clientName,
      client_secret_count: secretCount(client.secrets)
    })

    const clients = await listClients(tenantServiceName)

    // A client already gone from Cognito, as after a retry, only has its
    // stored record left. CDP isn't asked, as it deletes by name, and
    // another client may have been given the name since
    if (clients.some((other) => other.clientId === clientId)) {
      // CDP deletes by exact name, so another client with exactly this
      // name could be deleted instead
      if (sharesExactName(clients, client)) {
        logger.error(
          `Not deleting client ${clientId}: another client has the same name`
        )
        return Boom.conflict(
          'Another client has the same name, so nothing was deleted'
        )
      }

      audit.cdpAsked = true
      await deleteCognitoCredential(tenantServiceName, client.clientName)
    } else {
      logger.info(
        `Client ${clientId} is already gone from Cognito, so only its stored record is deleted`
      )
    }

    try {
      await deleteClient(db, clientId, tenantServiceName)
    } catch (err) {
      // If credential deletion succeeds but sync fails, log error, but still return 'success'
      // Scheduled sync should fix the cache later
      logger.error(
        `Deleting client from cache failed with error: ${err instanceof Error ? err.message : String(err)}`
      )
    }

    return h.response()
  } catch (err) {
    logger.error(
      `Deleting client failed with error: ${err instanceof Error ? err.message : String(err)}`
    )

    if (err instanceof CdpError) {
      return cdpFailed(
        err,
        DELETE_OUTCOME_UNKNOWN_MESSAGE,
        'The delete request was refused, so nothing was deleted'
      )
    }

    return Boom.internal()
  }
}
