import { Collection } from 'mongodb'

const mockLogger = {
  info: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  warn: vi.fn()
}

vi.mock('#/common/helpers/logging/logger.js', () => ({
  createLogger: () => mockLogger
}))

const { MockCdpError } = vi.hoisted(() => ({
  MockCdpError: class extends Error {
    constructor(message, { outcomeUnknown }) {
      super(message)
      this.outcomeUnknown = outcomeUnknown
    }
  }
}))

vi.mock('#/common/helpers/cognito-client.js', () => ({
  allCognitoCredentials: vi.fn().mockResolvedValue([]),
  createCognitoCredential: vi.fn(),
  rotateCognitoCredential: vi.fn(),
  purgeCognitoCredential: vi.fn(),
  deleteCognitoCredential: vi.fn(),
  getCognitoCredential: vi.fn(),
  CdpError: MockCdpError
}))

vi.mock('#/services/client-directory.js', () => ({
  listClients: vi.fn().mockResolvedValue([])
}))

const adminUi = 'digital-waste-tracking-admin-ui'
const tenantServiceName = 'waste-movement-external-api'
const clientId = 'client_1'
const clientName = 'Acme_Waste'
const oldSecret = { id: 'secret-old', createdAt: '2026-09-01T10:00:00Z' }
const newerSecret = { id: 'secret-newer', createdAt: '2026-10-01T10:00:00Z' }
const newSecret = { id: 'secret-new', createdAt: '2026-12-18T10:00:00Z' }
const secretValue = 'the-new-secret-value'

const user = {
  id: 'jo.bloggs@defra.onmicrosoft.com',
  name: 'Jo Bloggs',
  roles: ['credentials.admin', 'reports.viewer'],
  userAgent: 'Mozilla/5.0 (Macintosh) Safari/605.1.15'
}

/**
 * @param {object} value - What to put in the header
 * @returns {string} The x-dwt-actor header, as the admin UI sends it
 */
const actorHeader = (value) =>
  Buffer.from(JSON.stringify(value)).toString('base64url')

const asCaller = (username) => ({
  strategy: 'basic',
  credentials: { username }
})

