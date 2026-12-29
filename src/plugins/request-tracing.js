import { tracing } from '#/common/helpers/defra-modules.js'
import { config } from '#/config.js'

export const requestTracing = {
  plugin: tracing.plugin,
  options: {
    tracingHeader: config.get('tracing.header')
  }
}
