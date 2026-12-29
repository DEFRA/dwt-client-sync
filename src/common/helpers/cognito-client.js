import Wreck from '@hapi/wreck'
import { SignatureV4 } from '@aws-sdk/signature-v4'
import { defaultProvider } from '@aws-sdk/credential-provider-node'
import { HttpRequest } from '@smithy/protocol-http'
import { Sha256 } from '@aws-crypto/sha256-js'
import { config } from '#/config.js'
import { createLogger } from '#/common/helpers/logging/logger.js'
import { errorMessageOrStringify } from './validation.js'

const logger = createLogger()
const {
  baseUrl,
  region,
  signerService,
  listClientsPath,
  fetchSingleClientPath,
  createClientsPath,
  rotateClientsPath,
  purgeClientsPath,
  deleteClientsPath,
  protocol
} = config.get('cognito')

const HTTP_STATUS_CODES = Object.freeze({
  OK: 200,
  MULTIPLE_CHOICES: 300,
  BAD_REQUEST: 400,
  SERVER_ERROR: 500,
  TOO_MANY_REQUESTS: 429
})

const PATH_SERVICE_NAME_REPLACMENT = '{service-name}'
// CDP's docs say to allow up to 120 seconds for a response, so this only ends
// a call that will never get one, such as on a connection that dies silently.
// Sync holds its lock while it lists, so a hung list would stop every later
// sync. Wreck applies it to getting the response and to reading its body
// separately, so a call can take up to about 240 seconds
const requestTimeoutMs = 120_000

/**
 * A failed create, rotate, purge or delete request. `outcomeUnknown` is true when CDP may
 * still have made the change (timeout, network error, 5xx or unreadable
 * response), and false when CDP refused the request (4xx), so nothing changed.
 */
class CdpError extends Error {
  /**
   * @param {string} message - What went wrong
   * @param {{ outcomeUnknown: boolean, cause?: unknown }} options - Whether CDP may
   * still have made the change, and what failed
   */
  constructor(message, { outcomeUnknown, cause }) {
    super(message, { cause })
    this.name = 'CdpError'
    this.outcomeUnknown = outcomeUnknown
  }
}

/**
 * A CDP credentials API response.
 * @typedef {object} CdpClientsResponse
 * @property {unknown} [client_details] - The clients CDP returned
 * @property {string | null} [next_token] - The token for the next page
 */

/**
 * An error Wreck throws, with the response details it attaches.
 * @typedef {Error & {
 *   data?: {
 *     isResponseError?: boolean,
 *     headers?: Record<string, unknown>,
 *     payload?: unknown
 *   },
 *   output?: { statusCode?: number }
 * }} WreckError
 */

/**
 * One client, as CDP sends it.
 * @typedef {object} CdpClientDetails
 * @property {string} [client_id] - Cognito's id for the client
 * @property {string} [client_name] - The name it was created with
 * @property {string | null} [client_secret] - Its new secret, when created or rotated
 * @property {({ id?: string, created_at?: string } | null)[]} [client_secrets] - Its secrets' ids and creation times
 */

/**
 * A Cognito client, mapped from CDP's credentials API so nothing else here
 * depends on CDP's shape.
 * @typedef {object} CognitoClient
 * @property {string} clientId - Cognito's id for the client
 * @property {string} clientName - The name it was created with
 * @property {string | null} [clientSecret] - Only sent when a client is created or rotated
 * @property {{ id: string, createdAt: string }[]} [secrets] - The client's
 * secrets, without their values. Only sent when listing clients
 */

/**
 * Maps a single client in a CDP credentials response (snake_case) to a
 * Cognito client, dropping anything else CDP sends.
 * @param {unknown} details - One client, as CDP sends it, which may be
 * missing or not an object
 * @returns {CognitoClient | undefined} undefined when the details can't be
 * read, as they can't be mapped
 */
function fromClientDetails(details) {
  if (!details || typeof details !== 'object') {
    return undefined
  }

  const {
    client_id: clientId,
    client_name: clientName,
    client_secret: clientSecret,
    client_secrets: secrets
  } = /** @type {CdpClientDetails} */ (details)

  if (typeof clientId !== 'string' || typeof clientName !== 'string') {
    return undefined
  }

  // The list returns each secret's id and creation date, never its value
  const mappedSecrets = Array.isArray(secrets)
    ? secrets.flatMap((secret) =>
        secret &&
        typeof secret === 'object' &&
        typeof secret.id === 'string' &&
        typeof secret.created_at === 'string'
          ? [{ id: secret.id, createdAt: secret.created_at }]
          : []
      )
    : undefined

  return {
    clientId,
    clientName,
    ...(clientSecret !== undefined && { clientSecret }),
    ...(mappedSecrets && { secrets: mappedSecrets })
  }
}

