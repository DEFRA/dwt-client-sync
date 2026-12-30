import { MongoClient } from 'mongodb'
import { LockManager } from 'mongo-locks'

import { config } from '#/config.js'

export const mongoDb = {
  plugin: {
    name: 'mongodb',
    version: '1.0.0',
    /**
     * @param {import('@hapi/hapi').Server} server - The server
     * @param {{
     *   mongoUrl: string,
     *   databaseName: string,
     *   collectionName: string,
     *   mongoOptions: import('mongodb').MongoClientOptions
     * }} options - The mongo config
     * @returns {Promise<void>}
     */
    register: async function (server, options) {
      server.logger.info('Setting up MongoDb')

      const client = await MongoClient.connect(options.mongoUrl, {
        ...options.mongoOptions
      })

      const databaseName = options.databaseName
      const db = client.db(databaseName)
      const locker = new LockManager(db.collection('mongo-locks'))

      // LockManager kicks off index creation without awaiting it, which can
      // reject out-of-band (unhandled) if the client closes mid-build
      await /** @type {{ ready: Promise<unknown> }} */ (
        /** @type {unknown} */ (locker)
      ).ready

      await createIndexes(db, options)

      server.logger.info(`MongoDb connected to ${databaseName}`)

      server.decorate('server', 'mongoClient', client)
      server.decorate('server', 'db', db)
      server.decorate('server', 'locker', locker)
      server.decorate('request', 'db', () => db, { apply: true })
      server.decorate('request', 'locker', () => locker, { apply: true })

      server.events.on('stop', async () => {
        server.logger.info('Closing Mongo client')
        try {
          await client.close(true)
        } catch (e) {
          server.logger.error(e, 'failed to close mongo client')
        }
      })
    }
  }
}

/**
 * Creates the indexes the locks, the stored clients and the audit events
 * need, if they're missing. An event's id is unique, and a credential's
 * history (DWTSPI-596) is read newest first.
 * @param {import('mongodb').Db} db - The service's database
 * @param {{ collectionName: string }} options - The plugin's options, naming
 * the clients' collection
 * @returns {Promise<void>}
 */
async function createIndexes(db, options) {
  await db.collection('mongo-locks').createIndex({ id: 1 })
  await db
    .collection(options.collectionName)
    .createIndex({ tenantServiceName: 1, clientId: 1 }, { unique: true })

  const auditEvents = db.collection(config.get('audit.collectionName'))
  await auditEvents.createIndex({ event_id: 1 }, { unique: true }, {})
  await auditEvents.createIndex({ 'target.id': 1, occurred_at: -1 })
}
