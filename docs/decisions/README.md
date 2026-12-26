# Decision records

Each record starts with the question we asked ourselves, then the options, what the leading
platforms do (from `docs/research`), what we chose and what it costs us. A decision changes
only through a new record that replaces it.

| # | Question | Decision |
|---|---|---|
| [0001](0001-one-agent.md) | One agent or several? | One agent owns every action |
| [0002](0002-turn-runner.md) | How is a turn structured? | Four loop steps run by one turn runner |
| [0003](0003-durability.md) | How do we survive a crash? | Save after every effect, rerun the turn |
| [0004](0004-idempotency.md) | How do we never do an action twice? | Intent keys and an action ledger |
| [0005](0005-approvals.md) | How do approvals work? | Bound to exact arguments, expire, used once |
| [0006](0006-waits-and-wakes.md) | How does a task wait for days? | Saved waits, timers, and an inbox |
| [0007](0007-success-in-code.md) | Who decides a task is done? | Code checks facts that tools gathered |
| [0008](0008-context.md) | What goes into the model's context? | Stable prefix, append-only conversation |
| [0009](0009-memory.md) | What does Kid remember between tasks? | Dated facts, never the ledger |
| [0010](0010-untrusted-input.md) | How do we resist prompt injection? | Untrusted text is data; code picks recipients |
| [0011](0011-stack.md) | Which stack? | Fastify, SQLite, Zod, the Anthropic SDK |
| [0012](0012-evals-and-tracing.md) | How do we know it works? | Scripted tests on every change, pass^k evals before release |
| [0013](0013-domain-packs.md) | How does one harness serve every domain? | The core knows no domain; each domain is a pack of tools |
| [0014](0014-crisis-guard.md) | What happens on a message about self-harm? | Help first, before any model call; nothing else runs |
| [0015](0015-live-view.md) | How do people see the harness work? | A chat on real calls, with the harness on screen beside it |
| [0016](0016-openrouter.md) | How do we run on another provider? | One more adapter behind the model port; Claude stays the default |
| [0017](0017-any-model.md) | Does the harness hold up whatever the model? | Check what the model did, never what it says; fall back down a list |
| [0018](0018-rules-in-code.md) | Which rules can a weak model break? | Rules the person relies on live in code or the answer's shape |
| [0019](0019-web-search.md) | How does Kid search the web? | A read tool on OpenRouter's search, pages fenced as untrusted |
| [0020](0020-safety-and-memory.md) | What happens after a crisis message, and what may Kid remember? | Care with no tools until the person moves on; memory from their words only, decided in code |
| [0021](0021-real-services-only.md) | Should the app run on fake services? | No: stand-ins live in tests; Kid gets a tool only when its real service is connected |
| [0022](0022-pages-and-reminders.md) | How does Kid read pages safely, and how do reminders work? | Open only URLs the person or a tool gave, never private addresses; reminders sent by code at the local time |
| [0023](0023-everyday-tools.md) | Which everyday tools ship with no account, and what does code do? | Weather, currency, maps, lists, a calculator and repeating reminders; sums and dates in code |
| [0024](0024-sharing-the-playground.md) | How is the playground shared safely? | Only behind an access code, data on disk, random chat ids; Fly.io or a Cloudflare Tunnel |
| [0025](0025-cloudflare.md) | How does Kid run for real, free, with each person apart? | Cloudflare Workers: one Durable Object and SQLite per person, alarms as the clock, invite links |
| [0026](0026-own-keys.md) | Who pays for model calls, and where does the key live? | Each person brings their own key, checked, sealed and kept in their own Durable Object |
| [0027](0027-open-signup.md) | How do people join without an invite? | One tap makes a private link that is the account; sign-ups and requests capped a day |
| [0028](0028-location-and-markdown.md) | How does Kid know where "near me" is? | Asked once on open, rounded to about 1 km, named once; replies render as safe markdown |
| [0029](0029-the-whole-chat.md) | How does Kid keep track of a long chat? | Recent messages word for word, running notes for older ones, and a search over all of it |
