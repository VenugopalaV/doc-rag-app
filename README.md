# Chat With Your Documents

A TypeScript monorepo scaffold for a document question-answering app. The web app
uses Next.js, and the API uses Express with PostgreSQL and pgvector.

## Local setup

### Prerequisites

- Node.js 20 or newer and npm
- Docker Compose

### Run the apps

1. Install workspace dependencies:

   ```sh
   npm install
   ```

2. Create a local environment file and set a private JWT secret:

   ```sh
   cp .env.example .env
   ```

   Set `JWT_SECRET` to a random value before starting the API. For example,
   generate one with `openssl rand -base64 32`. The PostgreSQL values in `.env`
   are for local development; keep `DATABASE_URL` in sync if you change them.

3. Start PostgreSQL, the API, and the web app:

   ```sh
   npm run dev
   ```

   The web app is at <http://localhost:3000>, the API is at
   <http://localhost:4000>, and its health endpoint is
   <http://localhost:4000/health>.

The database can also be managed separately with `npm run db:up` and
`npm run db:down`. The API initializes its current database schema on startup.

## Architecture

- `apps/web`: Next.js App Router frontend.
- `apps/api`: Express API, environment configuration, PostgreSQL connection,
  and authentication middleware.
- `docker-compose.yml`: local PostgreSQL with the pgvector extension.
- `uploads/`: reserved for local uploads; ignored by Git.

The API currently has a minimal health endpoint and database bootstrap only.
Document upload, parsing, chunking, embedding, retrieval, chat generation,
citations, and auth/document/chat routes are not implemented yet.

## Decisions and trade-offs

- npm workspaces keep the API and web dependencies in one install and expose
  root scripts for development, builds, and linting.
- PostgreSQL uses the pgvector image locally so the database extension is
  available without an additional service.
- The existing API schema is initialized with idempotent SQL at startup rather
  than a migration framework. This keeps the early scaffold small but should be
  replaced with versioned migrations before schema changes become frequent.
- Uploaded files are intended to be stored locally under user-scoped paths.
  The upload implementation and authorization checks still need to be built;
  no upload endpoint currently exists.

## Skipped items and risks

- No parser, embedding/generation provider integration, vector retrieval flow,
  or chat/document API routes yet.
- No versioned database migrations or automated test suite yet.
- Authenticated document and chat operations scope queries to the verified
  `req.userId`. A composite foreign key ensures every chunk has the same owner
  as its parent document; schema initialization fails if existing data violates
  that relationship. Never trust a user ID supplied by the request body.
- Never commit `.env` or real provider credentials. `.env.example` contains
  placeholders only.

## Checks

```sh
npm run build
npm run lint
```