/**
 * Maps the clients in a CDP credentials response (snake_case) to Cognito
 * clients, dropping anything else CDP sends.
 * @param {CdpClientsResponse | null | undefined} payload - CDP's response
 * @returns {CognitoClient[] | undefined} undefined when the response has no
 * client details, or any of them isn't an object, as it can't be read
 */
function toCognitoClients(payload) {
  const clientDetails = payload?.client_details
  if (!Array.isArray(clientDetails)) {
    return undefined
  }

  const clients = []
  for (const details of clientDetails) {
    const client = fromClientDetails(details)
    // A client that isn't an object can't be read, so the page can't be trusted
    if (!client) {
      return undefined
    }
    clients.push(client)
  }
  return clients
}

/**
 * Maps CDP's response for the single-client lookup to a Cognito client.
 * @param {CdpClientsResponse | null | undefined} payload - CDP's response
 * @returns {CognitoClient | undefined} undefined when it can't be read
 */
function toCognitoClient(payload) {
  return fromClientDetails(payload?.client_details)
}

/**
 * CDP's reason for an error response: API Gateway sends { message }, and CDP's
 * Lambda sends a plain string. Other bodies aren't logged, as they weren't
 * written by CDP as an error message.
 * @param {unknown} [payload] - The error response's body
 * @returns {string | undefined} The reason, when CDP gave one
 */
function errorReason(payload) {
  if (
    typeof payload === 'object' &&
    payload !== null &&
    'message' in payload &&
    typeof payload.message === 'string'
  ) {
    return payload.message
  }
  if (typeof payload === 'string') {
    return payload
  }
  return undefined
}

/**
 * Describes a CDP error response for the logs: CDP's request ID, which its
 * docs ask us to quote when reporting a failure, and its reason. Only used for
 * error responses, which never hold secrets.
 * @param {Record<string, unknown>} [headers] - The error response's headers
 * @param {unknown} [payload] - The error response's body
 * @returns {string} The request ID and reason, as far as CDP gave them
 */
function describeErrorResponse(headers, payload) {
  const requestId = headers?.['x-amzn-requestid']
  const reason = errorReason(payload)

  return [
    typeof requestId === 'string' && `request ID ${requestId}`,
    reason && `reason: ${reason}`
  ]
    .filter(Boolean)
    .join(', ')
}

/**
 * Sends a signed POST to CDP, throwing a CdpError that says whether CDP may
 * still have acted if the request fails. The response can hold client
 * secrets, so it's never logged.
 * @param {string} action - What the request does, for error messages
 * @param {string} uri - CDP's endpoint
 * @param {{ headers: Record<string, string>, body?: string }} signed - The signed request
 * @param {object} [options] - Extra Wreck options
 * @returns {Promise<CdpClientsResponse>} The response payload
 */
async function postToCdp(action, uri, signed, options = {}) {
  let response
  try {
    response = await Wreck.post(uri, {
      headers: signed.headers,
      json: true,
      payload: signed.body,
      ...options
    })
  } catch (err) {
    // Wreck throws for 4xx/5xx responses as well as timeouts, network and
    // parse errors. Only a 4xx means CDP refused the request
    const error = /** @type {WreckError} */ (err)
    const caughtStatusCode = error.data?.isResponseError
      ? error.output?.statusCode
      : undefined
    const refused =
      caughtStatusCode !== undefined &&
      caughtStatusCode >= HTTP_STATUS_CODES.BAD_REQUEST &&
      caughtStatusCode < HTTP_STATUS_CODES.SERVER_ERROR
    const message = `Failed to ${action} Cognito credentials: ${error.message}`
    const details = error.data?.isResponseError
      ? describeErrorResponse(error.data.headers, error.data.payload)
      : ''
    logger.error(details ? `${message} (${details})` : message)
    throw new CdpError(message, { outcomeUnknown: !refused, cause: err })
  }

  const { statusCode: responseStatusCode } = response.res
  if (
    responseStatusCode === undefined ||
    responseStatusCode < HTTP_STATUS_CODES.OK ||
    responseStatusCode >= HTTP_STATUS_CODES.MULTIPLE_CHOICES
  ) {
    const message = `Failed to ${action} Cognito credentials. Status code: ${responseStatusCode}`
    const details = describeErrorResponse(
      response.res.headers,
      response.payload
    )
    logger.error(details ? `${message} (${details})` : message)
    throw new CdpError(message, { outcomeUnknown: false })
  }

  return response.payload
}