describe('Audit events', () => {
  let server
  let cognito
  let listClients
  let replaceService

  beforeAll(async () => {
    cognito = await import('#/common/helpers/cognito-client.js')
    ;({ listClients } = await import('#/services/client-directory.js'))
    replaceService = await import('#/services/client-replace.js')
    const { createServer } = await import('#/server.js')

    server = await createServer()
    await server.initialize()
  })

  afterAll(async () => {
    await server.stop()
  })

  beforeEach(async () => {
    await server.db.collection('clients').deleteMany({})
    await server.db.collection('audit-events').deleteMany({})
    await server.db.collection('clients').insertOne({
      clientId,
      clientName,
      tenantServiceName,
      secrets: [oldSecret, newerSecret]
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  const auditEvents = () =>
    server.db
      .collection('audit-events')
      .find({}, { projection: { _id: 0 } })
      .toArray()

  const onlyEvent = async () => {
    const events = await auditEvents()
    expect(events).toHaveLength(1)
    return events[0]
  }

  const inject = ({ method = 'POST', path = '', payload, headers } = {}) =>
    server.inject({
      method,
      url: `/clients/${tenantServiceName}${path}`,
      auth: asCaller(adminUi),
      headers: { 'x-dwt-actor': actorHeader(user), ...headers },
      payload
    })

  describe('adding a secret (rotate)', () => {
    beforeEach(() => {
      cognito.rotateCognitoCredential.mockResolvedValue([
        { clientId, clientName, clientSecret: secretValue }
      ])
      cognito.getCognitoCredential.mockResolvedValue({
        secrets: [newerSecret, newSecret]
      })
    })

    it('records who added which secret, and the counts either side', async () => {
      const response = await inject({ path: `/${clientId}/rotate` })

      expect(response.statusCode).toBe(200)
      const event = await onlyEvent()

      expect(event).toStrictEqual({
        event_id: expect.stringMatching(/^[\da-f-]{36}$/),
        version: 1,
        occurred_at: expect.any(Date),
        action: 'credential.secret_added',
        outcome: 'success',
        scope: { software_provider: { id: clientId, name: clientName } },
        actor: {
          type: 'service_team_user',
          id: user.id,
          name: user.name,
          role: 'credentials.admin, reports.viewer'
        },
        target: { type: 'credential', id: clientId, name: clientName },
        context: {
          service_name: 'dwt-client-sync',
          environment: 'local',
          service_version: null,
          ip_address: null,
          user_agent: user.userAgent,
          trace_id: null
        },
        details: {
          previous: { client_secret_count: 2 },
          new: { client_secret_count: 2, secret_ref: newSecret.id }
        }
      })
    })

    it('never stores the secret', async () => {
      await inject({ path: `/${clientId}/rotate` })

      expect(JSON.stringify(await auditEvents())).not.toContain(secretValue)
    })

    it('records an unknown outcome, with the reason, when CDP may have rotated', async () => {
      cognito.rotateCognitoCredential.mockRejectedValue(
        new MockCdpError('timed out', { outcomeUnknown: true })
      )

      const response = await inject({ path: `/${clientId}/rotate` })

      expect(response.statusCode).toBe(502)
      const event = await onlyEvent()
      expect(event.outcome).toBe('unknown')
      expect(event.reason).toMatch(/^Rotation outcome unknown/)
      expect(event.details).toStrictEqual({
        previous: { client_secret_count: 2 },
        new: {}
      })
    })

    it('records equal counts when CDP refuses, as nothing was added', async () => {
      cognito.rotateCognitoCredential.mockRejectedValue(
        new MockCdpError('refused', { outcomeUnknown: false })
      )

      const response = await inject({ path: `/${clientId}/rotate` })

      expect(response.statusCode).toBe(502)
      expect(await onlyEvent()).toMatchObject({
        outcome: 'failure',
        details: {
          previous: { client_secret_count: 2 },
          new: { client_secret_count: 2 }
        }
      })
    })

    it('records the request trace id', async () => {
      await inject({
        path: `/${clientId}/rotate`,
        headers: { 'x-cdp-request-id': 'trace-123' }
      })

      expect((await onlyEvent()).context.trace_id).toBe('trace-123')
    })

    it('records unknown for an unexpected error once CDP was asked', async () => {
      const rotateService = await import('#/services/client-rotate.js')
      vi.spyOn(rotateService, 'rotateSecret').mockRejectedValue(
        new Error('bug')
      )

      const response = await inject({ path: `/${clientId}/rotate` })

      expect(response.statusCode).toBe(500)
      expect((await onlyEvent()).outcome).toBe('unknown')
    })

    it.each(['purge', 'replace'])(
      'records a failure for a %s whose client listing fails, before CDP is asked',
      async (path) => {
        listClients.mockRejectedValueOnce(new Error('TooManyRequests'))

        const response = await inject({ path: `/${clientId}/${path}` })

        expect(response.statusCode).toBe(500)
        expect((await onlyEvent()).outcome).toBe('failure')
        expect(cognito.purgeCognitoCredential).not.toHaveBeenCalled()
        expect(cognito.rotateCognitoCredential).not.toHaveBeenCalled()
      }
    )

    it('records a failure for an unexpected error before CDP was asked', async () => {
      const clientService = await import('#/services/clients.js')
      vi.spyOn(clientService, 'findClient').mockRejectedValue(
        new Error('Mongo down')
      )

      const response = await inject({ path: `/${clientId}/rotate` })

      expect(response.statusCode).toBe(500)
      expect(await onlyEvent()).toMatchObject({
        outcome: 'failure',
        reason: 'An internal server error occurred'
      })
    })

    it('records the event even when the caller has gone', async () => {
      let finishRotate
      cognito.rotateCognitoCredential.mockReturnValue(
        new Promise((resolve) => {
          finishRotate = resolve
        })
      )

      // The caller gives up while CDP is still rotating
      const injected = server.inject({
        method: 'POST',
        url: `/clients/${tenantServiceName}/${clientId}/rotate`,
        auth: asCaller(adminUi),
        headers: { 'x-dwt-actor': actorHeader(user) },
        simulate: { close: true }
      })
      await vi.waitFor(() =>
        expect(cognito.rotateCognitoCredential).toHaveBeenCalled()
      )
      finishRotate([{ clientId, clientName, clientSecret: secretValue }])
      await injected

      await vi.waitFor(async () => expect(await auditEvents()).toHaveLength(1))
      expect((await onlyEvent()).outcome).toBe('success')
    })

    it('records a failure for a client it does not have', async () => {
      const response = await inject({ path: '/someone_else/rotate' })

      expect(response.statusCode).toBe(404)
      const event = await onlyEvent()
      expect(event).toMatchObject({
        action: 'credential.secret_added',
        outcome: 'failure',
        target: { type: 'credential', id: 'someone_else', name: null }
      })
      expect(event.reason).toMatch(/not found/)
    })
  })

  describe('removing an old secret (purge)', () => {
    it('records which secret went, and how many are left', async () => {
      cognito.purgeCognitoCredential.mockResolvedValue([
        { clientId, clientName }
      ])
      cognito.getCognitoCredential.mockResolvedValue({ secrets: [newerSecret] })

      const response = await inject({ path: `/${clientId}/purge` })

      expect(response.statusCode).toBe(204)
      const event = await onlyEvent()
      expect(event).toMatchObject({
        action: 'credential.secret_removed',
        outcome: 'success',
        details: {
          previous: { client_secret_count: 2, secret_ref: oldSecret.id },
          new: { client_secret_count: 1 }
        }
      })
    })
  })

  describe('replacing a secret', () => {
    it('records the old secrets and the new one', async () => {
      const { ReplaceOutcome } = await import('#/domain/client-secrets.js')
      vi.spyOn(replaceService, 'replaceSecret').mockResolvedValue({
        outcome: ReplaceOutcome.REPLACED,
        rotatedClient: { clientId, clientName, clientSecret: secretValue }
      })
      cognito.getCognitoCredential.mockResolvedValue({ secrets: [newSecret] })

      const response = await inject({ path: `/${clientId}/replace` })

      expect(response.statusCode).toBe(200)
      const event = await onlyEvent()
      expect(event).toMatchObject({
        action: 'credential.secret_replaced',
        outcome: 'success',
        details: {
          previous: { secret_ref: newerSecret.id },
          new: { secret_ref: newSecret.id }
        }
      })
    })

    it('records a failure when the old secret was kept', async () => {
      const { ReplaceOutcome } = await import('#/domain/client-secrets.js')
      vi.spyOn(replaceService, 'replaceSecret').mockResolvedValue({
        outcome: ReplaceOutcome.OLD_SECRET_KEPT,
        rotatedClient: { clientId, clientName, clientSecret: secretValue }
      })
      cognito.getCognitoCredential.mockResolvedValue({
        secrets: [oldSecret, newSecret]
      })

      const response = await inject({ path: `/${clientId}/replace` })

      expect(response.statusCode).toBe(502)
      const event = await onlyEvent()
      expect(event).toMatchObject({
        outcome: 'failure',
        reason: expect.any(String),
        details: {
          previous: { secret_ref: newerSecret.id },
          new: { secret_ref: newSecret.id }
        }
      })
      expect(JSON.stringify(event)).not.toContain(secretValue)
    })

    it('never records the old secret as still the only one once a new one is issued', async () => {
      const { ReplaceOutcome } = await import('#/domain/client-secrets.js')
      vi.spyOn(replaceService, 'replaceSecret').mockResolvedValue({
        outcome: ReplaceOutcome.OLD_SECRET_KEPT,
        rotatedClient: { clientId, clientName, clientSecret: secretValue }
      })
      cognito.getCognitoCredential.mockRejectedValue(new Error('CDP down'))

      await inject({ path: `/${clientId}/replace` })

      expect((await onlyEvent()).details).toStrictEqual({
        previous: { secret_ref: newerSecret.id },
        new: { secret_ref: null }
      })
    })
  })

  describe('deleting', () => {
    it('records what the provider was before it went', async () => {
      listClients.mockResolvedValue([{ clientId, clientName }])
      cognito.deleteCognitoCredential.mockResolvedValue()

      const response = await inject({ method: 'DELETE', path: `/${clientId}` })

      expect(response.statusCode).toBe(204)
      const event = await onlyEvent()
      expect(event).toMatchObject({
        action: 'credential.deleted',
        outcome: 'success',
        target: { id: clientId, name: clientName },
        details: {
          previous: { name: clientName, client_secret_count: 2 },
          new: {}
        }
      })
    })

    it('records a failure when another client has the same name', async () => {
      listClients.mockResolvedValue([
        { clientId, clientName },
        { clientId: 'client_2', clientName }
      ])

      const response = await inject({ method: 'DELETE', path: `/${clientId}` })

      expect(response.statusCode).toBe(409)
      // Nothing changed, so the state after is the state before
      expect(await onlyEvent()).toMatchObject({
        outcome: 'failure',
        reason: 'Another client has the same name, so nothing was deleted',
        details: {
          previous: { name: clientName, client_secret_count: 2 },
          new: { name: clientName, client_secret_count: 2 }
        }
      })
    })
  })

  describe('creating', () => {
    const payload = { clientName: 'New_Provider' }

    beforeEach(() => {
      listClients.mockResolvedValue([])
    })

    it('records the new client and the name asked for', async () => {
      cognito.createCognitoCredential.mockResolvedValue([
        {
          clientId: 'client_new',
          clientName: 'New_Provider',
          clientSecret: secretValue
        }
      ])
      cognito.getCognitoCredential.mockResolvedValue({ secrets: [newSecret] })

      const response = await inject({ payload })

      expect(response.statusCode).toBe(200)
      const event = await onlyEvent()
      expect(event).toMatchObject({
        action: 'credential.created',
        outcome: 'success',
        scope: {
          software_provider: { id: 'client_new', name: 'New_Provider' }
        },
        target: { id: 'client_new', name: 'New_Provider' },
        details: { previous: {}, new: { name: 'New_Provider' } }
      })
      expect(JSON.stringify(event)).not.toContain(secretValue)
    })

    it('records a failure without a client id when CDP refuses', async () => {
      cognito.createCognitoCredential.mockRejectedValue(
        new MockCdpError('refused', { outcomeUnknown: false })
      )

      const response = await inject({ payload })

      expect(response.statusCode).toBe(502)
      const event = await onlyEvent()
      expect(event).toMatchObject({
        outcome: 'failure',
        target: { id: null, name: 'New_Provider' },
        details: { previous: {}, new: {} }
      })
    })

    it('records an unknown outcome without a client id when CDP may have created', async () => {
      cognito.createCognitoCredential.mockRejectedValue(
        new MockCdpError('timed out', { outcomeUnknown: true })
      )

      const response = await inject({ payload })

      expect(response.statusCode).toBe(502)
      expect(await onlyEvent()).toMatchObject({
        outcome: 'unknown',
        reason: expect.any(String),
        scope: { software_provider: { id: null, name: 'New_Provider' } },
        target: { id: null, name: 'New_Provider' },
        details: { previous: {}, new: {} }
      })
    })

    it('records nothing for a request that fails validation', async () => {
      const response = await inject({ payload: { clientName: 'no spaces' } })

      expect(response.statusCode).toBe(400)
      expect(await auditEvents()).toStrictEqual([])
    })
  })

  describe('viewing', () => {
    it('records who viewed which client', async () => {
      const response = await inject({ path: `/${clientId}/viewed` })

      expect(response.statusCode).toBe(204)
      expect(await onlyEvent()).toMatchObject({
        action: 'credential.viewed',
        outcome: 'success',
        actor: { type: 'service_team_user', id: user.id, name: user.name },
        target: { type: 'credential', id: clientId, name: clientName },
        details: { previous: {}, new: {} }
      })
    })

    it('records every view, even straight after another', async () => {
      await inject({ path: `/${clientId}/viewed` })
      await inject({ path: `/${clientId}/viewed` })

      expect(await auditEvents()).toHaveLength(2)
    })

    it('records which secret was seen, by the id the admin UI sends', async () => {
      const response = await inject({
        path: `/${clientId}/secret-viewed`,
        payload: { secretId: newSecret.id }
      })

      expect(response.statusCode).toBe(204)
      expect(await onlyEvent()).toMatchObject({
        action: 'credential.secret_viewed',
        outcome: 'success',
        actor: { id: user.id },
        target: { id: clientId, name: clientName },
        details: { previous: {}, new: { secret_ref: newSecret.id } }
      })
    })

    it("records a secret view without a secret when its id isn't known", async () => {
      await inject({ path: `/${clientId}/secret-viewed` })

      expect(await onlyEvent()).toMatchObject({
        details: { previous: {}, new: { secret_ref: null } }
      })
    })

    it.each([
      { name: 'not a string', payload: { secretId: 42 } },
      { name: 'too long', payload: { secretId: 'x'.repeat(129) } },
      {
        name: 'sent with another field',
        payload: { secretId: newSecret.id, extra: true },
        secretRef: newSecret.id
      }
    ])(
      'records a secret view when its secret id is $name',
      async ({ payload, secretRef = null }) => {
        const response = await inject({
          path: `/${clientId}/secret-viewed`,
          payload
        })

        expect(response.statusCode).toBe(204)
        expect(await onlyEvent()).toMatchObject({
          details: { new: { secret_ref: secretRef } }
        })
      }
    )

    // A secret is shown even when saving its new client failed
    it('records a secret view of a client that is not stored, without its name', async () => {
      const response = await inject({
        path: '/client_unknown/secret-viewed',
        payload: { secretId: newSecret.id }
      })

      expect(response.statusCode).toBe(204)
      expect(await onlyEvent()).toMatchObject({
        target: { id: 'client_unknown', name: null },
        details: { new: { secret_ref: newSecret.id } }
      })
    })

    it.each(['viewed', 'secret-viewed'])(
      'still records a %s view, without the name, when looking the client up fails',
      async (path) => {
        vi.spyOn(Collection.prototype, 'findOne').mockRejectedValueOnce(
          new Error('Mongo is down')
        )

        const response = await inject({ path: `/${clientId}/${path}` })

        expect(response.statusCode).toBe(204)
        expect(await onlyEvent()).toMatchObject({
          target: { id: clientId, name: null }
        })
        expect(mockLogger.error).toHaveBeenCalledWith(
          expect.stringContaining('Mongo is down')
        )
      }
    )

    it.each(['viewed', 'secret-viewed'])(
      'refuses a %s call without a user, and records nothing',
      async (path) => {
        const response = await server.inject({
          method: 'POST',
          url: `/clients/${tenantServiceName}/${clientId}/${path}`,
          auth: asCaller(adminUi)
        })

        expect(response.statusCode).toBe(400)
        expect(await auditEvents()).toHaveLength(0)
      }
    )

    it('refuses a user named by a service other than the admin UI', async () => {
      const response = await server.inject({
        method: 'POST',
        url: `/clients/${tenantServiceName}/${clientId}/viewed`,
        auth: asCaller('another-service'),
        headers: { 'x-dwt-actor': actorHeader(user) }
      })

      expect(response.statusCode).toBe(400)
      expect(await auditEvents()).toHaveLength(0)
    })

    it('records no client view for a client that is not stored', async () => {
      const response = await inject({ path: '/client_unknown/viewed' })

      expect(response.statusCode).toBe(404)
      expect(await auditEvents()).toHaveLength(0)
    })
  })

  describe('who the actor is', () => {
    beforeEach(() => {
      cognito.purgeCognitoCredential.mockResolvedValue([
        { clientId, clientName }
      ])
      cognito.getCognitoCredential.mockResolvedValue({ secrets: [newerSecret] })
    })

    const purgeAs = (caller, headers) =>
      server.inject({
        method: 'POST',
        url: `/clients/${tenantServiceName}/${clientId}/purge`,
        auth: asCaller(caller),
        headers
      })

    it('ignores the header from any other service, which is recorded as the actor', async () => {
      await purgeAs('waste-movement-external-api', {
        'x-dwt-actor': actorHeader(user)
      })

      const event = await onlyEvent()
      expect(event.actor).toStrictEqual({
        type: 'system',
        id: 'waste-movement-external-api',
        name: 'waste-movement-external-api',
        role: null
      })
      expect(event.context.user_agent).toBeNull()
      expect(mockLogger.warn).toHaveBeenCalledWith(
        'Ignored the x-dwt-actor header from waste-movement-external-api'
      )
    })

    it('records the admin UI itself when it names no user', async () => {
      await purgeAs(adminUi)

      expect((await onlyEvent()).actor).toStrictEqual({
        type: 'system',
        id: adminUi,
        name: adminUi,
        role: null
      })
    })

    it.each([
      ['not base64 JSON', '%%%'],
      ['without an id', actorHeader({ name: 'Jo' })]
    ])('ignores a header that is %s', async (_, header) => {
      await purgeAs(adminUi, { 'x-dwt-actor': header })

      expect((await onlyEvent()).actor.type).toBe('system')
      expect(mockLogger.warn).toHaveBeenCalledWith(
        `Ignored an unreadable x-dwt-actor header from ${adminUi}`
      )
    })

    it('accepts a header with fields it does not know, and a single role', async () => {
      await purgeAs(adminUi, {
        'x-dwt-actor': actorHeader({
          ...user,
          email: 'jo@example.com',
          roles: 'credentials.admin'
        })
      })

      expect((await onlyEvent()).actor).toStrictEqual({
        type: 'service_team_user',
        id: user.id,
        name: user.name,
        role: 'credentials.admin'
      })
    })

    it('records no role when the user has none', async () => {
      await purgeAs(adminUi, {
        'x-dwt-actor': actorHeader({ ...user, roles: [] })
      })

      expect((await onlyEvent()).actor.role).toBeNull()
    })
  })

  describe('when the event cannot be stored', () => {
    it('still succeeds, and logs the failure', async () => {
      cognito.purgeCognitoCredential.mockResolvedValue([
        { clientId, clientName }
      ])
      cognito.getCognitoCredential.mockResolvedValue({ secrets: [newerSecret] })
      vi.spyOn(Collection.prototype, 'insertOne').mockRejectedValueOnce(
        new Error('Mongo down')
      )

      const response = await inject({ path: `/${clientId}/purge` })

      expect(response.statusCode).toBe(204)
      // The whole event, so who did what is still on record
      const [line] = mockLogger.error.mock.calls.at(-1)
      expect(line).toMatch(
        /^Failed to store audit event: Mongo down\. The event: /
      )
      expect(JSON.parse(line.split('The event: ')[1])).toMatchObject({
        action: 'credential.secret_removed',
        outcome: 'success',
        actor: { type: 'service_team_user', id: user.id },
        target: { id: clientId }
      })
    })
  })

  it('records nothing for a sync', async () => {
    await server.inject({
      method: 'POST',
      url: '/clients/sync',
      auth: asCaller(adminUi)
    })

    expect(await auditEvents()).toStrictEqual([])
  })

  it('refuses a second event with the same id', async () => {
    const event = { event_id: 'same', occurred_at: new Date() }
    const collection = server.db.collection('audit-events')

    await collection.insertOne({ ...event })

    await expect(collection.insertOne({ ...event })).rejects.toThrow(
      /duplicate key/
    )
  })
})
