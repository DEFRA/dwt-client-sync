/** @type {import('@hapi/hapi').ServerRoute} */
export const health = {
  method: 'GET',
  path: '/health',
  // Health checks don't send credentials
  options: { auth: false },
  /** @type {import('@hapi/hapi').Lifecycle.Method} */
  handler: (_request, h) => h.response({ message: 'success' })
}
