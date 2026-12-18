/**
 * What audit events record about a client's secrets: how many it has, and
 * their ids, which name a secret without revealing it. Never a secret value.
 * @typedef {{ id: string, createdAt: string }[] | undefined} SecretsMetadata
 * - A client's secrets' ids and when they were created, when known
 */

/**
 * @param {SecretsMetadata} secrets - The client's secrets
 * @returns {{ id: string, createdAt: string }[]} Them, newest first
 */
function newestFirst(secrets) {
  return [...(secrets ?? [])].sort((a, b) =>
    String(b.createdAt).localeCompare(String(a.createdAt))
  )
}

/**
 * Drops fields that aren't known, so they aren't stored as null.
 * @param {object} fields - The fields
 * @returns {object} Those with a value
 */
export function known(fields) {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  )
}

/**
 * @param {SecretsMetadata} secrets - The client's secrets
 * @returns {number | undefined} How many there are, when known
 */
export function secretCount(secrets) {
  return Array.isArray(secrets) ? secrets.length : undefined
}

/**
 * @param {SecretsMetadata} secrets - The client's secrets
 * @returns {string | undefined} The newest one's id, when known
 */
export function newestSecretId(secrets) {
  return newestFirst(secrets)[0]?.id
}

/**
 * The secret a purge removes. CDP keeps the newest, and Cognito allows a
 * client two secrets, so it's the other one.
 * @param {SecretsMetadata} secrets - The client's secrets
 * @returns {string | undefined} Its id, when there is one
 */
export function olderSecretId(secrets) {
  return newestFirst(secrets)[1]?.id
}
