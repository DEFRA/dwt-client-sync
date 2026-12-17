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

/**
 * @typedef {import('#/common/helpers/cognito-client.js').CognitoClient} CognitoClient
 * @typedef {import('@hapi/hapi').ResponseObject | import('@hapi/boom').Boom} HandlerResponse
 */

const logger = createLogger()

/**
 * Asks CDP to create the client, turning a CDP refusal or unknown outcome
 * into the 502 to return.
 * @param {string} tenantServiceName - The service it's a client of
 * @param {string} clientName - The new client's name
 * @returns {Promise<{ clients: CognitoClient[] | undefined } | { error: HandlerResponse }>}
 * The clients CDP created, or the 502 to return
 */
async function createInCdp(tenantServiceName, clientName) {
  try {
    return {
      clients: await createCognitoCredential(tenantServiceName, clientName)
    }
  } catch (err) {
    if (err instanceof CdpError) {
      return {
        error: cdpFailed(
          err,
          CREATE_OUTCOME_UNKNOWN_MESSAGE,
          'CDP refused the create request, so no client was created'
        )
      }
    }
    throw err
  }
}

/**
 * Picks the new client out of CDP's response, or the response to return when
 * CDP's reply can't be trusted.
 * @param {CognitoClient[] | undefined} createdClients - CDP's response
 * @param {string} clientName - The name that was created
 * @returns {{ client: CognitoClient } | { error: HandlerResponse }} The new
 * client, or why its credentials can't be returned
 */
function clientFromResponse(createdClients, clientName) {
  // A success response we can't read: CDP may still have created it
  if (!Array.isArray(createdClients)) {
    logger.error("CDP's create response has no client details")
    return { error: badGateway(CREATE_OUTCOME_UNKNOWN_MESSAGE, 'unknown') }
  }

  // CDP skips names that already exist, so nothing was created
  if (createdClients.length === 0) {
    return { error: clientNameTaken(clientName) }
  }

  const client = createdClients.find(
    (createdClient) => createdClient.clientName === clientName
  )

  if (!client?.clientId) {
    logger.error("CDP's create response doesn't include the client")
    return { error: badGateway(CREATE_OUTCOME_UNKNOWN_MESSAGE, 'unknown') }
  }

  return { client }
}

/**
 * Saves the created client with its secret metadata, if CDP returns it. A
 * failure to fetch the metadata still saves the client without its secrets,
 * for the next sync to fill in. Saving failures are only logged, as the
 * secret must still be returned.
 * @param {import('mongodb').Db} db - The service's database
 * @param {string} tenantServiceName - The service it's a client of
 * @param {CognitoClient} createdClient - The client CDP created
 * @returns {Promise<void>}
 */
async function saveCreatedClient(db, tenantServiceName, createdClient) {
  let secrets

  try {
    // Fetch secret metadata that isn't initially returned
    const cognitoClient = await getCognitoCredential(
      tenantServiceName,
      createdClient.clientId
    )
    if (!cognitoClient) {
      throw new Error('Cognito client not found')
    }
    secrets = cognitoClient.secrets
  } catch (err) {
    logger.error(
      `Failed to fetch credential metadata: ${err instanceof Error ? err.message : String(err)}`
    )
  }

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

/**
 * POST /clients/{tenantServiceName}: asks CDP to create a client with the
 * name, and returns its credentials, which are only available now
 * @param {import('@hapi/hapi').Request} request - The request
 * @param {import('@hapi/hapi').ResponseToolkit} h - The response toolkit
 * @returns {Promise<HandlerResponse>} The new credentials, or why there are none
 */
export async function createClientHandler(request, h) {
  try {
    const { db } = /** @type {import('#/types.js').AppRequest} */ (request)
    const { tenantServiceName } = /** @type {{ tenantServiceName: string }} */ (
      request.params
    )
    const { clientName } = /** @type {{ clientName: string }} */ (
      request.payload
    )
    // The name asked for, which shows even when nothing was created
    const audit = attachAuditRecord(request, AuditAction.CREATED, {
      name: clientName
    })
    // Names are unique ignoring case. CDP still skips an existing name
    const existingClients = await listClients(tenantServiceName)

    if (isNameTaken(existingClients, clientName)) {
      return clientNameTaken(clientName)
    }

    audit.cdpAsked = true
    const created = await createInCdp(tenantServiceName, clientName)
    if ('error' in created) {
      return created.error
    }

    const createdClient = clientFromResponse(created.clients, clientName)
    if ('error' in createdClient) {
      return createdClient.error
    }

    audit.target.id = createdClient.client.clientId
    audit.details.new = { name: createdClient.client.clientName }

    await saveCreatedClient(db, tenantServiceName, createdClient.client)

    if (!createdClient.client.clientSecret) {
      logger.error("CDP's create response has no secret for the client")
      return badGateway(CREATE_NO_SECRET_MESSAGE, 'success', {
        clientId: createdClient.client.clientId
      })
    }

    // Only time the secret is available, so it must be returned
    return h.response(toClientCredentialsResponse(createdClient.client))
  } catch (err) {
    logger.error(err instanceof Error ? err.message : String(err))
    return Boom.internal()
  }
}
