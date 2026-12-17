import Boom from '@hapi/boom'

import {
  CdpError,
  createCognitoCredential,
  getCognitoCredential
} from '#/common/helpers/cognito-client.js'
import { createLogger } from '#/common/helpers/logging/logger.js'
import { isNameTaken } from '#/domain/client-names.js'
import {
  toClientRecord,
  toClientCredentialsResponse
} from '#/models/client-mapper.js'
import {
  badGateway,
  cdpFailed,
  clientNameTaken,
  CREATE_NO_SECRET_MESSAGE,
  CREATE_OUTCOME_UNKNOWN_MESSAGE
} from '#/routes/handlers/common.js'
import { saveClient } from '#/services/clients.js'
import { listClients } from '#/services/client-directory.js'
import { AuditAction } from '#/domain/audit-event.js'
import { attachAuditRecord } from '#/routes/handlers/audit.js'

const logger = createLogger()

/**
 * Stores a client CDP has just created, with its secrets' metadata, which
 * CDP's create response doesn't include. CDP has created it, so a failure is
 * only logged: without the metadata it's stored without its secrets, and the
 * next sync fills them in, or stores it if saving failed.
 * @param {import('mongodb').Db} db - The db
 * @param {string} tenantServiceName - The service it's a client of
 * @param {import('#/common/helpers/cognito-client.js').CognitoClient} createdClient
 * - The client, as CDP created it
 * @returns {Promise<void>}
 */
async function saveCreatedClient(db, tenantServiceName, createdClient) {
  /**
   * @param {{ id: string, createdAt: string }[]} [secrets] - The client's
   * secret metadata
   * @returns {Promise<void>}
   */
  const trySaveCreatedClient = async (secrets) => {
    try {
      await saveClient(
        db,
        toClientRecord({ ...createdClient, secrets }, tenantServiceName)
      )
    } catch (err) {
      logger.error(
        `Saving created client failed: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  try {
    const cognitoClient = await getCognitoCredential(
      tenantServiceName,
      createdClient.clientId
    )
    if (!cognitoClient) {
      throw new Error('Cognito client not found')
    }
    await trySaveCreatedClient(cognitoClient.secrets)
  } catch (err) {
    logger.error(
      `Failed to fetch credential metadata: ${err instanceof Error ? err.message : String(err)}`
    )
    await trySaveCreatedClient()
  }
}

/**
 * POST /clients/{tenantServiceName}: asks CDP to create a client with the
 * name, and returns its credentials, which are only available now
 * @param {import('@hapi/hapi').Request} request - The request
 * @param {import('@hapi/hapi').ResponseToolkit} h - The response toolkit
 * @returns {Promise<import('@hapi/hapi').ResponseObject | import('@hapi/boom').Boom>} The new credentials, or why there are none
 */
export async function createClientHandler(request, h) {
  try {
    const { db } = /** @type {import('#/types.js').AppRequest} */ (request)
    const { tenantServiceName } = /** @type {{ tenantServiceName: string }} */ (
      request.params
    )
    const payload = /** @type {{ clientName: string }} */ (request.payload)
    // The name asked for, which shows even when nothing was created
    const audit = attachAuditRecord(request, AuditAction.CREATED, {
      name: payload.clientName
    })
    // Names are unique ignoring case. CDP still skips an existing name
    const existingClients = await listClients(tenantServiceName)

    if (isNameTaken(existingClients, payload.clientName)) {
      return clientNameTaken(payload.clientName)
    }

    // Send creation request to cognito
    let createdClients
    audit.cdpAsked = true
    try {
      createdClients = await createCognitoCredential(
        tenantServiceName,
        payload.clientName
      )
    } catch (err) {
      if (err instanceof CdpError) {
        return cdpFailed(
          err,
          CREATE_OUTCOME_UNKNOWN_MESSAGE,
          'CDP refused the create request, so no client was created'
        )
      }
      throw err
    }

    // A success response we can't read: CDP may still have created it
    if (!Array.isArray(createdClients)) {
      logger.error("CDP's create response has no client details")
      return badGateway(CREATE_OUTCOME_UNKNOWN_MESSAGE, 'unknown')
    }

    // CDP skips names that already exist, so nothing was created
    if (createdClients.length === 0) {
      return clientNameTaken(payload.clientName)
    }

    const createdClient = createdClients.find(
      (client) => client.clientName === payload.clientName
    )

    if (!createdClient?.clientId) {
      logger.error("CDP's create response doesn't include the client")
      return badGateway(CREATE_OUTCOME_UNKNOWN_MESSAGE, 'unknown')
    }

    audit.target.id = createdClient.clientId
    audit.details.new = { name: createdClient.clientName }

    await saveCreatedClient(db, tenantServiceName, createdClient)

    if (!createdClient.clientSecret) {
      logger.error("CDP's create response has no secret for the client")
      return badGateway(CREATE_NO_SECRET_MESSAGE, 'success', {
        clientId: createdClient.clientId
      })
    }

    // Only time the secret is available, so it must be returned
    return h.response(toClientCredentialsResponse(createdClient))
  } catch (err) {
    logger.error(err instanceof Error ? err.message : String(err))
    return Boom.internal()
  }
}
