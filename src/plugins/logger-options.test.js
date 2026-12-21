import { Writable } from 'node:stream'
import { pino } from 'pino'

describe('#loggerOptions redaction in production', () => {
  let redact

  beforeAll(async () => {
    vi.stubEnv('NODE_ENV', 'production')
    // Production config requires it
    vi.stubEnv('COGNITO_USER_POOL_ID', 'eu-west-2_test')
    vi.resetModules()
    ;({
      loggerOptions: { redact }
    } = await import('#/plugins/logger-options.js'))
  })

  afterAll(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('logs requests without their credentials or the acting user', () => {
    const lines = []
    const logger = pino(
      { redact },
      new Writable({
        write(chunk, _, done) {
          lines.push(JSON.parse(chunk))
          done()
        }
      })
    )

    logger.info({
      req: {
        headers: {
          authorization: 'Bearer token',
          cookie: 'session=1',
          'x-dwt-actor': 'eyJpZCI6ImpvIn0',
          'x-cdp-request-id': 'trace-1'
        }
      }
    })

    expect(lines[0].req.headers).toStrictEqual({
      'x-cdp-request-id': 'trace-1'
    })
  })
})
