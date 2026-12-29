import Joi from 'joi'

import { config } from '#/config.js'
import { createLogger } from '#/common/helpers/logging/logger.js'

const logger = createLogger()

/** The header the admin UI names its signed-in user in */
export const ACTOR_HEADER = 'x-dwt-actor'

// Base64url JSON, as display names can hold characters headers can't. Lenient
// beyond the id, as a user dropped for a header that's grown a field is
// worse than a field ignored
const MAX_NAME_LENGTH = 256
const MAX_ROLE_LENGTH = 128
const MAX_ROLES = 20
const MAX_USER_AGENT_LENGTH = 1024

const actorSchema = Joi.object({
  id: Joi.string().max(MAX_NAME_LENGTH).required(),
  name: Joi.string().max(MAX_NAME_LENGTH).allow('').default(''),
  roles: Joi.array()
    .items(Joi.string().max(MAX_ROLE_LENGTH))
    .max(MAX_ROLES)
    .single()
    .default([]),
  userAgent: Joi.string()
    .max(MAX_USER_AGENT_LENGTH)
    .allow('', null)
    .default(null)
}).unknown(true)

/**
 * @typedef {object} DecodedActor
 * @property {string} id - The user's id
 * @property {string} name - Their display name
 * @property {string[]} roles - Their roles
 * @property {string | null} userAgent - Their browser's user agent
 * @typedef {import('#/domain/audit-event.js').AuditActor} AuditActor
 * @typedef {{ actor: AuditActor, userAgent: string | null }} RequestActor
 */

/**
 * @param {string} caller - The authenticated service that called
 * @returns {RequestActor} The calling service as the actor
 */
function systemActor(caller) {
  return {
    actor: { type: 'system', id: caller, name: caller, role: null },
    userAgent: null
  }
}

/**
 * @param {string} header - The x-dwt-actor header's value
 * @returns {DecodedActor | undefined} The decoded user, if the header is valid
 */
function decodeActor(header) {
  try {
    const decoded = JSON.parse(Buffer.from(header, 'base64url').toString())
    const { error, value } = actorSchema.validate(decoded)
    return error ? undefined : /** @type {DecodedActor} */ (value)
  } catch {
    return undefined
  }
}

/**
 * Who a request acted for. The admin UI names its signed-in user in the
 * x-dwt-actor header, and only the admin UI is believed: another service
 * could otherwise act as anyone. Its identity comes from its STS token (or
 * basic auth username), never from the request's content. Without a header
 * it can believe, the calling service is the actor.
 * @param {import('@hapi/hapi').Request} request - The authenticated request
 * @returns {RequestActor} The actor, and the user's browser when known
 */
export function actorOf(request) {
  // Both auth strategies set it to the calling service's name
  const { username } = request.auth.credentials ?? {}
  const caller = typeof username === 'string' ? username : 'unknown'
  const header = /** @type {string | undefined} */ (
    request.headers[ACTOR_HEADER]
  )

  if (!header) {
    return systemActor(caller)
  }

  if (caller !== config.get('audit.actorCaller')) {
    logger.warn(`Ignored the ${ACTOR_HEADER} header from ${caller}`)
    return systemActor(caller)
  }

  const user = decodeActor(header)

  if (!user) {
    logger.warn(`Ignored an unreadable ${ACTOR_HEADER} header from ${caller}`)
    return systemActor(caller)
  }

  return {
    actor: {
      type: 'service_team_user',
      id: user.id,
      name: user.name,
      // One string, as the design has it. Users can have several roles
      role: user.roles.length > 0 ? user.roles.join(', ') : null
    },
    userAgent: user.userAgent || null
  }
}
