// @ts-ignore - @defra/hapi-tracing ships no types
import * as hapiTracing from '@defra/hapi-tracing'
import { config } from '#/config.js'

const { tracing } = /** @type {import('#/types.js').HapiTracingModule} */ (
  hapiTracing
)

export const requestTracing = {
  plugin: tracing.plugin,
  options: {
    tracingHeader: config.get('tracing.header')
  }
}
