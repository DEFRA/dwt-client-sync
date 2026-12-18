import { config } from '#/config.js'
import { createLogger } from '#/common/helpers/logging/logger.js'

const logger = createLogger()

/**
 * Stores an audit event. Never throws: the action has already happened, so a
 * failure to record it mustn't make it look as if it didn't. A failure is
 * logged as an error, with what happened, so it's still in the logs.
 * @param {import('mongodb').Db} db - The db
 * @param {object} event - The event, from buildAuditEvent
 * @returns {Promise<boolean>} Whether it was stored
 */
export async function recordAuditEvent(db, event) {
  try {
    await db.collection(config.get('audit.collectionName')).insertOne(event)
    return true
  } catch (err) {
    const { event_id: eventId, action, outcome, target } = event
    logger.error(
      `Failed to store audit event ${eventId} (${action}, ${outcome}, client ${target.id ?? target.name}): ${err.message}`
    )
    return false
  }
}
