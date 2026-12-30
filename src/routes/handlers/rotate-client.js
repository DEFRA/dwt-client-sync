import Boom from '@hapi/boom'

import { CdpError } from '#/common/helpers/cognito-client.js'
import { createLogger } from '#/common/helpers/logging/logger.js'
import { findClient } from '#/services/clients.js'
import { rotateSecret, saveRotatedClient } from '#/services/client-rotate.js'
import { RotateOutcome } from '#/domain/client-secrets.js'
import { toClientCredentialsResponse } from '#/models/client-mapper.js'
import { AuditAction } from '#/domain/audit-event.js'
import { known, newestSecretId, secretCount } from '#/domain/audit-details.js'
import { attachAuditRecord } from '#/routes/handlers/audit.js'
import {
  badGateway,
  cdpFailed,
  clientNotFound,
  rotateError,
  OUTCOME_UNKNOWN_MESSAGE
} from '#/routes/handlers/common.js'
import { errorMessageOrStringify } from '../../common/helpers/validation.js'

const logger = createLogger()

/**
 * POST /clients/{tenantServiceName}/{clientId}/rotate: adds a new secret, and
 * returns it, as it's only available now. CDP keeps the existing secret, or
 * removes the oldest if the client already has two
 * @param {import('#/types.js').AppRequest} request - The request
 * @param {import('@hapi/hapi').ResponseToolkit} h - The response toolkit
 * @returns {Promise<import('@hapi/hapi').ResponseObject | import('@hapi/boom').Boom>} The new credentials, or why there are none
 */
export async function rotateClientHandler(request, h) {
  try {
    const { db, auth } = request
    const { tenantServiceName, clientId } =
      /** @type {{ tenantServiceName: string, clientId: string }} */ (
        request.params
      )
    const audit = attachAuditRecord(request, AuditAction.SECRET_ADDED, {
      id: clientId
    })

    logger.info(
      `Client secret rotation requested by ${auth.credentials.username} for client ${clientId} of ${tenantServiceName}`
    )

    // Cognito rotates by client name, which the stored client gives us
    const client = await findClient(tenantServiceName, clientId, db)

    if (!client) {
      return clientNotFound(tenantServiceName, clientId)
    }

    audit.target.name = client.clientName
    audit.details.previous = known({
      client_secret_count: secretCount(client.secrets)
    })

    audit.cdpAsked = true
    const { outcome, rotatedClient } = await rotateSecret(
      tenantServiceName,
      client
    )

    if (outcome !== RotateOutcome.ROTATED) {
      return rotateError(outcome)
    }

    const secrets = await saveRotatedClient(
      db,
      tenantServiceName,
      rotatedClient
    )
    audit.details.new = known({
      client_secret_count: secretCount(secrets),
      secret_ref: newestSecretId(secrets)
    })

    // Only time the new secret is available, so it must be returned
    try {
      return h.response(toClientCredentialsResponse(rotatedClient))
    } catch (err) {
      logger.error(errorMessageOrStringify(err))
      return badGateway(OUTCOME_UNKNOWN_MESSAGE, 'unknown')
    }
  } catch (err) {
    logger.error(errorMessageOrStringify(err))

    if (err instanceof CdpError) {
      return cdpFailed(
        err,
        OUTCOME_UNKNOWN_MESSAGE,
        'CDP refused the rotation request'
      )
    }

    return Boom.internal()
  }
}
