import { createLogger } from '#/common/helpers/logging/logger.js'
import { CdpError } from '#/common/helpers/cognito-client.js'
import { listClients } from '#/services/client-directory.js'
import { rotateSecret } from '#/services/client-rotate.js'
import { purgeOldSecret } from '#/services/client-purge.js'
import { sharesExactName } from '#/domain/client-names.js'
import {
  PurgeOutcome,
  ReplaceOutcome,
  RotateOutcome
} from '#/domain/client-secrets.js'
import { errorMessageOrStringify } from '../common/helpers/validation.js'

/**
 * @typedef {import('#/domain/client-secrets.js').ReplaceOutcomeValue} ReplaceOutcomeValue
 * @typedef {import('#/domain/client-secrets.js').RotateOutcomeValue} RotateOutcomeValue
 * @typedef {import('#/common/helpers/cognito-client.js').CognitoClient} CognitoClient
 * @typedef {Exclude<ReplaceOutcomeValue, typeof ReplaceOutcome.NAME_SHARED>} AfterRotateOutcome
 * @typedef {{ outcome: typeof ReplaceOutcome.NAME_SHARED, rotatedClient?: undefined }} NotReplaced
 * @typedef {{ outcome: Exclude<RotateOutcomeValue, typeof RotateOutcome.ROTATED>, rotatedClient?: undefined }} NotRotated
 * @typedef {{ outcome: AfterRotateOutcome, rotatedClient: CognitoClient }} Replaced
 * @typedef {NotReplaced | NotRotated | Replaced} ReplaceResult
 */

const logger = createLogger()

/**
 * Purges a client just rotated. The new secret is the newest, so purging
 * leaves only it. Never throws, as the new secret must still be returned.
 * @param {string} tenantServiceName - The service it's a client of
 * @param {{ clientId: string, clientName: string }} client - The client just rotated
 * @param {{ clientId: string, clientName: string }[]} clients - The service's
 * clients, as listed before rotating
 * @returns {Promise<AfterRotateOutcome>} REPLACED, OLD_SECRET_KEPT, or
 * PURGE_OUTCOME_UNKNOWN when CDP may have purged
 */
async function purgeAfterRotating(tenantServiceName, client, clients) {
  try {
    const purgeOutcome = await purgeOldSecret(tenantServiceName, client, {
      clients
    })

    if (purgeOutcome === PurgeOutcome.PURGED) {
      return ReplaceOutcome.REPLACED
    }

    return purgeOutcome === PurgeOutcome.OUTCOME_UNKNOWN
      ? ReplaceOutcome.PURGE_OUTCOME_UNKNOWN
      : ReplaceOutcome.OLD_SECRET_KEPT
  } catch (err) {
    logger.error(
      `Purging client ${client.clientId} failed: ${errorMessageOrStringify(err)}`
    )

    return err instanceof CdpError && err.outcomeUnknown
      ? ReplaceOutcome.PURGE_OUTCOME_UNKNOWN
      : ReplaceOutcome.OLD_SECRET_KEPT
  }
}

/**
 * Replaces a stored client's secret in CDP: rotates, then purges, so only the
 * new secret works. Purging first would do nothing with one secret, leaving
 * the old one working after the rotate.
 * Throws a CdpError if CDP's rotate request fails, before anything is purged.
 * @param {string} tenantServiceName - The service it's a client of
 * @param {{ clientId: string, clientName: string }} client - The stored client
 * @param {() => void} [onAskingCdp] - Called just before CDP is asked to rotate
 * @returns {Promise<ReplaceResult>} A ReplaceOutcome, or the RotateOutcome
 * when the rotate didn't happen, and the client with its new secret when it
 * was rotated
 */
async function replaceSecret(
  tenantServiceName,
  client,
  onAskingCdp = () => {}
) {
  const { clientId } = client

  // Checked before rotating, as the purge refuses a shared name, which would
  // leave a new secret issued and the old one still working
  const clients = await listClients(tenantServiceName)

  if (sharesExactName(clients, client)) {
    logger.error(
      `Not replacing client ${clientId}: ${ReplaceOutcome.NAME_SHARED}`
    )
    return { outcome: ReplaceOutcome.NAME_SHARED }
  }

  onAskingCdp()
  const rotation = await rotateSecret(tenantServiceName, client)
  const { otherClientsRotated } = rotation

  if (rotation.outcome !== RotateOutcome.ROTATED) {
    return { outcome: rotation.outcome }
  }

  // The purge checks the names listed above rather than listing again, as
  // listing takes over a second. CDP acts on one client per name, so a client
  // given this name since is either rotated instead of this one (a reused
  // name, so nothing is purged) or has only one secret, which purging keeps.
  // The purge is skipped in case CDP ever rotates more than one
  const replaceOutcome =
    otherClientsRotated > 0
      ? ReplaceOutcome.OLD_SECRET_KEPT
      : await purgeAfterRotating(tenantServiceName, client, clients)

  if (replaceOutcome === ReplaceOutcome.REPLACED) {
    logger.info(
      `Replaced client secret for client ${clientId} of ${tenantServiceName}`
    )
  } else {
    logger.error(`Replacing client ${clientId}: ${replaceOutcome}`)
  }

  return { outcome: replaceOutcome, rotatedClient: rotation.rotatedClient }
}

export { replaceSecret }
