import cron from 'node-cron'
import { createLogger } from '#/common/helpers/logging/logger.js'
import { sync } from '#/services/client-sync.js'
import { config } from '#/config.js'

const logger = createLogger()

/**
 * Syncs once when the service starts, logging rather than throwing if it
 * fails, so the service still starts.
 * @param {import('mongodb').Db} db - The service's database
 * @param {import('mongo-locks').LockManager} locker - Stops two instances syncing at once
 * @returns {Promise<void>}
 */
async function syncOnStartup(db, locker) {
  try {
    logger.info(await sync(db, locker))
  } catch (err) {
    logger.error(
      `Startup client sync failed: ${err instanceof Error ? err.message : String(err)}`
    )
  }
}

export const scheduledClientSync = {
  plugin: {
    name: 'scheduled-client-sync',
    /**
     * @param {import('@hapi/hapi').Server} server - The server
     * @returns {void}
     */
    register(server) {
      const { syncSchedule, syncOnStartup: shouldSyncOnStartup } =
        config.get('cognito')

      const { db, locker } = /** @type {import('#/types.js').AppServer} */ (
        server
      )

      // In the background, so a slow sync doesn't hold up the server starting
      if (shouldSyncOnStartup) {
        server.events.on('start', () => {
          syncOnStartup(db, locker)
        })
      }

      cron.schedule(
        syncSchedule,
        async () => {
          logger.info(`Scheduled client sync starting`)

          try {
            const results = await sync(db, locker)
            logger.info(results)
          } catch (err) {
            logger.error(
              `Scheduled client sync failed: ${err instanceof Error ? err.message : String(err)}`
            )
          }

          logger.info(`Scheduled client sync finished`)
        },
        { noOverlap: true, name: 'client-sync-schedule' }
      )
    }
  }
}
