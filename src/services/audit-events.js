import { config } from '#/config.js'

/**
 * Stores an audit event. Events are only ever added: nothing updates or
 * deletes one.
 * @param {import('mongodb').Db} db - The db
 * @param {object} event - The event, from buildAuditEvent
 * @returns {Promise<void>}
 */
export async function recordAuditEvent(db, event) {
  await db.collection(config.get('audit.collectionName')).insertOne(event)
}
