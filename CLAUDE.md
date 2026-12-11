# Project Rules: Chat With Your Documents (RAG)

## Stack & Scope
- TypeScript throughout: Next.js (App Router + Tailwind CSS) in `apps/web`, Express in `apps/api`, PostgreSQL + `pgvector`.
- Build incrementally by milestone. Do NOT introduce complex enterprise features (message queues, OCR pipelines, microservices, multi-tenancy orgs) unless explicitly asked.
- Never use ready-made "chat with your docs" templates or hardcode secrets/API keys.

## Engineering Guardrails
- Always derive `userId` from verified auth middleware (`req.userId`), never from request bodies.
- Scope document lookups, file storage, and vector similarity queries by `userId`.
- Prefer clear, modular TypeScript with explicit error handling and clean commits per milestone.
- Keep secrets in the untracked root `.env`; `.env.example` must contain placeholders only.
- Local document files belong under the gitignored `uploads/` directory and must be scoped by authenticated user.