const signer = new SignatureV4({
  credentials: defaultProvider(),
  region,
  service: signerService,
  sha256: Sha256
})

// CDP returns at most 60 clients a page. Its docs say to retry a throttled
// request (429) with a smaller page size, so each retry halves it. Retries are
// counted per page, with a cap for the whole listing
const maxPageSize = 60
const maxThrottledRetriesPerPage = 5
const maxThrottledRetries = 20
const throttledRetryDelayMs = 250

// A guard against pagination that never ends
const maxPages = 1000

/**
 * @param {number} ms - How long to wait
 * @returns {Promise<void>} Resolves after the wait
 */
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Wreck throws a Boom error for a 4xx or 5xx response, marked isResponseError
/**
 * @param {unknown} err - The error Wreck threw
 * @returns {boolean} Whether CDP throttled the request
 */
const isThrottled = (err) => {
  const error = /** @type {WreckError} */ (err)
  return Boolean(
    error.data?.isResponseError &&
    error.output?.statusCode === HTTP_STATUS_CODES.TOO_MANY_REQUESTS
  )
}

/**
 * Gets one page of the clients in a service's user pool.
 * @param {string} serviceName - The service whose user pool holds the clients
 * @param {{ pageSize: number, nextToken: string | null }} page
 * @returns {Promise<CdpClientsResponse>} CDP's response
 */
async function fetchClientsPage(serviceName, { pageSize, nextToken }) {
  const path = listClientsPath.replace(
    PATH_SERVICE_NAME_REPLACMENT,
    serviceName
  )
  const query = {
    page_size: String(pageSize),
    ...(nextToken && { next_token: nextToken })
  }

  // The query string is part of the signature, so the URL must send the same
  // values that were signed
  const requestToSign = new HttpRequest({
    method: 'GET',
    protocol,
    hostname: baseUrl,
    path,
    query,
    headers: {
      host: baseUrl
    }
  })

  const signed = await signer.sign(requestToSign)

  const queryString = Object.entries(query)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&')
  const uri = `${protocol}://${baseUrl}${path}?${queryString}`

  logger.info(`${protocol}://${baseUrl}${path} (page size ${pageSize})`)

  const { res, payload } = await Wreck.get(uri, {
    headers: signed.headers,
    json: true,
    timeout: requestTimeoutMs
  })

  if (res.statusCode !== HTTP_STATUS_CODES.OK) {
    throw new Error(
      `Failed to fetch Cognito credentials. Status code: ${res.statusCode}`
    )
  }

  return payload
}

/**
 * Gets one page, retrying with smaller pages while CDP throttles the request.
 * @param {string} serviceName - The service whose user pool holds the clients
 * @param {{ pageSize: number, nextToken: string | null }} page
 * @param {number} retriesLeft - The retries left for the whole listing
 * @param {number} [attempt] - How many times this page has been retried
 * @returns {Promise<{ payload: CdpClientsResponse, pageSize: number, retriesLeft: number }>}
 * CDP's response, the page size that got it, and the retries still left
 */
async function fetchClientsPageWithRetries(
  serviceName,
  { pageSize, nextToken },
  retriesLeft,
  attempt = 0
) {
  try {
    const payload = await fetchClientsPage(serviceName, { pageSize, nextToken })
    return { payload, pageSize, retriesLeft }
  } catch (err) {
    const canRetry =
      isThrottled(err) &&
      attempt < maxThrottledRetriesPerPage &&
      retriesLeft > 0

    if (!canRetry) {
      logger.error(
        `Failed to fetch Cognito credentials: ${errorMessageOrStringify(err)}`
      )
      throw err
    }

    await wait(throttledRetryDelayMs * 2 ** attempt)

    const smallerPageSize = Math.max(1, Math.floor(pageSize / 2))
    logger.warn(
      `Cognito credentials request throttled, retrying with page size ${smallerPageSize}`
    )

    return fetchClientsPageWithRetries(
      serviceName,
      { pageSize: smallerPageSize, nextToken },
      retriesLeft - 1,
      attempt + 1
    )
  }
}

