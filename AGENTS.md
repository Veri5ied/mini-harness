# Working on mini-harness

- Read `CONTEXT.md` for the words, and `docs/decisions` before changing how the harness works.
  A change to a decision is a new decision record that replaces the old one.
- **Never in the core:** the name of a domain, a tool or a service. Domains live in `src/domains`.
- **Never edit history:** the `conversation` table is append-only, and the system prompt and tool list
  stay fixed while a deployment runs.
- **Every tool that changes something** goes through the ledger and has `check()`.
- **Every message to the person** goes through the outbox with a stable key.
- Before you commit: `npm run typecheck` and `npm test`. Tests use the scripted model; never call the
  real model from a test. `npm run eval` calls the real model and needs the owner's OK.
