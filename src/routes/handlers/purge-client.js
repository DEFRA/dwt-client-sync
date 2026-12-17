import Boom from '@hapi/boom'

import {
  CdpError,
  getCognitoCredential
} from '#/common/helpers/cognito-client.js'
import { createLogger } from '#/common/helpers/logging/logger.js'
import { PurgeOutcome } from '#/domain/client-secrets.js'
import { toClientRecord } from '#/models/client-mapper.js'
import {
  cdpFailed,
  clientNotFound,
  purgeError,
  PURGE_OUTCOME_UNKNOWN_MESSAGE
} from '#/routes/handlers/common.js'
import { purgeOldSecret } from '#/services/client-purge.js'
import { findClient, saveClient } from '#/services/clients.js'
import { AuditAction } from '#/domain/audit-event.js'
import { known, olderSecretId, secretCount } from '#/domain/audit-details.js'
import { attachAuditRecord } from '#/routes/handlers/audit.js'

const logger = createLogger()
const HTTP_STATUS_CODES = {
  NO_CONTENT: 204
}

/**
 * POST /clients/{tenantServiceName}/{clientId}/purge: removes the client's
 * older secret, keeping the newest
 * @param {import('@hapi/hapi').Request} request - The request
 * @param {import('@hapi/hapi').ResponseToolkit} h - The response toolkit
 * @returns {Promise<import('@hapi/hapi').ResponseObject | import('@hapi/boom').Boom>} A 204 once purged, or why not
 */
export async function purgeClientHandler(request, h) {
  try {
    const { db, auth } = /** @type {import('#/types.js').AppRequest} */ (
      request
    )
    const { tenantServiceName, clientId } =
      /** @type {{ tenantServiceName: string, clientId: string }} */ (
        request.params
      )
    const audit = attachAuditRecord(request, AuditAction.SECRET_REMOVED, {
      id: clientId
    })

    logger.info(
      `Old client secret purge requested by ${auth.credentials.username} for client ${clientId} of ${tenantServiceName}`
    )

    // Only stored clients are managed here
    const client = await findClient(tenantServiceName, clientId, db)

    if (!client) {
      return clientNotFound(tenantServiceName, clientId)
    }

    audit.target.name = client.clientName
    audit.details.previous = known({
      client_secret_count: secretCount(client.secrets),
      secret_ref: olderSecretId(client.secrets)
    })

    // Listing the clients comes first, and nothing changes if it fails
    const outcome = await purgeOldSecret(tenantServiceName, client, {
      onAskingCdp: () => {
        audit.cdpAsked = true
      }
    })

    if (outcome !== PurgeOutcome.PURGED) {
      return purgeError(outcome, client)
    }

    // CDP has purged, so a failure here mustn't make it look as if it didn't.
    // The next sync corrects the stored secrets
    try {
      const cognitoClient = await getCognitoCredential(
        tenantServiceName,
        clientId
      )
      if (!cognitoClient) {
        throw new Error('Cognito client not found')
      }
      audit.details.new = known({
        client_secret_count: secretCount(cognitoClient.secrets)
      })
      await saveClient(
        db,
        toClientRecord(
          { ...client, secrets: cognitoClient.secrets },
          tenantServiceName
        )
      )
    } catch (err) {
      logger.error(
        `Updating client ${clientId}'s stored secrets after purging failed: ${err instanceof Error ? err.message : String(err)}`
      )
    }

    return h.response().code(HTTP_STATUS_CODES.NO_CONTENT)
  } catch (err) {
    logger.error(err instanceof Error ? err.message : String(err))

    if (err instanceof CdpError) {
      return cdpFailed(
        err,
        PURGE_OUTCOME_UNKNOWN_MESSAGE,
        'CDP refused the purge request, so no secret was removed'
      )
    }

    return Boom.internal()
  }
}
