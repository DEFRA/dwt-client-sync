import { ecsFormat } from '@elastic/ecs-pino-format'
import { config } from '#/config.js'
// @ts-ignore - @defra/hapi-tracing ships no types
import * as hapiTracing from '@defra/hapi-tracing'

const { getTraceId } = /** @type {import('#/types.js').HapiTracingModule} */ (
  hapiTracing
)

const logConfig = config.get('log')
const serviceName = config.get('serviceName')
const serviceVersion = config.get('serviceVersion')

const formatters = {
  ecs: {
    ...ecsFormat({
      serviceVersion: serviceVersion ?? undefined,
      serviceName
    })
  },
  'pino-pretty': { transport: { target: 'pino-pretty' } }
}

export const loggerOptions = {
  enabled: logConfig.isEnabled,
  ignorePaths: ['/health'],
  redact: {
    paths: logConfig.redact,
    remove: true
  },
  level: logConfig.level,
  ...formatters[/** @type {keyof typeof formatters} */ (logConfig.format)],
  nesting: true,
  mixin() {
    const mixinValues = {}
    const traceId = getTraceId()
    if (traceId) {
      mixinValues.trace = { id: traceId }
    }
    return mixinValues
  }
}
