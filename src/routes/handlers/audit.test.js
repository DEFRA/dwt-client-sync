import Boom from '@hapi/boom'

const mockLogger = { info: vi.fn(), error: vi.fn(), warn: vi.fn() }

vi.mock('#/common/helpers/logging/logger.js', () => ({
  createLogger: () => mockLogger
}))

vi.mock('#/services/audit-events.js', () => ({
  recordAuditEvent: vi.fn()
}))

const { audited, attachAuditRecord } = await import('./audit.js')
const { recordAuditEvent } = await import('#/services/audit-events.js')

const request = () => ({
  app: {},
  headers: {},
  auth: { credentials: { username: 'caller' } },
  db: {}
})

describe('audited', () => {
  it('records nothing for a handler that starts no audit', async () => {
    const handler = audited(async () => 'done')

    expect(await handler(request(), {})).toBe('done')
    expect(recordAuditEvent).not.toHaveBeenCalled()
  })

  it('records an unknown outcome, and rethrows, when the handler throws after asking CDP', async () => {
    const error = new Error('bug')
    const handler = audited(async (req) => {
      attachAuditRecord(req, 'credential.deleted', {
        id: 'client_1'
      }).cdpAsked = true
      throw error
    })

    await expect(handler(request(), {})).rejects.toBe(error)
    expect(recordAuditEvent).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ outcome: 'unknown' })
    )
  })

  it('records a failure, with its message as the reason, when the handler throws a 4xx', async () => {
    const handler = audited(async (req) => {
      attachAuditRecord(req, 'credential.deleted', { id: 'client_1' })
      throw Boom.conflict('Taken')
    })

    await expect(handler(request(), {})).rejects.toThrow('Taken')
    expect(recordAuditEvent).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ outcome: 'failure', reason: 'Taken' })
    )
  })
})
