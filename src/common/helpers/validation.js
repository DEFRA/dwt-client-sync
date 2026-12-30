import Joi from 'joi'

export const clientSchema = Joi.object({
  clientName: Joi.string()
    .max(128)
    .pattern(/^[\w.-]+$/)
    .required()
    .messages({
      'string.pattern.base': 'clientName must fit the regex pattern ^[\\w.-]+$',
      'string.max': 'clientName must be 128 characters or fewer'
    })
})

/**
 * 'throw' does not necessarily return an Error type.
 * This helper function checks if a thrown value is an Error
 * returns the .message property if so
 * else coerces the unknown value to a string.
 * @param {unknown} err the result of catch(err)
 * @returns {string} the error.message or String(err)
 */
export function errorMessageOrStringify(err) {
  if (err instanceof Error) {
    return err.message
  }
  return String(err)
}
