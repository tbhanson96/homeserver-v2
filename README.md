![Build status](https://github.com/tbhanson96/homeserver-v2/actions/workflows/build.yml/badge.svg)

# homeserver-v2

Personal homeserver application built with NestJS and Angular.

## Project Structure

This repository is organized as a small monorepo:

- `server/`: NestJS backend API, business logic, Swagger generation, and server-side tests
- `client/`: Angular frontend, generated API client, and UI assets
- `scripts/`: root-level development helpers for running the stack and starting the local database
- `mock/`: sample mounted content used by the app and Docker runs

## Main Features

The app is structured around a few core domains:

- authentication
- file browsing and uploads
- ebooks and Calibre integration
- torrent management
- settings and update flows
- health and status reporting

## Requirements

- Node.js version from `.nvmrc`
- npm
- MongoDB or Podman/Docker for a local database

Optional:

- Calibre, if ebook features are configured to use it
- Docker, for container builds and deployment

## Installation

Install dependencies separately for the server and client:

```bash
cd server && npm install
cd ../client && npm install
cd ..
```

## Development

### Run the full stack in watch mode

```bash
npm run start:watch
```

This starts:

- the NestJS server in watch mode
- the Angular client build in watch mode
- Swagger regeneration and client API code generation after the server starts

### Start the local database

```bash
npm run start:db
```

This helper starts a MongoDB container using Podman and ports/volumes from the server config.

### Run apps independently

Backend:

```bash
cd server
npm run start:watch
```

Frontend:

```bash
cd client
npm start
```

## Build

Build everything:

```bash
npm run build
```

Build only the backend:

```bash
npm run build:server
```

Build only the frontend:

```bash
npm run build:client
```

Production build:

```bash
npm run build:prod
```

## Testing

Server tests:

```bash
cd server
npm test
```

Note: run server tests outside the sandbox in this repository. Some e2e tests bind a local listener and can fail under sandbox restrictions with `listen EPERM` or null `supertest` port errors even when the tests are otherwise valid.

## Docker

Build the container image:

```bash
npm run docker:build
```

Run the image locally:

```bash
npm run docker:start
```

Run the image with Node inspector enabled:

```bash
npm run docker:debug
```

Tag and push manually for troubleshooting:

```bash
npm run docker:tag
npm run docker:push
```

Or use:

```bash
npm run deploy
```

## CI

GitHub Actions in `.github/workflows/build.yml` currently:

- installs dependencies for `server/` and `client/`
- builds the server
- builds the production client
- runs the server test suite
- audits production dependencies at the critical severity gate

Ordinary pushes do not publish or deploy an image. To release, dispatch the
`Publish image` workflow with the full reviewed `master` commit SHA. It repeats
tests, production builds, and audits before publishing immutable
`sha-<commit>` and `latest` tags. After publication succeeds, deploy that exact
revision from the host:

```sh
deploy/deploy-host.sh <full-commit-sha>
```

The deploy helper validates and installs the tracked systemd unit, pulls the
immutable image, restarts the service, checks the local HTTP root, verifies the
running OCI revision, and attempts to restore the previous image digest if
verification fails.

## Notes

- The root scripts coordinate the two subprojects, but each app keeps its own `package.json`.
- The Angular client uses generated API bindings from the backend Swagger document.
- The root `start` script expects a built server entry file.

## File sharing

Authenticated users can copy a share link from a file's menu (24 hours or
7 days). `POST /api/file-shares` accepts `{ "file": "/relative/file.txt",
"expiresIn": 86400 }`; expiration must be an integer from 1 to 604800 seconds.
The response contains an absolute HTTPS URL and `expiresAt`. The public origin
is configured by `APP_app_publicOrigin` (default `https://files.timbhanson.com`),
never inferred from request headers.

Only `GET /api/file-shares/download?token=…` redeems the capability anonymously.
Links authorize one regular file, require its original filesystem identity,
and reject arbitrary symlink components and traversal. The production file browser
uses top-level storage aliases (`Documents`, `Downloads`, `Movies`, `TV Shows`)
to the existing external disk mount. `files.shareMounts` explicitly maps those
aliases to their administrator-approved absolute directories. Defaults outside
production are empty (disabled). Only the configured top-level alias may be a
symlink, and its target must still match the configured path at creation and
redemption. Opens use that configured directory directly, with `O_NOFOLLOW`
on every target ancestor and remaining component, so a symlink swap cannot
redirect a capability to another file. This grants no directory access to
anonymous recipients and exposes no additional public route. Downloads use attachment headers,
no-store, and nosniff. Treat links as bearer credentials: anyone holding one
can download until expiration. The HMAC key is derived with domain separation
from the existing private JWT secret; no additional secret is stored or exposed.
Changing that secret invalidates outstanding links. Deleting, replacing, or
modifying the file also invalidates links. There is no per-link revocation list.
A download already in progress may finish after expiration; file contents must
not be edited concurrently if a consistent snapshot is needed.

Filesystem descriptor traversal uses Linux `/proc/self/fd` with `O_NOFOLLOW`,
matching the production container. Share creation remains authenticated even
in development mode. The deployment helper installs the tracked narrow
Nginx share location (including case and trailing-slash aliases) in the existing files HTTPS virtual host and validates and
reloads Nginx, with config restoration on failure. It disables access/error
logging for that route to keep capabilities out of logs; it adds no public
file roots or authentication exceptions elsewhere. App errors never include
tokens. Any additional upstream proxy must likewise avoid logging share URLs.


Run the real browser regression after `npm run build:prod`:

```sh
cd client
npx playwright install --with-deps chromium
npm run test:shares:browser
```

It starts the built app on ephemeral local HTTPS with disposable storage, logs
in through the UI, clicks both Files menus, checks clipboard/fallback behavior,
and opens the copied link in a new anonymous browser context. No API responses
are mocked. It also checks invalid/expired links and existing authentication.
CI and image publication both require this regression. To repeat the same flow
against this deployment, `npm run test:shares:browser -- --production` uses the
existing container's credentials only in memory and creates/removes a harmless
fixture under `Documents`; it never prints credentials or share URLs.
