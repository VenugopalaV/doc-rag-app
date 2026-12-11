# AI setup notes

## Project instructions used

- Follow `CLAUDE.md`: use TypeScript, Next.js, Express, PostgreSQL, and pgvector;
  keep changes incremental; do not hardcode secrets; and derive `userId` from
  verified auth middleware for document operations.
- Follow the requested layout with separate `apps/api` and `apps/web`
  workspaces, root scripts, local database configuration, and setup/risk
  documentation.

## Mistake found and fixed

The API scaffold was initially located at `apps/web/api`, mixing backend code
into the frontend workspace. It was moved to `apps/api`. During that correction,
the root `.env` lookup was also made independent of the command's working
directory, so the API can load the same root configuration when run as a
workspace.

## Current limitation

The repository is still an early scaffold. The API entry point currently
initializes the database and exposes a health endpoint; document ingestion,
retrieval, and chat behavior are not represented as complete features.