/**
 * Gets every client in a service's user pool, page by page.
 *
 * Sync treats a client missing from the list as deleted, so this guards
 * against returning part of the list: it throws if a page fails, and returns
 * undefined if a page can't be read or looks cut short.
 * @param {string} serviceName - The service whose user pool holds the clients
 * @returns {Promise<CognitoClient[] | undefined>} Every client, or undefined if
 * the list can't be trusted to be complete
 */
async function allCognitoCredentials(serviceName) {
  logger.info('Fetching all Cognito credentials')

  const clients = []
  const seenTokens = new Set()
  let retriesLeft = maxThrottledRetries
  let pageSize = maxPageSize
  let nextToken = null
  let pages = 0

  do {
    if (pages >= maxPages) {
      throw new Error(
        `Failed to fetch Cognito credentials: more than ${maxPages} pages`
      )
    }

    const result = await fetchClientsPageWithRetries(
      serviceName,
      { pageSize, nextToken },
      retriesLeft
    )
    const { payload, pageSize: pageSizeUsed } = result
    retriesLeft = result.retriesLeft

    const page = toCognitoClients(payload)
    if (!page) {
      return undefined
    }

    // CDP always sends next_token, so a full page without it may be only part
    // of the list. A shorter one is taken as the whole list, as CDP returned
    // before it paginated
    if (!('next_token' in payload) && page.length === pageSizeUsed) {
      logger.error('Cognito credentials page is full but has no next_token')
      return undefined
    }

    clients.push(...page)
    pages++

    // Back towards full pages once CDP stops throttling
    pageSize = Math.min(maxPageSize, pageSizeUsed * 2)
    nextToken = payload.next_token ?? null

    if (seenTokens.has(nextToken)) {
      throw new Error(
        'Failed to fetch Cognito credentials: CDP repeated a pagination token'
      )
    }
    if (nextToken) {
      seenTokens.add(nextToken)
    }
  } while (nextToken)

  logger.info(
    `Successfully fetched all ${clients.length} Cognito credentials in ${pages} page(s)`
  )
  return clients
}

/**
 * @param {string} serviceName - The service whose user pool holds the clients
 * @param {string} newClientName - The new client's name
 * @returns {Promise<CognitoClient[] | undefined>} The clients CDP created, which
 * is just this one, with its secret when CDP returns it. undefined when the
 * response can't be read
 */
async function createCognitoCredential(serviceName, newClientName) {
  logger.info('Creating new Cognito credentials')

  const path = createClientsPath.replace(
    PATH_SERVICE_NAME_REPLACMENT,
    serviceName
  )

  const requestToSign = new HttpRequest({
    method: 'POST',
    protocol,
    hostname: baseUrl,
    path,
    headers: {
      host: baseUrl,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      client_names: [newClientName]
    })
  })

  const signed = await signer.sign(requestToSign)

  const uri = `${protocol}://${baseUrl}${path}`

  logger.info(uri)

  const payload = await postToCdp('create', uri, signed, {
    timeout: requestTimeoutMs
  })

  logger.info(
    'Successfully created Cognito credentials from the backend service.'
  )

  return toCognitoClients(payload)
}

/**
 * @param {string} serviceName - The service whose user pool holds the clients
 * @param {string} clientName - The client's name, as CDP rotates by name
 * @returns {Promise<CognitoClient[] | undefined>} Every client rotated, with its new secret
 */
async function rotateCognitoCredential(serviceName, clientName) {
  logger.info('Rotating Cognito credentials')

  const path = rotateClientsPath.replace(
    PATH_SERVICE_NAME_REPLACMENT,
    encodeURIComponent(serviceName)
  )

  // The body is signed as a string: SigV4 only hashes string or binary
  // bodies, and API Gateway checks the hash against what's actually sent
  const requestToSign = new HttpRequest({
    method: 'POST',
    protocol,
    hostname: baseUrl,
    path,
    headers: {
      host: baseUrl,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      client_names: [clientName]
    })
  })

  const signed = await signer.sign(requestToSign)

  const uri = `${protocol}://${baseUrl}${path}`

  logger.info(uri)

  const payload = await postToCdp('rotate', uri, signed, {
    timeout: requestTimeoutMs
  })

  logger.info('Successfully rotated Cognito credentials')

  return toCognitoClients(payload)
}

