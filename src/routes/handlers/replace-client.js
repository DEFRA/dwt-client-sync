import Boom from '@hapi/boom'

import { CdpError } from '#/common/helpers/cognito-client.js'
import { createLogger } from '#/common/helpers/logging/logger.js'
import { findClient } from '#/services/clients.js'
import { replaceSecret } from '#/services/client-replace.js'
import { saveRotatedClient } from '#/services/client-rotate.js'
import { isRotateOutcome, ReplaceOutcome } from '#/domain/client-secrets.js'
import { toClientCredentialsResponse } from '#/models/client-mapper.js'
import { AuditAction } from '#/domain/audit-event.js'
import { known, newestSecretId } from '#/domain/audit-details.js'
import { attachAuditRecord } from '#/routes/handlers/audit.js'
import {
  badGateway,
  cdpFailed,
  clientNotFound,
  rotateError,
  REPLACE_OLD_SECRET_KEPT_MESSAGE,
  REPLACE_OUTCOME_UNKNOWN_MESSAGE
} from '#/routes/handlers/common.js'
import { errorMessageOrStringify } from '../../common/helpers/validation.js'

const logger = createLogger()

/**
 * POST /clients/{tenantServiceName}/{clientId}/replace: rotates, then purges
 * the old secret, and returns the new one
 * @param {import('#/types.js').AppRequest} request - The request
 * @param {import('@hapi/hapi').ResponseToolkit} h - The response toolkit
 * @returns {Promise<import('@hapi/hapi').ResponseObject | import('@hapi/boom').Boom>} The new credentials, or why the replace failed
 */
export async function replaceClientHandler(request, h) {
  try {
    const { db, auth } = request
    const { tenantServiceName, clientId } =
      /** @type {{ tenantServiceName: string, clientId: string }} */ (
        request.params
      )
    const audit = attachAuditRecord(request, AuditAction.SECRET_REPLACED, {
      id: clientId
    })

    logger.info(
      `Client secret replacement requested by ${auth.credentials.username} for client ${clientId} of ${tenantServiceName}`
    )

    // Cognito rotates and purges by client name, which the stored client gives us
    const client = await findClient(tenantServiceName, clientId, db)

    if (!client) {
      return clientNotFound(tenantServiceName, clientId)
    }

    audit.target.name = client.clientName
    // The secret in use, which the new one replaces
    audit.details.previous = known({
      secret_ref: newestSecretId(client.secrets)
    })

    // Listing the clients comes first, and nothing changes if it fails
    const result = await replaceSecret(tenantServiceName, client, () => {
      audit.cdpAsked = true
    })

    if (result.outcome === ReplaceOutcome.NAME_SHARED) {
      return Boom.conflict(
        'Another client has the same name, so no secret was replaced'
      )
    }

    if (isRotateOutcome(result.outcome)) {
      return rotateError(result.outcome, REPLACE_OUTCOME_UNKNOWN_MESSAGE)
    }

    if (!result.rotatedClient) {
      throw new Error('Client was not rotated')
    }

    const secrets = await saveRotatedClient(
      db,
      tenantServiceName,
      result.rotatedClient
    )
    // A new secret was issued even if the old one stays, so the state after
    // is never the state before. Null when its id isn't known
    audit.details.new = { secret_ref: newestSecretId(secrets) ?? null }

    let credentials
    try {
      credentials = toClientCredentialsResponse(result.rotatedClient)
    } catch (err) {
      logger.error(errorMessageOrStringify(err))
      return badGateway(REPLACE_OUTCOME_UNKNOWN_MESSAGE, 'unknown')
    }

    // The purge didn't confirm the old secret is gone. The new secret can't be
    // fetched again, so it's returned with the error
    if (result.outcome !== ReplaceOutcome.REPLACED) {
      return badGateway(
        REPLACE_OLD_SECRET_KEPT_MESSAGE,
        result.outcome === ReplaceOutcome.PURGE_OUTCOME_UNKNOWN
          ? 'unknown'
          : 'failure',
        credentials
      )
    }

    // Only time the new secret is available, so it must be returned
    return h.response(credentials)
  } catch (err) {
    logger.error(errorMessageOrStringify(err))

    if (err instanceof CdpError) {
      return cdpFailed(
        err,
        REPLACE_OUTCOME_UNKNOWN_MESSAGE,
        'CDP refused the rotation request, so no secret was replaced'
      )
    }

    return Boom.internal()
  }
}
