import Hapi from '@hapi/hapi'

// @ts-ignore - @defra/hapi-secure-context ships no types
import * as hapiSecureContext from '@defra/hapi-secure-context'

import { config } from '#/config.js'
import { router } from '#/plugins/router.js'
import { requestLogger } from '#/plugins/request-logger.js'
import { mongoDb } from '#/plugins/mongodb.js'
import { failAction } from '#/common/helpers/fail-action.js'
import { pulse } from '#/plugins/pulse.js'
import { requestTracing } from '#/plugins/request-tracing.js'
// @ts-ignore - @defra/cdp-metrics ships no types
import * as cdpMetrics from '@defra/cdp-metrics'
// @ts-ignore - @defra/waste-movement-utils ships no types
import * as wasteMovementUtils from '@defra/waste-movement-utils'
import { scheduledClientSync } from '#/plugins/scheduled-client-sync.js'
import { isStsAuthEnabled, stsAuth, stsStrategy } from '#/plugins/sts-auth.js'
import { authLogging } from '#/plugins/auth-logging.js'

const { secureContext } =
  /** @type {import('#/types.js').HapiSecureContextModule} */ (
    hapiSecureContext
  )
const { metrics } = /** @type {import('#/types.js').CdpMetricsModule} */ (
  cdpMetrics
)
const { basicAuth, getEnvVars } =
  /** @type {import('#/types.js').WasteMovementUtilsModule} */ (
    wasteMovementUtils
  )

/**
 * @returns {Promise<import('@hapi/hapi').Server>} The server, set up but not
 * started
 */
export async function createServer() {
  const server = Hapi.server({
    host: config.get('host'),
    port: config.get('port'),
    routes: {
      validate: {
        options: {
          abortEarly: false
        },
        failAction
      },
      security: {
        hsts: {
          maxAge: 31536000,
          includeSubDomains: true,
          preload: false
        },
        xss: 'enabled',
        noSniff: true,
        xframe: true
      }
    },
    router: {
      stripTrailingSlash: true
    }
  })

  // Hapi Plugins:
  // requestLogger  - automatically logs incoming requests
  // requestTracing - trace header logging and propagation
  // secureContext  - loads CA certificates from environment config
  // pulse          - provides shutdown handlers
  // mongoDb        - sets up mongo connection pool and attaches to `server` and `request` objects
  // router         - routes used in the app
  await server.register([
    requestLogger,
    requestTracing,
    metrics,
    secureContext,
    pulse,
    {
      plugin: mongoDb,
      options: config.get('mongo')
    },
    router,
    scheduledClientSync,
    basicAuth(getEnvVars('ACCESS_CRED_')),
    stsAuth,
    authLogging
  ])

  // Services can also send an STS token, when it's switched on
  server.auth.default({
    strategies: isStsAuthEnabled() ? [stsStrategy, 'basic'] : ['basic']
  })

  return server
}
