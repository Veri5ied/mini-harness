# 0011 Fastify, SQLite, Zod and the Anthropic SDK

**Question:** Which stack is fast, small and close to what we run?

**Decision:**
- **Fastify 5** for HTTP: fast, typed, with logging built in.
- **SQLite through `node:sqlite`** (Node 24): no server to run, real SQL and transactions, WAL
  mode. Tests run against the same engine in memory, so no fake stores. Postgres replaces it when
  we run more than one process; the stores are the only code that would change.
- **Zod 4** validates every request body and every tool input, and produces the tools' JSON schemas.
- **`@anthropic-ai/sdk`** with a manual loop, because we need approvals and our own logging
  between model calls. The model is `claude-opus-5-6` at effort `medium`, with server-side
  fallbacks on. Opus 5.6 needs 30-day data retention; under zero data retention, set
  `MODEL=claude-opus-5-5`.
- **Vitest** for tests, **tsx** to run TypeScript directly.

**Cost:** one process per database until we move to Postgres.
