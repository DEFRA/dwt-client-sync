/**
 * Shared types for the service.
 */

/**
 * The Hapi request, with the Mongo decorators the plugins add.
 * @typedef {import('@hapi/hapi').Request & {
 *   db: import('mongodb').Db,
 *   locker: import('mongo-locks').LockManager
 * }} AppRequest
 */

/**
 * The Hapi server, with the Mongo decorators the plugins add.
 * @typedef {import('@hapi/hapi').Server & {
 *   db: import('mongodb').Db,
 *   locker: import('mongo-locks').LockManager,
 *   mongoClient: import('mongodb').MongoClient
 * }} AppServer
 */

/**
 * A Hapi route handler that receives the request with its Mongo decorators.
 * @typedef {(request: AppRequest, h: import('@hapi/hapi').ResponseToolkit) => import('@hapi/hapi').Lifecycle.ReturnValue} AppHandler
 */

/**
 * The parts of `@defra/hapi-tracing ` this service uses.
 * @typedef {object} HapiTracingModule
 * @property {() => string | null} getTraceId - Gets the request's trace id
 * @property {{ plugin: import('@hapi/hapi').Plugin<{ tracingHeader?: string }> }} tracing - The tracing plugin
 */

/**
 * The parts of `@defra/hapi-secure-context ` this service uses.
 * @typedef {object} HapiSecureContextModule
 * @property {{ plugin: import('@hapi/hapi').Plugin<unknown> }} secureContext - The secure context plugin
 */

/**
 * The parts of `@defra/cdp-metrics ` this service uses.
 * @typedef {object} CdpMetricsModule
 * @property {{ plugin: import('@hapi/hapi').Plugin<unknown> }} metrics - The metrics plugin
 */

/**
 * The parts of `@defra/waste-movement-utils ` this service uses.
 * @typedef {object} WasteMovementUtilsModule
 * @property {(credentials: (string | undefined)[], logger?: import('pino').Logger) => { plugin: import('@hapi/hapi').Plugin<unknown> }} basicAuth - Sets up basic auth
 * @property {(key: string) => (string | undefined)[]} getEnvVars - Gets env vars matching a key
 */

export {}
