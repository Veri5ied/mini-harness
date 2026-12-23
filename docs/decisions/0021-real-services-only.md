# 0021 The app runs on real services only

**Question:** The playground and the server ran on fake dining, messaging and calendar services, so
Kid "booked" tables nobody held and "sent" messages nobody got. Should a demo do that?

**Options:** keep the fakes in the app and label them; keep them behind a switch; take them out of
the app and keep them for tests.

**What the leaders do:** stand-ins live in tests, never in what people use. An agent is offered a
tool only when the integration behind it is connected (connectors, MCP servers, OAuth apps): an
unconnected one is not listed at all.

**Decision:**
- The fake services moved to `test/fakes.ts`. Tests and evals use them to check the harness's own
  behaviour (approvals, no double booking, lost answers); the app never loads them, and a test
  fails if anything under `src` imports them.
- `packsFor(services)` gives Kid a domain's tools only when its real service is there. The server
  builds its services from the credentials that are set. Today that is web search on OpenRouter.
- The playground's demos that needed a fake (book a table, a lost answer, a venue's injected
  reply) are gone. A booking request now shows Kid saying plainly what it can't do and what next.

**Cost:** the demo shows less until real adapters land: dining, messaging and calendar tools are
written and tested but not offered.
