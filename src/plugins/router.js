import { health } from '#/routes/health.js'
import { clients } from '#/routes/clients.js'

export const router = {
  plugin: {
    name: 'router',
    /**
     * @param {import('@hapi/hapi').Server} server - The server
     * @param {unknown} _options - The plugin's options
     * @returns {void}
     */
    register: (server, _options) => {
      server.route([health, ...clients])
    }
  }
}
