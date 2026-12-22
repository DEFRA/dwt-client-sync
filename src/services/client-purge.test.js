import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockLogger = vi.hoisted(() => ({
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn()
}))

vi.mock('#/common/helpers/logging/logger.js', () => ({
  createLogger: () => mockLogger
}))

vi.mock('#/common/helpers/cognito-client.js', () => ({
  purgeCognitoCredential: vi.fn()
}))

vi.mock('#/services/client-directory.js', () => ({
  listClients: vi.fn()
}))

const { purgeCognitoCredential } =
  await import('#/common/helpers/cognito-client.js')
const { listClients } = await import('#/services/client-directory.js')
const { PurgeOutcome } = await import('#/domain/client-secrets.js')
const { purgeOldSecret } = await import('./client-purge.js')

const tenantServiceName = 'waste-movement-external-api'
const clientId = 'my_client_id'
const client = { clientId, clientName: 'Test_Client' }
const otherClient = { clientId: 'other_client_id', clientName: 'Other_Client' }

describe('purgeOldSecret', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    listClients.mockResolvedValue([client, otherClient])
    purgeCognitoCredential.mockResolvedValue([client])
  })

  it('purges by name, without a cutoff, after checking the other clients', async () => {
    const outcome = await purgeOldSecret(tenantServiceName, client)

    expect(outcome).toBe(PurgeOutcome.PURGED)
    expect(listClients).toHaveBeenCalledWith(tenantServiceName)
    expect(purgeCognitoCredential).toHaveBeenCalledWith(
      tenantServiceName,
      'Test_Client'
    )
  })

  it('does not purge when another client has exactly the same name', async () => {
    listClients.mockResolvedValue([
      client,
      { ...otherClient, clientName: 'Test_Client' }
    ])

    const outcome = await purgeOldSecret(tenantServiceName, client)

    expect(outcome).toBe(PurgeOutcome.NAME_SHARED)
    expect(purgeCognitoCredential).not.toHaveBeenCalled()
    expect(mockLogger.error).toHaveBeenCalledWith(
      `Not purging client ${clientId}: another client has the same name`
    )
  })

  it('checks the clients it is given, without listing them again', async () => {
    const outcome = await purgeOldSecret(tenantServiceName, client, {
      clients: [client, otherClient]
    })

    expect(outcome).toBe(PurgeOutcome.PURGED)
    expect(listClients).not.toHaveBeenCalled()
    expect(purgeCognitoCredential).toHaveBeenCalledWith(
      tenantServiceName,
      'Test_Client'
    )
  })

  it('does not purge when a client it is given has exactly the same name', async () => {
    const outcome = await purgeOldSecret(tenantServiceName, client, {
      clients: [client, { ...otherClient, clientName: 'Test_Client' }]
    })

    expect(outcome).toBe(PurgeOutcome.NAME_SHARED)
    expect(purgeCognitoCredential).not.toHaveBeenCalled()
  })

  it('does not tell the caller it is asking CDP when the name is shared', async () => {
    const onAskingCdp = vi.fn()

    await purgeOldSecret(tenantServiceName, client, {
      onAskingCdp,
      clients: [client, { ...otherClient, clientName: 'Test_Client' }]
    })

    expect(onAskingCdp).not.toHaveBeenCalled()
  })

  it('tells the caller just before asking CDP to purge', async () => {
    const onAskingCdp = vi.fn()
    purgeCognitoCredential.mockImplementation(async () => {
      expect(onAskingCdp).toHaveBeenCalledOnce()
      return [client]
    })

    await purgeOldSecret(tenantServiceName, client, { onAskingCdp })

    expect(purgeCognitoCredential).toHaveBeenCalledOnce()
  })

  it("purges when another client's name differs only in case, as CDP matches names exactly", async () => {
    listClients.mockResolvedValue([
      client,
      { ...otherClient, clientName: 'test_CLIENT' }
    ])

    const outcome = await purgeOldSecret(tenantServiceName, client)

    expect(outcome).toBe(PurgeOutcome.PURGED)
    expect(purgeCognitoCredential).toHaveBeenCalled()
  })

  it("returns and logs the outcome of CDP's response", async () => {
    purgeCognitoCredential.mockResolvedValue([])

    const outcome = await purgeOldSecret(tenantServiceName, client)

    expect(outcome).toBe(PurgeOutcome.NOT_IN_CDP)
    expect(mockLogger.error).toHaveBeenCalledWith(
      `Purging client ${clientId}: not in CDP`
    )
  })

  it('logs an error when CDP also purges other clients with the name', async () => {
    purgeCognitoCredential.mockResolvedValue([
      { clientId: 'other_client_id', clientName: 'Test_Client' },
      client
    ])

    const outcome = await purgeOldSecret(tenantServiceName, client)

    expect(outcome).toBe(PurgeOutcome.PURGED)
    expect(mockLogger.error).toHaveBeenCalledWith(
      `Purging client ${clientId} also purged 1 other client(s) with the same name`
    )
  })

  it('logs a successful purge', async () => {
    await purgeOldSecret(tenantServiceName, client)

    expect(mockLogger.info).toHaveBeenCalledWith(
      `Purged old client secrets for client ${clientId} of ${tenantServiceName}`
    )
  })

  it.each([
    ['listing the clients', () => listClients],
    ['the purge request', () => purgeCognitoCredential]
  ])('passes on an error from %s', async (_, mock) => {
    const err = new Error('Failed')
    mock().mockRejectedValue(err)

    await expect(purgeOldSecret(tenantServiceName, client)).rejects.toBe(err)
  })
})
