import { createRequire } from 'node:module'

// These Defra packages ship JSDoc-annotated JS without type declarations, so
// they're loaded here once and typed with the shared typedefs in #/types.js
const load = createRequire(import.meta.url)

/** @type {import('#/types.js').HapiTracingModule} */
const hapiTracing = load('@defra/hapi-tracing')
/** @type {import('#/types.js').HapiSecureContextModule} */
const hapiSecureContext = load('@defra/hapi-secure-context')
/** @type {import('#/types.js').CdpMetricsModule} */
const cdpMetrics = load('@defra/cdp-metrics')
/** @type {import('#/types.js').WasteMovementUtilsModule} */
const wasteMovementUtils = load('@defra/waste-movement-utils')

const { getTraceId, tracing } = hapiTracing
const { secureContext } = hapiSecureContext
const { metrics } = cdpMetrics
const { basicAuth, getEnvVars } = wasteMovementUtils

export { getTraceId, tracing, secureContext, metrics, basicAuth, getEnvVars }
