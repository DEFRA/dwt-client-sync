import Boom from '@hapi/boom'

import { createLogger } from '#/common/helpers/logging/logger.js'
import { findClient } from '#/services/clients.js'
import { toClientResponse } from '#/models/client-mapper.js'
import { clientNotFound } from '#/routes/handlers/common.js'

const logger = createLogger()

/**
 * GET /clients/{tenantServiceName}/{clientId}: the stored client and its
 * secrets' details, never the secrets themselves
 * @param {import('@hapi/hapi').Request} request - The request
 * @param {import('@hapi/hapi').ResponseToolkit} h - The response toolkit
 * @returns {Promise<import('@hapi/hapi').ResponseObject | import('@hapi/boom').Boom>} The client, or a 404
 */
export async function getClientHandler(request, h) {
  try {
    const { db } = /** @type {import('#/types.js').AppRequest} */ (request)
    const { tenantServiceName, clientId } =
      /** @type {{ tenantServiceName: string, clientId: string }} */ (
        request.params
      )
    const client = await findClient(tenantServiceName, clientId, db)

    if (!client) {
      return clientNotFound(tenantServiceName, clientId)
    }

    return h.response(toClientResponse(client))
  } catch (err) {
    logger.error(err instanceof Error ? err.message : String(err))
    return Boom.internal()
  }
}
