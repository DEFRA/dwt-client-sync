import Joi from 'joi'

export const convictValidateMongoUri = {
  name: 'mongo-uri',
  /**
   * @param {unknown} value - The configured Mongo URI
   * @returns {void}
   */
  validate: function validateMongoUri(value) {
    const mongodbSchema = Joi.string().uri({
      scheme: ['mongodb']
    })

    Joi.assert(value, mongodbSchema)
  }
}
