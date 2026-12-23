# Durable execution for agents: crash recovery, idempotent tools, long waits and concurrency (as of December 2026)

All sources were fetched on 2026-12-23 unless a date is stated. Where a page shows its own date, it is given. Each engine is marked **(TS)** if it has a first-class TypeScript SDK.

## 1. How each engine handles replay vs checkpoint, determinism, retries and a crash mid-tool-call

### Takeaway
Two models dominate. In **replay of an event log/journal** (Temporal, Restate, Vercel Workflow SDK, Inngest, Cloudflare Workflows), workflow code runs again from the top and recorded step results are substituted, so code outside steps must be deterministic. In **checkpoint-and-skip** (DBOS, LangGraph), progress is saved per step or node and execution resumes at the first step without a checkpoint. Every engine runs a step that crashed mid-flight **again**. None makes an external side effect exactly-once. They only make the *recording* of the result exactly-once, so tools still need idempotency keys.

### Cited Findings
**Temporal (TS, plus Python for the OpenAI Agents SDK integration)**
- The OpenAI Agents SDK integration runs agents inside Temporal Workflows. "Every agent invocation is executed through a Temporal Activity", and the Runner is swapped for a Temporal implementation, so `Runner.run` stays the same. It went to Public Preview on 30 July 2025 and was updated to "Generally Available" as of 23 March 2026 — [Temporal blog](https://temporal.io/blog/announcing-openai-agents-sdk-integration)
- LLM calls and API requests are Activities. Loops and branching live in the Workflow. Temporal "stores all Activity results" so a restarted app "picks up where it left off", which saves tokens. Apps "hang on and automatically progress" when rate limits lift — [Temporal blog](https://temporal.io/blog/announcing-openai-agents-sdk-integration)
- An Activity "may be executed multiple times and may even partially complete more than once", but it is observed as completed exactly once. A worker can crash after the Activity succeeds and before it reports, and then the Activity is retried — [Temporal docs: Activity definition](https://docs.temporal.io/encyclopedia/activities/activity-definition)
- You must set at least one timeout, usually `start_to_close`. Long Activities should heartbeat. Don't write manual retry loops inside Activities — [Temporal docs](https://docs.temporal.io/encyclopedia/activities/activity-definition)
- Non-determinism: adding, removing or reordering `await`s on Activities or timers changes the Command sequence seen at replay and fails the Workflow task — [Temporal TS versioning (updated 2026-11-03)](https://docs.temporal.io/develop/typescript/versioning)

**Restate (TS)**
- LLM calls and tool calls are wrapped as durable steps whose results go into a journal. After a crash, execution resumes from the last completed step. Parallel tool calls are not supported directly because they make replay non-deterministic; use promise combinators or a single tool. There is TS middleware for the Vercel AI SDK (`durableCalls`) and support for the OpenAI Agents SDK (Python). Post dated 19 June 2025 — [Restate blog](https://restate.dev/blog/durable-ai-loops-fault-tolerance-across-frameworks-and-without-handcuffs/)

**Inngest (TS)**
- A request "can succeed before Inngest records the step result", and a retry "can then call the API again", so external side effects can repeat — [Inngest idempotency guide](https://www.inngest.com/docs/guides/handling-idempotency)

**Cloudflare Workflows (TS)**
- Steps may be retried, so make them idempotent. Build state only from `step.do` return values, because hibernation loses in-memory state. Wrap `Math.random()` and `Date.now()` in a step. Step names are cache keys and must be deterministic. Code outside `step.do` "can run more than once". Don't nest `sleep` or `waitForEvent` inside `step.do`. Step return values are limited to 1 MiB — [CF Rules of Workflows](https://developers.cloudflare.com/workflows/build/rules-of-workflows/)
- Free allows 1,024 steps. Paid defaults to 10,000 and can be raised to 25,000 (sleeps don't count). Completed instances are retained 3 days on Free, 7 to 30 days on Paid — [CF Workflows limits](https://developers.cloudflare.com/workflows/reference/limits/)

**Vercel Workflow SDK (TS; formerly "Workflow DevKit"; docs moved from useworkflow.dev to workflow-sdk.dev)**
- Workflows (`"use workflow"`) run in a sandbox with a fixed `Math.random` and `Date` and are re-run against an event log. Steps (`"use step"`) have full Node access. By default a step gets at most 3 retries before the error reaches the workflow. Generate secret tokens inside steps, because seeded random is not secret — [Workflow SDK: workflows and steps (updated 2026-12-15)](https://workflow-sdk.dev/docs/foundations/workflows-and-steps)
- useworkflow.dev now returns a 308 redirect to workflow-sdk.dev. Treat the old "DevKit" name and URLs as superseded — observed while fetching [useworkflow.dev](https://useworkflow.dev/docs/foundations/workflows-and-steps)

**DBOS (TS and Python; a library on Postgres)**
- "No separate orchestration server and no infrastructure required besides Postgres." Workflow inputs and step outputs are checkpointed. Each step costs 1 write and each workflow 2 more. About 1,000 workflows or steps per second per Postgres vCPU — [DBOS architecture](https://docs.dbos.dev/architecture)
- To recover, DBOS finds PENDING workflows, re-invokes them with their checkpointed inputs and skips checkpointed steps. A step that was running when the failure happened is retried, so steps should be idempotent. Workflow code must be deterministic — [DBOS architecture](https://docs.dbos.dev/architecture)

**LangGraph (Python and JS)**
- Durability modes: `"exit"` saves only when the run exits, so a mid-run crash can't be recovered. `"async"` saves while the next step runs, so a checkpoint may be lost on a crash. `"sync"` writes each checkpoint before the next step starts — [LangGraph checkpointers](https://docs.langchain.com/oss/python/langgraph/checkpointers)
- On replay, nodes after the checkpoint run again, "including any LLM calls, API requests, or interrupts". On resume after `interrupt()`, "the interrupted node starts again from its beginning", so code before `interrupt()` runs again. Pending writes from nodes that succeeded in a failed super-step are kept and those nodes are not re-run — [LangGraph checkpointers](https://docs.langchain.com/oss/python/langgraph/checkpointers)
- If a run crashes before its first durable checkpoint, the thread looks as if it was never invoked. LangGraph suggests recording admission outside the checkpointer, for example in "an outbox row" — [LangGraph checkpointers](https://docs.langchain.com/oss/python/langgraph/checkpointers)
- `InMemorySaver` loses its state on restart, so use `PostgresSaver` in production. Checkpoints grow without bound, so prune them — [LangGraph persistence](https://docs.langchain.com/oss/python/langgraph/durable-execution)

**AWS Bedrock AgentCore Runtime / Step Functions**
- AgentCore async jobs can run for at most **8 hours** and sync requests for 15 minutes. Idle sessions end after 15 minutes by default. MicroVM runtimes allow a max lifetime of 28,800 s. The "Instances" compute type allows up to 1,209,600 s (14 days) — [AgentCore lifecycle settings](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-lifecycle-settings.html); [AgentCore limits](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/bedrock-agentcore-limits.html)
- A community re:Post article (not AWS docs) says to checkpoint before maxLifetime, because the microVM is replaced while the session continues — [re:Post](https://www.repost.aws/articles/ARr12gviwcQYStNRlawgMmTA/amazon-bedrock-agentcore-runtime-pre-monitor-maxlifetime-so-long-running-agents-checkpoint-before-the-restart-resume-cleanly-on-v2-and-after-deploys-and-plan-cold-starts-per-region)
- Step Functions Standard supports `.waitForTaskToken`. Express supports only Request Response. AgentCore is an optimized integration only for Request Response — [Step Functions integration patterns](https://docs.aws.amazon.com/step-functions/latest/dg/connect-to-resource.html)

### Inferences
- AgentCore is a compute and session host, not a durable-execution engine. Multi-day waits on AWS mean adding Step Functions or your own store on top.
- A LangGraph node that holds both a side effect and an `interrupt()` repeats the side effect on resume. The same goes for anything outside a step in a replay engine. The rule is the same everywhere: one side effect per step, with nothing side-effecting in the orchestration code.
- For a TS team, the engines with first-class TS are Temporal, Restate, Inngest, Cloudflare, Vercel Workflow SDK and DBOS. LangGraph JS exists, but its durability docs centre on Python.

### Gaps
- I didn't fetch the Inngest AgentKit-specific docs, so how AgentKit maps tool calls to `step.run` is unconfirmed here.
- I didn't confirm Temporal's default retry policy (commonly said to be unlimited attempts with exponential backoff) from a fetched page.
- I didn't fetch a specific AgentCore page on durable resume after a crash.

## 2. Idempotency for side-effecting tools ("did the booking or payment go through?")

### Takeaway
Every engine is **at-least-once for step execution**. The industry answer is a stable, business-derived idempotency key sent to the downstream provider, plus dedupe on the way in (event and run IDs, webhook message IDs). For providers without idempotency keys (most venue booking channels and WhatsApp sends), the pattern is "check whether it already happened, then act", plus reconciliation.

### Cited Findings
- Temporal suggests "a combination of the Workflow Run ID and the Activity ID as an idempotency key", and says the downstream service has to enforce it, as a payment API does — [Temporal docs](https://docs.temporal.io/encyclopedia/activities/activity-definition)
- In Vercel Workflow SDK, "every step invocation has a stable `stepId` that stays the same across retries", and the Stripe example passes it as `idempotencyKey`. Use `${stepId}:charge` when different steps can be reached at the same point — [Workflow SDK idempotency](https://workflow-sdk.dev/docs/foundations/idempotency)
- Workflow SDK run-level dedupe: `start(fn, args, { hook: { token: "order:${id}" } })`. A duplicate throws `HookConflictError` with `conflictingRunId`, and `resumeHook(token, payload)` sends data to the run that owns the token. `minRetention` keeps the token reserved after the run ends, and there is no default. Without atomic start hooks, two concurrent requests can both create runs — [Workflow SDK idempotency](https://workflow-sdk.dev/docs/foundations/idempotency)
- Inngest dedupes events by `id` on `send` for **24 hours**. A function-level `idempotency` CEL key triggers one run "per 24 hour period". Neither covers external effects. Send a stable operation key (such as a checkout ID) to the provider, and never use the retry attempt ID — [Inngest idempotency](https://www.inngest.com/docs/guides/handling-idempotency)
- Cloudflare: for non-idempotent calls like charging a customer, first check whether the action already happened and return early if it did — [CF Rules of Workflows](https://developers.cloudflare.com/workflows/build/rules-of-workflows/)
- A Restate Workflow's `run` handler "executes exactly once per workflow ID", and Restate claims end-to-end idempotency across agent calls — [Restate services](https://docs.restate.dev/concepts/services); [Restate blog](https://restate.dev/blog/durable-ai-loops-fault-tolerance-across-frameworks-and-without-handcuffs/)
- Step Functions Standard vs Express execution semantics: not confirmed from the fetched page (see Gaps).
- **Stripe:** keys up to 255 characters, V4 UUIDs suggested, no PII in keys. In API v1 the first response, including a 500, is saved and replayed. Keys are removed after at least 24 hours. Reusing a key with different parameters errors. If validation fails or the request conflicts with one still running, nothing is saved and the request can be retried. In API v2, retries finish failed or partial work rather than replaying the error. Don't send keys on GET or DELETE — [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests)
- **WhatsApp webhooks** (third-party guides; Meta's overview page doesn't document retry or dedupe): dedupe inbound messages on the message `id`, and statuses on `id` plus status, because sent, delivered and read share an id. Retries reach every app subscribed to the WABA. Keep dedupe keys at least 7 days. Return 2xx for duplicates — [Hookdeck WhatsApp guide](https://hookdeck.com/webhooks/whatsapp/guide-duplicates-ordering-retries-timeouts); BSP layers retry differently from the Cloud API — [YCloud](https://www.ycloud.com/blog/whatsapp-webhook-reliability-retries-idempotency); Meta overview — [Meta webhooks overview](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview)
- Outbox and unique constraint: insert the dedupe ID into a table with a unique constraint in the same transaction as the side effect — [Hookdeck WhatsApp guide](https://hookdeck.com/webhooks/whatsapp/guide-duplicates-ordering-retries-timeouts)

### Inferences
- For this harness, key each action on the business intent, for example `task:{taskId}:book:{venueId}:{slot}`, not on the run or attempt. Keys then survive a re-plan by the model as well as engine retries. Engine step IDs alone don't protect against the LLM deciding to "try booking again" on a new step.
- Stripe v1 drops keys after 24 hours, and multi-day agent tasks outlive that. Keep your own action ledger (intent key → state: `pending`, `sent`, `confirmed`, `unknown`) and query the provider (for example, list by metadata) before retrying after 24 hours.
- WhatsApp sends to venues have no provider idempotency key in the sources I fetched. Record "about to send" in an outbox row, send, then record the returned message ID. On a crash with the row in `pending` and no ID, mark it `unknown` and ask, or check, rather than blindly re-sending.
- Treat "unknown outcome" as a state the agent can see and the user can be told about ("I may have sent this; checking"), not as a retry.

### Gaps
- I found no primary Meta documentation stating the retry window or the duplicate behaviour of WhatsApp Cloud API webhooks. The 7-day figure comes from Hookdeck only.
- I didn't fetch Adyen's idempotency docs.
- I didn't confirm Step Functions Standard "exactly-once" vs Express "at-least-once" semantics on a fetched page.

## 3. Long waits: sleeping for days, external events, timeouts, reminders, idle cost

### Takeaway
Every engine has durable sleep and wait-for-event, and suspends without compute while waiting. Built-in maximum waits range from about 1 year (Step Functions) to 5 years (Cloudflare). The main differences are how events are matched (by correlation key, token or signal) and how idle time is billed.

### Cited Findings
- **Inngest** `step.waitForEvent(id, { event, timeout, match | if })`: the timeout can be a duration string, milliseconds, a `Date` or a Temporal Instant. `match` takes a dot path (for example `data.invoiceId`). `if` takes CEL over `event` and `async`, and the two can't be combined. It returns `null` on timeout. A losing `waitForEvent` in a parallel race is not cancelled and keeps the run `Running` until it times out — [Inngest waitForEvent](https://www.inngest.com/docs/reference/functions/step-wait-for-event)
- Events received while a function is paused ignore event-ID idempotency — [Inngest idempotency](https://www.inngest.com/docs/guides/handling-idempotency)
- **Cloudflare Workflows:** `step.sleep`, `sleepUntil` and `waitForEvent` allow up to **5 years**. Waiting instances don't count against concurrency limits. I/O wait doesn't count as CPU. Step timeouts should be 30 minutes or less; use `waitForEvent` for longer waits — [CF limits](https://developers.cloudflare.com/workflows/reference/limits/); [CF rules](https://developers.cloudflare.com/workflows/build/rules-of-workflows/)
- **Cloudflare Agents** `this.schedule(when, callback)`: `when` is seconds, a `Date` or cron. There is also `scheduleEvery()`. Schedules live in SQLite and "survive restarts and evictions". An idle Durable Object is evicted after about 70 to 140 s. `keepAliveWhile()` only prevents idle eviction, and a deploy or crash still kills in-flight work, so use a schedule or a Workflow for work that must finish — [CF Agents schedule](https://developers.cloudflare.com/agents/api-reference/schedule-tasks/)
- **Durable Objects pricing:** $0.15 per million requests after 1M. Duration is $12.50 per million GB-s at 128 MB per object. "Idle objects that qualify for hibernation are not billed for duration". Each `setAlarm()` is one row write. SQLite storage billing started 7 January 2026 — [DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
- **Vercel Workflow SDK:** `sleep("30d")` uses no compute. `createWebhook()` returns a URL that suspends the run until it is called. `createHook({ token })` with `resumeHook(token, payload)` lets you resume by a domain token — [Workflow SDK foundations](https://workflow-sdk.dev/docs/foundations/workflows-and-steps); [idempotency](https://workflow-sdk.dev/docs/foundations/idempotency)
- **Restate:** durable promises and awakeables let an agent shut down while waiting for an approval and come back when the promise resolves, "pay for active work rather than waiting time" on serverless. A Workflow's `ctx.promise` is resolved by a shared handler — [Restate blog](https://restate.dev/blog/durable-ai-loops-fault-tolerance-across-frameworks-and-without-handcuffs/); [Restate services](https://docs.restate.dev/concepts/services)
- **Temporal:** Signals (async, no return value), Updates (sync, with validators that reject before anything is written to history), Queries (read-only), `condition()`, Signal-With-Start and Update-With-Start — [Temporal TS message passing](https://docs.temporal.io/develop/typescript/message-passing)
- **Temporal Cloud billing:** each signal, each timer (including implicit timers from `condition` with a timeout) and each Activity start or retry is one Action. Pricing starts at $50 per million Actions. Active storage costs $0.042 per GBh for open executions, which is relevant for workflows open for days. Replay isn't billed — [Temporal pricing](https://temporal.io/pricing)
- **Step Functions** `.waitForTaskToken`: waits until the 1-year execution quota. Resume with `SendTaskSuccess`, `SendTaskFailure` or `SendTaskHeartbeat`. `HeartbeatSeconds` fails the task with `States.Timeout`. Tokens must come from the same AWS account — [Step Functions](https://docs.aws.amazon.com/step-functions/latest/dg/connect-to-resource.html)
- **DBOS:** Enterprise Extensions can suspend workflows "during long sleeps or waits for messages". Durable sleep and send/recv are covered in tutorials I didn't fetch — [DBOS architecture](https://docs.dbos.dev/architecture)
- **LangGraph:** `interrupt()` with `Command(resume=…)` keyed by `thread_id`. Resume is an explicit call, and there is no built-in timer — [LangGraph checkpointers](https://docs.langchain.com/oss/python/langgraph/checkpointers)

### Inferences
- The assistant's pattern "message the venue, wait up to N hours for a reply, remind at T, give up at D" maps to `waitForEvent` or a hook, with a timeout as the give-up time and a loop that sleeps until the reminder time. The correlation key should be stable and business-level (for example `task:{id}:venue:{venueId}`), because an inbound WhatsApp reply has to be routed to the right waiting run. Inngest `match`, Vercel hook tokens, Restate keys and Temporal workflow IDs all support this.
- A race exists in all engines: a reply can arrive before the wait is registered. The Inngest page I fetched doesn't say how it handles this. Token or ID-addressed designs (Vercel hooks, Temporal signals to a workflow ID, Restate virtual-object state) buffer naturally. Store inbound messages first and have the run read its inbox, rather than relying only on ephemeral event matching.
- On Temporal, idle cost is mainly active storage plus timers. On Cloudflare it is close to zero if the objects can hibernate.

### Gaps
- Inngest maximum sleep and wait limits, and whether an event that arrives before `waitForEvent` is captured, are not on the page I fetched.
- I didn't fetch Inngest, Restate Cloud or Vercel Workflow pricing.

## 4. Concurrency: one active run per task or conversation; new message while a run is in flight

### Takeaway
There are three idioms. **Keyed single-writer actors** (Restate Virtual Objects, Cloudflare Durable Objects / Agents) queue messages per key. **Engine-level singleton or concurrency keys** (Inngest `singleton` skip or cancel, plus debounce) choose between dropping and cancelling. **Long-lived workflow per entity plus signals** (Temporal signal or update-with-start, Vercel start hooks) folds new messages into the running workflow. For a chat assistant, "queue or merge into the running task" is usually right, and "skip" loses user messages.

### Cited Findings
- Restate Virtual Objects: "At most one handler with write access can run at a time per object key", which works like a queue per key. Shared handlers are read-only and run concurrently. K/V state is "retained indefinitely" — [Restate services](https://docs.restate.dev/concepts/services)
- Inngest `singleton({ key, mode })`: `skip` keeps the active run and drops the new one. `cancel` cancels the active run and starts the new one, but completed steps aren't undone and the current `step.run` finishes first. Bursts may skip rather than cancel. A run that is failing and retrying still holds its slot. Singleton can be combined with debounce — [Inngest singleton](https://www.inngest.com/docs/guides/singleton)
- Temporal: async handlers interleave at `await` points. Use `wf.condition(wf.allHandlersFinished)` before completing, and a mutex (`async-mutex`) to serialize state changes. Signal-With-Start and Update-With-Start deliver to a workflow ID or start one. Continue-as-New is not allowed inside Update handlers. Update IDs dedupe across Continue-as-New — [Temporal message passing](https://docs.temporal.io/develop/typescript/message-passing)
- Vercel Workflow SDK: a start hook token admits one run per domain token, and `resumeHook` routes to the owner — [Workflow SDK idempotency](https://workflow-sdk.dev/docs/foundations/idempotency)
- DBOS: queues with per-server "worker concurrency" limits — [DBOS architecture](https://docs.dbos.dev/architecture)
- Cloudflare Agents: each agent is a Durable Object with "a durable identity, local SQL storage… scheduled work, and recoverable execution", scaling to "tens of millions of instances" — [CF Agents](https://developers.cloudflare.com/agents/)

### Inferences
- For this harness, the per-task "inbox plus single runner" design maps cleanly to Restate Virtual Objects or Cloudflare DOs. In Postgres, it is a lease row per task (`SELECT … FOR UPDATE SKIP LOCKED` or an advisory lock) plus an inbox table that the runner drains at each loop boundary. That gives "merge at the next model turn" without cancelling a half-done tool call.
- Inngest `cancel` is dangerous mid-booking: the current step finishes, then the run is cancelled, and the outcome is left for nobody to handle.

### Gaps
- I didn't fetch the Cloudflare docs confirming single-threaded input gates on Durable Objects.
- I didn't fetch the Inngest `cancelOn` or keyed `concurrency` docs.

## 5. Versioning: changing agent code while runs are paused

### Takeaway
Replay engines need explicit versioning: patches, pinned deployments, or routing old runs to old code. This is the biggest hidden cost when runs sit paused for days. Agent loops reduce it, because the "plan" lives in data (messages and tool results), not code paths. The fewer, coarser and more stable the durable steps, the less there is to version.

### Cited Findings
- Temporal (TS): `patched('id')` writes a marker so in-flight runs replay the old branch, followed by `deprecatePatch()` and then removal. Alternatives are cutting over to a new workflow name, or Worker Versioning with Deployment Versions that pin runs to old workers. The pre-2025 experimental Worker Versioning was "scheduled for removal from Temporal Server in March 2026" and is superseded. Use replay tests to check whether a patch is needed — [Temporal TS versioning (updated 2026-11-03)](https://docs.temporal.io/develop/typescript/versioning)
- Restate: deployments are immutable, new requests go to the latest version, and existing requests "continue on their original deployment until completion" — [Restate services](https://docs.restate.dev/concepts/services)
- DBOS: patching, or versioning where "workflows only recover to processes running compatible code". Auto-upgrade is an Enterprise feature — [DBOS architecture](https://docs.dbos.dev/architecture)
- Vercel Workflow SDK: there is little general guidance on the pages I fetched. Runs below spec version 8 can't be taken over with `experimental_force`. Postgres World migrations require stopping old-version workers first — [Workflow SDK idempotency](https://workflow-sdk.dev/docs/foundations/idempotency)
- Cloudflare Workflows: step names are cache keys, so renaming or reordering steps changes what replays — [CF rules](https://developers.cloudflare.com/workflows/build/rules-of-workflows/)

### Inferences
- Restate-style "old runs finish on old code" means you keep old deployments alive for as long as the longest wait, which can be days. On serverless that is cheap; on servers it is operational overhead.
- With a hand-rolled Postgres task table where each wake is a fresh "load state, run one model turn, persist" cycle, there is no replay, so there is no determinism or versioning problem. You version the persisted state schema instead.

### Gaps
- I didn't confirm Inngest's and Cloudflare's official versioning guidance for in-flight runs.
- I didn't fetch the GA status of Temporal's current Worker Versioning.

## 6. Trade-offs: own Postgres task table plus scheduler vs a durable-execution engine

### Takeaway
For a small TS team whose agent mostly **waits** (hours or days) and takes a handful of side-effecting actions per task, the core value of an engine (step memoization and replay) is less important than four things it doesn't solve anyway: business-level idempotency keys, an inbox per task, single-runner-per-task, and reconciliation of unknown outcomes. The lowest-lock-in options are a Postgres task, lease and timer table (or DBOS as a library on that same Postgres). Inngest, Restate and Vercel Workflow trade some lock-in for far less plumbing. Temporal is the most mature, but it is the heaviest to run and to version.

### Cited Findings
- DBOS needs only Postgres, uses 1 write per step, and handles about 1,000 steps per second per vCPU. Conductor (paid) adds cluster-wide recovery — [DBOS architecture](https://docs.dbos.dev/architecture)
- Temporal Cloud: pay-as-you-go from $0 with support at 10% of usage. Business from $500/month (2.5M Actions included). $50 per million Actions at the first tier. Active storage $0.042 per GBh — [Temporal pricing](https://temporal.io/pricing)
- Cloudflare DOs: $5/month minimum, and an example of about 1.5M requests per month estimated at about $5.15 — [DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
- LangGraph's own docs recommend an outbox row outside the checkpointer to tell "never accepted" from "accepted but lost" — [LangGraph checkpointers](https://docs.langchain.com/oss/python/langgraph/checkpointers)
- Restate positions itself as giving resilience "without requiring teams to build custom queues, checkpoints, or replay logic", independent of any agent SDK — [Restate blog](https://restate.dev/blog/durable-ai-loops-fault-tolerance-across-frameworks-and-without-handcuffs/)

### Inferences (comparison for this harness)

| Option | Fit | Main cost or risk |
|---|---|---|
| Own Postgres (task, inbox, actions ledger, timers; lease with SKIP LOCKED; cron or worker poller) | Best control, no lock-in, no replay or determinism rules, and it is the same DB the harness already uses | You build retries, backoff, timers, observability and a stuck-lease sweeper. Easy to get subtly wrong |
| DBOS (TS lib on Postgres) | Closest to "own Postgres" with durable steps added | Replay determinism, and versioning features gated to Enterprise |
| Inngest | Strong TS, `waitForEvent` with match, singleton and debounce, managed | Vendor control plane, 24-hour dedupe windows, possibly lost early events |
| Restate | Virtual Objects fit "one runner per task plus inbox" exactly. Durable promises for approvals | Runs a Restate server or cloud. Old deployments must stay up while runs are paused |
| Vercel Workflow SDK | Clean DX, hooks by domain token, stepId keys | Young: it renamed and moved docs, and versioning guidance is thin |
| Cloudflare Agents + Workflows | Per-agent DO, near-zero idle cost, 5-year waits | Platform lock-in (Workers runtime), and DO eviction semantics |
| Temporal | Most mature, rich messaging and versioning, GA OpenAI Agents SDK integration | Operational weight, versioning discipline, cost per signal and timer |
| AgentCore / Step Functions | AWS-native | AgentCore caps async jobs at 8 hours. Not a multi-day orchestrator by itself |

- Whichever you choose, the irreducible parts are the same: (1) an action ledger keyed on intent with states including `unknown`, (2) inbound dedupe on provider message IDs (kept 7 days or more), (3) one runner per task with an inbox merged at turn boundaries, (4) give-up times and reminders as durable timers, and (5) reconciliation jobs for `unknown` outcomes.

### Gaps
- I didn't fetch pricing for Inngest, Restate Cloud or Vercel Workflow, so I can't compare costs across all options.
- I found no primary-source data on team-size fit or operational hours for each engine. The table's "fit" column is my inference.
