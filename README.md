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

2. Create a private environment file for this machine:

   ```sh
   cp .env.example .env
   ```

   Generate a unique database password and JWT secret for this installation:

   ```sh
   openssl rand -hex 24
   openssl rand -base64 32
   ```

   Put the first value in `POSTGRES_PASSWORD` and use the same value in
   `DATABASE_URL`:

   ```text
   DATABASE_URL=postgresql://raguser:<same-database-password>@localhost:5432/docrag
   ```

   Replace the placeholder before running the app. A hexadecimal password is
   safe to use in this URL without additional encoding. Set the second value as
   `JWT_SECRET`, and add your own `GEMINI_API_KEY`. Each tester should create
   their own `.env`; do not distribute or commit yours. `.env.example` contains
   placeholders, not shared credentials.

3. Start PostgreSQL, the API, and the web app:

   ```sh
   npm run dev
   ```

   The web app is at <http://localhost:3000>, the API is at
   <http://localhost:4000>, and its health endpoint is
   <http://localhost:4000/health>.

The database can also be managed separately with `npm run db:up` and
`npm run db:down`. The API initializes its current database schema on startup.
The Compose password fallback is for disposable local development only. Do not
expose PostgreSQL to a public network; on a shared network, bind its host port
to `127.0.0.1` in `docker-compose.yml`. PostgreSQL only applies
`POSTGRES_PASSWORD` when initializing a new data volume, so changing `.env`
does not change the password of an existing database.

## Architecture

- `apps/web`: Next.js App Router frontend.
- `apps/api`: Express API, environment configuration, PostgreSQL connection,
  and authentication middleware.
- `docker-compose.yml`: local PostgreSQL with the pgvector extension.
- `uploads/`: reserved for local uploads; ignored by Git.

The API supports authenticated document uploads and chat. Uploads are
limited to 15 MB and `.txt`, `.md`, or `.pdf` files, deduplicated per user by
SHA-256, and split into overlapping chunks near paragraph, sentence, or newline
boundaries. PDF.js extracts page-positioned text into page-numbered narrative
and Markdown-table blocks; table chunking repeats headers when a table must be
split. Embeddings are requested in bounded batches. Retrieval combines
user-scoped vector and full-text search, with a cosine HNSW index. Chat responses
stream over SSE and cite retrieved excerpts with clickable source previews.
Chat, embeddings, and document summaries use Gemini through its OpenAI-compatible
API. Set `GEMINI_API_KEY` in `.env`; `EMBEDDING_MODEL` and `CHAT_MODEL` select
Gemini models. After chunking, each upload is summarized with Gemini 2.5 Flash
into an executive summary and three suggested questions; these appear in the
document sidebar and can be clicked to start a document-scoped chat.
`MAX_VECTOR_DISTANCE` configures the cosine-distance cutoff (default `0.5`,
valid range `0`–`2`); if no chunks meet it, the API abstains without invoking
answer generation. Saved chat sessions retain user/assistant turns and
retrieved sources. Follow-up questions are rewritten from the last three turns
before retrieval. Authenticated chat and document requests have per-user and
per-IP rate limits; these in-memory limits apply per API process.
Uploading a file with a name that matches an active document creates the next
version and supersedes the prior one. Older versions remain stored, while the
document list and chat retrieval use only active versions.

## Decisions and trade-offs

- npm workspaces keep the API and web dependencies in one install and expose
  root scripts for development, builds, and linting.
- PostgreSQL uses the pgvector image locally so the database extension is
  available without an additional service.
- The existing API schema is initialized with idempotent SQL at startup rather
  than a migration framework. This keeps the early scaffold small but should be
  replaced with versioned migrations before schema changes become frequent.
- Uploaded files are processed in memory and stored as user-scoped document
  and chunk records.

## Skipped items and risks

- No versioned database migrations or automated test suite yet.
- No OCR pipeline or automated test suite yet.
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

With the API, database, and model credentials running, verify auth rejection,
cross-user isolation, upload/chunking, grounded follow-up retrieval, and saved
chat history with:

```sh
npm --workspace=apps/api run smoke
```

The smoke test creates temporary users and removes their data when it finishes.
