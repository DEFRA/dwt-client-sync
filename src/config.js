import convict from 'convict'
import convictFormatWithValidator from 'convict-format-with-validator'

import { convictValidateMongoUri } from '#/common/helpers/convict/validate-mongo-uri.js'

convict.addFormat(convictValidateMongoUri)
convict.addFormats(convictFormatWithValidator)

const isProduction = process.env.NODE_ENV === 'production'
const isTest = process.env.NODE_ENV === 'test'

export const config = convict({
  serviceVersion: {
    doc: 'The service version, this variable is injected into your docker container in CDP environments',
    format: String,
    nullable: true,
    default: null,
    env: 'SERVICE_VERSION'
  },
  host: {
    doc: 'The IP address to bind',
    format: 'ipaddress',
    default: '0.0.0.0',
    env: 'HOST'
  },
  port: {
    doc: 'The port to bind',
    format: 'port',
    default: 3001,
    env: 'PORT'
  },
  serviceName: {
    doc: 'Api Service Name',
    format: String,
    default: 'dwt-client-sync'
  },
  cdpEnvironment: {
    doc: 'The CDP environment the app is running in. With the addition of "local" for local development',
    format: [
      'local',
      'infra-dev',
      'management',
      'dev',
      'test',
      'perf-test',
      'ext-test',
      'prod'
    ],
    default: 'local',
    env: 'ENVIRONMENT'
  },
  log: {
    isEnabled: {
      doc: 'Is logging enabled',
      format: Boolean,
      default: !isTest,
      env: 'LOG_ENABLED'
    },
    level: {
      doc: 'Logging level',
      format: ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'],
      default: 'info',
      env: 'LOG_LEVEL'
    },
    format: {
      doc: 'Format to output logs in',
      format: ['ecs', 'pino-pretty'],
      default: isProduction ? 'ecs' : 'pino-pretty',
      env: 'LOG_FORMAT'
    },
    redact: {
      doc: 'Log paths to redact',
      format: Array,
      // x-dwt-actor names the admin UI's signed-in user, which belongs in the
      // audit events, not in every request's log line
      default: isProduction
        ? [
            'req.headers.authorization',
            'req.headers.cookie',
            'req.headers["x-dwt-actor"]',
            'res.headers'
          ]
        : ['req', 'res', 'responseTime']
    }
  },
  mongo: {
    mongoUrl: {
      doc: 'URI for mongodb',
      format: String,
      default: 'mongodb://127.0.0.1:27017/',
      env: 'MONGO_URI'
    },
    databaseName: {
      doc: 'database for mongodb',
      format: String,
      default: 'dwt-client-sync',
      env: 'MONGO_DATABASE'
    },
    collectionName: {
      doc: 'Collection name for clients',
      format: String,
      default: 'clients',
      env: 'CLIENTS_COLLECTION_NAME'
    },
    mongoOptions: {
      retryWrites: {
        doc: 'Enable Mongo write retries, overrides mongo URI when set.',
        format: Boolean,
        default: null,
        nullable: true,
        env: 'MONGO_RETRY_WRITES'
      },
      readPreference: {
        doc: 'Mongo read preference, overrides mongo URI when set.',
        format: [
          'primary',
          'primaryPreferred',
          'secondary',
          'secondaryPreferred',
          'nearest'
        ],
        default: null,
        nullable: true,
        env: 'MONGO_READ_PREFERENCE'
      }
    }
  },
  audit: {
    collectionName: {
      doc: 'Collection name for audit events',
      format: String,
      default: 'audit-events',
      env: 'AUDIT_COLLECTION_NAME'
    },
    actorCaller: {
      doc: 'The only service whose word is taken on who the user is, in the x-dwt-actor header. Any other caller is recorded as the actor',
      format: String,
      default: 'digital-waste-tracking-admin-ui',
      env: 'AUDIT_ACTOR_CALLER'
    }
  },
  httpProxy: {
    doc: 'HTTP Proxy URL',
    format: String,
    nullable: true,
    default: null,
    env: 'HTTP_PROXY'
  },
  tracing: {
    header: {
      doc: 'CDP tracing header name',
      format: String,
      default: 'x-cdp-request-id',
      env: 'TRACING_HEADER'
    }
  },
  stsAuth: {
    audience: {
      doc: "Accept AWS STS web identity tokens addressed to this audience, as well as basic auth (CDP's service-to-service auth). Unset turns them off",
      format: String,
      nullable: true,
      default: null,
      env: 'STS_AUDIENCE'
    },
    issuer: {
      doc: "The STS tokens' issuer, which CDP sets on every service",
      format: String,
      nullable: true,
      default: null,
      env: 'CDP_JWT_ISSUER'
    },
    jwksUri: {
      doc: "Where the STS tokens' public keys are, which CDP sets on every service",
      format: String,
      nullable: true,
      default: null,
      env: 'CDP_JWT_JWKS_URI'
    },
    awsAccount: {
      doc: "The AWS account the calling services' IAM roles are in, which CDP sets on every service",
      format: String,
      nullable: true,
      default: null,
      env: 'AWS_ACCOUNT'
    },
    allowedCallers: {
      doc: 'The services that may call with an STS token, by name',
      format: Array,
      default: [
        'digital-waste-tracking-admin-ui',
        'waste-movement-external-api'
      ],
      env: 'STS_ALLOWED_CALLERS'
    }
  },
  cognito: {
    protocol: {
      doc: 'Protocol for the Cognito service',
      format: ['http', 'https'],
      default: 'http',
      env: 'COGNITO_PROTOCOL'
    },
    syncSchedule: {
      doc: 'Cron schedule for syncing Cognito credentials',
      format: String,
      default: '0 0 * * *',
      env: 'COGNITO_SYNC_SCHEDULE'
    },
    syncOnStartup: {
      doc: "Whether to sync once the server has started, as well as on the schedule. For local stacks, whose store starts out without the clients' secrets",
      format: Boolean,
      default: false,
      env: 'COGNITO_SYNC_ON_STARTUP'
    },
    region: {
      doc: 'AWS Cognito region',
      format: String,
      default: 'eu-west-1',
      env: 'AWS_REGION'
    },
    baseUrl: {
      doc: 'Base URL for the Cognito service',
      format: String,
      default: '',
      env: 'CDP_BASE_API_URL'
    },
    signerService: {
      doc: 'AWS signer service name for signing requests to the Cognito service',
      format: String,
      default: 'execute-api',
      env: 'AWS_SIGNER_SERVICE'
    },
    listClientsPath: {
      doc: 'Path for the Cognito list clients endpoint',
      format: String,
      default: '/tenants/services/{service-name}/user-pool/fetch-details',
      env: 'COGNITO_LIST_CLIENTS_PATH'
    },
    fetchSingleClientPath: {
      doc: 'Path for the Cognito fetch single client endpoint',
      format: String,
      default:
        '/tenants/services/{service_name}/user-pool/clients/{client_id}/fetch-details',
      env: 'COGNITO_GET_SINGLE_CLIENT_PATH'
    },
    serviceSyncList: {
      doc: 'List of services to sync',
      format: String,
      default: 'waste-movement-external-api',
      env: 'COGNITO_SERVICE_SYNC_LIST'
    },
    createClientsPath: {
      doc: 'Path for the Cognito create client endpoint',
      format: String,
      default: '/tenants/services/{service-name}/user-pool/create-clients',
      env: 'COGNITO_CREATE_CLIENTS_PATH'
    },
    deleteClientsPath: {
      doc: 'Path for the Cognito delete client endpoint',
      format: String,
      default: '/tenants/services/{service_name}/user-pool/delete-clients',
      env: 'COGNITO_DELETE_CLIENTS_PATH'
    },
    rotateClientsPath: {
      doc: 'Path for the Cognito rotate client credentials endpoint',
      format: String,
      default:
        '/tenants/services/{service-name}/user-pool/rotate-client-credentials',
      env: 'COGNITO_ROTATE_CLIENTS_PATH'
    },
    userPoolId: {
      doc: "The user pool CDP keeps the synced service's clients in, read directly for client names",
      format: (value) => {
        // Without it every create and purge fails, so it must be set on CDP
        if (typeof value !== 'string' || (isProduction && value === '')) {
          throw new Error('must be set')
        }
      },
      default: '',
      env: 'COGNITO_USER_POOL_ID'
    },
    userPoolEndpoint: {
      doc: 'Cognito endpoint for reading the user pool, such as a local Cognito. Unset uses AWS',
      format: String,
      default: '',
      env: 'COGNITO_USER_POOL_ENDPOINT'
    },
    purgeClientsPath: {
      doc: 'Path for the Cognito purge old client credentials endpoint',
      format: String,
      default:
        '/tenants/services/{service-name}/user-pool/purge-old-client-credentials',
      env: 'COGNITO_PURGE_CLIENTS_PATH'
    }
  }
})

config.validate({ allowed: 'strict' })
