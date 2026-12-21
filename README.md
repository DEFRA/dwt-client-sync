# dwt-client-sync

Core delivery platform Node.js Backend Template.

- [Requirements](#requirements)
  - [Node.js](#nodejs)
- [Local development](#local-development)
  - [Setup](#setup)
  - [Development](#development)
  - [Testing](#testing)
  - [Production](#production)
  - [Npm scripts](#npm-scripts)
  - [Update dependencies](#update-dependencies)
  - [Formatting](#formatting)
    - [Windows prettier issue](#windows-prettier-issue)
- [API endpoints](#api-endpoints)
- [Development helpers](#development-helpers)
  - [MongoDB Locks](#mongodb-locks)
  - [Proxy](#proxy)
- [Docker](#docker)
  - [Development image](#development-image)
  - [Production image](#production-image)
  - [Docker Compose](#docker-compose)
  - [Dependabot](#dependabot)
  - [SonarCloud](#sonarcloud)
- [Licence](#licence)
  - [About the licence](#about-the-licence)

## Requirements

### Node.js

Please install [Node.js](http://nodejs.org/) `>= v24` and [npm](https://nodejs.org/) `>= v11`. You will find it
easier to use the Node Version Manager [nvm](https://github.com/creationix/nvm)

To use the correct version of Node.js for this application, via nvm:

```bash
cd dwt-client-sync
nvm use
```

## Local development

### Setup

Install application dependencies:

```bash
npm install
```

### Git hooks

Install git hooks (optional)

```bash
npm run git:hooks
```

### Development

To run the application in `development` mode run:

```bash
npm run dev
```

### Testing

To test the application run:

```bash
npm run test
```

### Production

To mimic the application running in `production` mode locally run:

```bash
npm start
```

### Npm scripts

All available Npm scripts can be seen in [package.json](./package.json).
To view them in your command line run:

```bash
npm run
```

### Update dependencies

To update dependencies use [npm-check-updates](https://github.com/raineorshine/npm-check-updates):

> The following script is a good start. Check out all the options on
> the [npm-check-updates](https://github.com/raineorshine/npm-check-updates)

```bash
ncu --interactive --format group
```

### Formatting

#### Windows prettier issue

If you are having issues with formatting of line breaks on Windows update your global git config by running:

```bash
git config --global core.autocrlf false
```

## API endpoints

| Endpoint                                                      | Description                                                     |
| :------------------------------------------------------------ | :-------------------------------------------------------------- |
| `GET: /health`                                                | Health                                                          |
| `GET: /clients/{tenantServiceName}`                           | List clients in pool                                            |
| `GET: /clients/{tenantServiceName}/{clientId}`                | Get a specific client                                           |
| `POST: /clients/sync`                                         | Sync all clients                                                |
| `POST: /clients/{tenantServiceName}/{clientId}/rotate`        | Rotate client secret                                            |
| `POST: /clients/{tenantServiceName}/{clientId}/purge`         | Purge old client secrets                                        |
| `POST: /clients/{tenantServiceName}/{clientId}/replace`       | Replace client secret (rotate, then purge)                      |
| `DELETE: /clients/{tenantServiceName}/{clientId}`             | Delete a client                                                 |
| `POST: /clients/{tenantServiceName}/{clientId}/viewed`        | Record that the admin UI's user viewed a client                 |
| `POST: /clients/{tenantServiceName}/{clientId}/secret-viewed` | Record that the admin UI's user was shown a client's new secret |

### Audit events

Creating, deleting, rotating, purging and replacing record an audit event in
the `audit-events` collection, following the "Audit Event structure" design
(DWTSPI-534). Events never hold a secret. If one can't be stored, the request
still succeeds, and the whole event is logged as an error.

Views are recorded too, when the admin UI calls `viewed` after showing a user a
client, or `secret-viewed` after showing them its new secret. Both need the
user's header. A secret view names the secret by the `secretId` create, rotate
and replace return with it, sent back as `{ "secretId": "<id>" }`, and is
recorded even for a client that isn't stored. A client view of one that isn't
stored gets a 404, and nothing is recorded.

The admin UI says which of its users acted in an `x-dwt-actor` header: base64url
JSON of `{ "id": "<Entra username>", "name": "<display name>", "roles": ["<role>"], "userAgent": "<browser user agent>" }`.
Only `id` is required. The header is believed only from the service named by
`AUDIT_ACTOR_CALLER` (the admin UI). From any other caller it's ignored, and
the calling service is recorded as the actor. The header is left out of
request logs in production, as it holds personal data.

## Development helpers

### MongoDB Locks

If you require a write lock for Mongo you can acquire it via `server.locker` or `request.locker`:

```javascript
async function doStuff(server) {
  const lock = await server.locker.lock('unique-resource-name')

  if (!lock) {
    // Lock unavailable
    return
  }

  try {
    // do stuff
  } finally {
    await lock.free()
  }
}
```

Keep it small and atomic.

You may use **using** for the lock resource management.
Note test coverage reports do not like that syntax.

```javascript
async function doStuff(server) {
  await using lock = await server.locker.lock('unique-resource-name')

  if (!lock) {
    // Lock unavailable
    return
  }

  // do stuff

  // lock automatically released
}
```

Helper methods are also available in `/src/helpers/mongo-lock.js`.

### Proxy

We are using forward-proxy which is set up by default. Services are automatically configured with the proxy environment variables when deployed.

Node.js 24 uses these variables to route outbound HTTP(S) requests through the proxy:

NODE_USE_ENV_PROXY=1
HTTPS_PROXY=...
NO_PROXY=...

This only covers Node's own agents. The AWS SDK makes its own, so the user pool's client is given an agent that reads the same variables (`src/common/helpers/user-pool.js`).

## Docker

Build:

```bash
docker build --no-cache --tag dwt-client-sync .
```

Run:

```bash
docker run -e PORT=3001 -p 3001:3001 dwt-client-sync
```

### Docker Compose

Start the full local environment:

```bash
docker compose up --build -d
```

The stack is defined once in digital-waste-tracking-uat ([shared-compose/](https://github.com/DEFRA/digital-waste-tracking-uat/tree/main/shared-compose)) and shared with the other service repos. `compose.yml` includes it and `compose.override-shared.yml` builds this service from your checkout, with the debugger on port 9229.

The service is available at `http://localhost:3005`. Call it as `waste-movement-external-api` with the password `local-external-api`. A fake of CDP's credentials API stands in for CDP, so creating, rotating and deleting clients work locally: see [The CDP credentials API](https://github.com/DEFRA/digital-waste-tracking-uat/blob/main/shared-compose/README.md#the-cdp-credentials-api).

### Dependabot

We have added an example dependabot configuration file to the repository. You can enable it by renaming
the [.github/example.dependabot.yml](.github/example.dependabot.yml) to `.github/dependabot.yml`

### SonarCloud

Instructions for setting up SonarCloud can be found in [sonar-project.properties](./sonar-project.properties)

## Licence

THIS INFORMATION IS LICENSED UNDER THE CONDITIONS OF THE OPEN GOVERNMENT LICENCE found at:

<http://www.nationalarchives.gov.uk/doc/open-government-licence/version/3>

The following attribution statement MUST be cited in your products and applications when using this information.

> Contains public sector information licensed under the Open Government license v3

### About the licence

The Open Government Licence (OGL) was developed by the Controller of Her Majesty's Stationery Office (HMSO) to enable
information providers in the public sector to license the use and re-use of their information under a common open
licence.

It is designed to encourage use and re-use of information freely and flexibly, with only a few conditions.
