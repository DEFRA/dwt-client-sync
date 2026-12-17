import { createLogger } from '#/common/helpers/logging/logger.js'
import {
  getCognitoCredential,
  rotateCognitoCredential
} from '#/common/helpers/cognito-client.js'
import { saveClient } from '#/services/clients.js'
import { toClientRecord } from '#/models/client-mapper.js'
import { RotateOutcome, rotateResult } from '#/domain/client-secrets.js'

/**
 * @typedef {import('#/domain/client-secrets.js').RotateOutcomeValue} RotateOutcomeValue
 * @typedef {import('#/common/helpers/cognito-client.js').CognitoClient} CognitoClient
 */

const logger = createLogger()

/**
 * Issues a stored client a new secret in CDP, keeping its current one (or, if
 * it already has two, CDP removes the oldest). CDP rotates by name, so other
 * clients with exactly that name get one too.
 * Throws a CdpError if CDP's rotate request fails.
 * @param {string} tenantServiceName - The service it's a client of
 * @param {{ clientId: string, clientName: string }} client - The stored client
 * @returns {Promise<{ outcome: typeof RotateOutcome.ROTATED, rotatedClient: CognitoClient } | { outcome: Exclude<RotateOutcomeValue, typeof RotateOutcome.ROTATED>, rotatedClient: undefined }>}
 * The RotateOutcome, and the client with its new secret when it was rotated
 */
async function rotateSecret(tenantServiceName, client) {
  const { clientId } = client

  const rotatedClients = await rotateCognitoCredential(
    tenantServiceName,
    client.clientName
  )

  const result = rotateResult(rotatedClients, clientId)
  const { otherClientsRotated } = result

  if (otherClientsRotated > 0) {
    logger.warn(
      `Rotating client ${clientId} also rotated ${otherClientsRotated} other client(s) with the same name`
    )
  }

  if (result.outcome === RotateOutcome.ROTATED) {
    logger.info(
      `Rotated client secret for client ${clientId} of ${tenantServiceName}`
    )
    return { outcome: result.outcome, rotatedClient: result.rotatedClient }
  }

  logger.error(`Rotating client ${clientId}: ${result.outcome}`)
  return { outcome: result.outcome, rotatedClient: undefined }
}

/**
 * Stores a rotated client's secrets. CDP has already rotated, so a failure
 * here is only logged: the next sync corrects the stored secrets.
 * @param {import('mongodb').Db} db - The service's database
 * @param {string} tenantServiceName - The service it's a client of
 * @param {CognitoClient} rotatedClient - The client, with its new secret
 * @returns {Promise<void>}
 */
async function saveRotatedClient(db, tenantServiceName, rotatedClient) {
  let secrets

  try {
    const cognitoClient = await getCognitoCredential(
      tenantServiceName,
      rotatedClient.clientId
    )
    if (!cognitoClient) {
      throw new Error('Cognito client not found')
    }
    ;({ secrets } = cognitoClient)
  } catch (err) {
    logger.error(
      `Failed to fetch credential metadata: ${err instanceof Error ? err.message : String(err)}`
    )
    return
  }

  try {
    await saveClient(
      db,
      toClientRecord({ ...rotatedClient, secrets }, tenantServiceName)
    )
  } catch (err) {
    logger.error(
      `Saving rotated client failed: ${err instanceof Error ? err.message : String(err)}`
    )
  }
}

export { rotateSecret, saveRotatedClient }
