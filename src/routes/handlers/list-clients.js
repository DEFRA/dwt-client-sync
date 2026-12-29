import Boom from '@hapi/boom'

import { createLogger } from '#/common/helpers/logging/logger.js'
import { findClients } from '#/services/clients.js'
import { toClientResponse } from '#/models/client-mapper.js'
import { errorMessageOrStringify } from '../../common/helpers/validation.js'

const logger = createLogger()

/**
 * GET /clients/{tenantServiceName}: the service's stored clients, which is
 * empty when it has none
 * @param {import('#/types.js').AppRequest} request - The request
 * @param {import('@hapi/hapi').ResponseToolkit} h - The response toolkit
 * @returns {Promise<import('@hapi/hapi').ResponseObject | import('@hapi/boom').Boom>} The service's clients
 */
export async function listClientsHandler(request, h) {
  try {
    const { db } = request
    const { tenantServiceName } = /** @type {{ tenantServiceName: string }} */ (
      request.params
    )
    // Unknown services are already rejected, so no clients is just empty
    const clientRecords = await findClients(tenantServiceName, db)

    return h.response(clientRecords.map(toClientResponse))
  } catch (err) {
    logger.error(errorMessageOrStringify(err))
    return Boom.internal()
  }
}