/**
 * Removes a client's older secrets, keeping its newest. CDP purges by name,
 * so it acts on every client with that name.
 * @param {string} serviceName - The service whose user pool holds the clients
 * @param {string} clientName - The client's name, as CDP purges by name
 * @returns {Promise<CognitoClient[] | undefined>} Every client CDP processed,
 * without secrets
 */
async function purgeCognitoCredential(serviceName, clientName) {
  logger.info('Purging old Cognito credentials')

  const path = purgeClientsPath.replace(
    PATH_SERVICE_NAME_REPLACMENT,
    encodeURIComponent(serviceName)
  )

  const requestToSign = new HttpRequest({
    method: 'POST',
    protocol,
    hostname: baseUrl,
    path,
    headers: {
      host: baseUrl,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      client_names: [clientName]
    })
  })

  const signed = await signer.sign(requestToSign)

  const uri = `${protocol}://${baseUrl}${path}`

  logger.info(uri)

  const payload = await postToCdp('purge', uri, signed, {
    timeout: requestTimeoutMs
  })

  logger.info('Successfully purged old Cognito credentials')

  return toCognitoClients(payload)
}

/**
 * Deletes a client. CDP deletes by name, so it acts on every client with that
 * name.
 * @param {string} serviceName - The service whose user pool holds the clients
 * Throws a CdpError if the request fails, or if CDP's reply isn't the empty
 * list it sends once deleted, as CDP may not have deleted it.
 * @param {string} clientName - The client's name, as CDP deletes by name
 * @returns {Promise<void>}
 */
async function deleteCognitoCredential(serviceName, clientName) {
  logger.info('Deleting Cognito credentials')

  const path = deleteClientsPath.replace(
    '{service_name}',
    encodeURIComponent(serviceName)
  )

  const requestToSign = new HttpRequest({
    method: 'POST',
    protocol,
    hostname: baseUrl,
    path,
    headers: {
      host: baseUrl,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      client_names: [clientName]
    })
  })

  const signed = await signer.sign(requestToSign)

  const uri = `${protocol}://${baseUrl}${path}`

  logger.info(uri)

  const payload = await postToCdp('delete', uri, signed, {
    timeout: requestTimeoutMs
  })

  // A deletion lists no clients. Any other reply is one we can't read, so the
  // client may or may not have been deleted
  if (toCognitoClients(payload)?.length !== 0) {
    const message =
      'Failed to delete Cognito credentials: CDP returned an unexpected response'
    logger.error(message)
    throw new CdpError(message, { outcomeUnknown: true })
  }

  logger.info('Successfully deleted Cognito credentials')
}

/**
 * Fetches information about a single client by clientId.
 * @param {string} serviceName - The service whose user pool holds the clients
 * @param {string} clientId - The client's id
 * @returns {Promise<CognitoClient | undefined>} The Cognito client with the given
 * id, or undefined when the response can't be read
 */
async function getCognitoCredential(serviceName, clientId) {
  const path = fetchSingleClientPath
    .replace('{service_name}', encodeURIComponent(serviceName))
    .replace('{client_id}', encodeURIComponent(clientId))

  const requestToSign = new HttpRequest({
    method: 'GET',
    protocol,
    hostname: baseUrl,
    path,
    headers: {
      host: baseUrl,
      'content-type': 'application/json'
    }
  })

  const signed = await signer.sign(requestToSign)

  const uri = `${protocol}://${baseUrl}${path}`

  logger.info(uri)

  const { res, payload } = await Wreck.get(uri, {
    headers: signed.headers,
    json: true,
    timeout: requestTimeoutMs
  })

  const client = toCognitoClient(payload)

  if (
    res.statusCode === undefined ||
    res.statusCode < HTTP_STATUS_CODES.OK ||
    res.statusCode >= HTTP_STATUS_CODES.MULTIPLE_CHOICES
  ) {
    const message = `Failed to fetch Cognito client. Status code: ${res.statusCode}`
    logger.error(message)
    throw new Error(message)
  }

  logger.info('Successfully fetched one Cognito client')

  return client
}

export {
  allCognitoCredentials,
  getCognitoCredential,
  createCognitoCredential,
  rotateCognitoCredential,
  purgeCognitoCredential,
  deleteCognitoCredential,
  CdpError
}
