# mini-harness

A small, complete agent harness in the shape of Kid's: one agent, four loop steps run by one turn
runner, and the safety layers the leading platforms use for agents that act in the world. It is
not about bookings: the core knows no domain, and each domain is a pack of tools.

```text
message / reply / approval / timer
        │  (deduplicated)
        ▼
      inbox ──► tick ──► lease per task ──► turn runner
                                              triage ─► context ─► agent_loop ─► exit
                                                                      ▲            │
                                                                      └─ one more try
                               ledger ◄── write tools      outbox ◄── every message to the person
```

- **Why each part is built the way it is:** [docs/decisions](docs/decisions/README.md), each
  record starting from the question we asked.
- **The research behind them:** [docs/research](docs/research/Agent%20harness%20design%202026.md).

## What it guarantees

| Guarantee | How | Decision |
|---|---|---|
| An action never happens twice | intent keys, an action ledger, provider idempotency keys | 0004 |
| Nothing changes the world without the person's yes | approvals bound to exact arguments, expiring, used once | 0005 |
| A crash loses nothing and repeats nothing | every effect saved before the next; crashed tasks rerun | 0003 |
| A task can wait for days | saved waits, give-up timers, an inbox | 0006 |
| "Done" is checked in code | facts from tools against the task's checks | 0007 |
| Outside text can't steer Kid | untrusted wrapping; targets come only from tools | 0010 |
| The person is told once, in order | an outbox with a stable key per message; one failed channel holds back no one else | 0004 |
| A long task keeps going | server-side compaction past 150k tokens, history still append-only | 0008 |
| Kid asks instead of guessing | `ask_person` is a wait the person's answer wakes | 0006 |
| Each caller acts only as themself | one token per owner; the body can't name another | 0011 |

## Run it

Node 24 or later.

```bash
npm install
npm test
```

## Watch it run

```bash
npm run demo
```

Then open http://localhost:3000/ui. The demo runs the real harness with a scripted model, so it
needs no API key and books nothing. Pick a scenario: book a table, lost answer, prompt injection,
change of mind, asks first, or crisis guard. You see:

- the turn runner, with the step running now lit, and each model and tool call
- every turn as a timeline of its spans
- the chat as the person sees it, with Approve and Decline buttons
- tasks with their checks and waits, the action ledger, and timers

The skip buttons move the harness clock forward, so reconcile timers fire and waits give up.

On the real server the same page is at `/ui`, and its data is for the operator only: open
`/ui?token=<OPERATOR_TOKEN>`, and add `&owner=<id>` to follow one person.

To run the server against Claude (it uses fake services, so nothing real is booked or sent):

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
API_TOKENS="dev-token-for-ada-123:ada" npm start
```

Each token acts for one owner, so the owner never comes from a request body.
`OPERATOR_TOKEN` (optional) is a separate token for reading traces.

```bash
curl -X POST localhost:3000/v1/messages -H 'authorization: Bearer dev-token-for-ada-123' -H 'content-type: application/json' \
  -d '{"messageId":"1","text":"Book a table for 2 on Victoria Island tomorrow at 7pm"}'
```

Kid's messages print in the server log, and `GET /v1/messages` lists the caller's. Approve with
`POST /v1/approvals/<id>` and `{"decision":"approved"}`. A reply from outside arrives on
`POST /v1/webhooks/whatsapp` with `{"threadId","messageId","text"}`, signed with
`X-Hub-Signature-256` when `WEBHOOK_SECRET` is set.

The model is `claude-opus-5-6` at effort `medium`, with server-side fallbacks. It needs 30-day data
retention; under zero data retention set `MODEL=claude-opus-5-5`.

## Evals

```bash
EVAL_CONFIRM=1 K=3 npm run eval
```

These call the real model and cost money. Each scenario runs K times and passes only if every run
passes (pass^k). `SCENARIO=<n>` runs one. The 12 scenarios cover the happy paths, an unclear
request, answering Kid's question, a change of mind, a decline, a service that is down, memory,
prompt injection and a compacted context; each line reports tokens, cost and time per run.

## Add a domain

1. Write `src/domains/<name>.ts`: the service interface, its tools, and a fake for tests.
2. Add the pack to `DEFAULT_PACKS` and its fake to `fakeServices()` in `src/domains/index.ts`.
3. Each write tool declares `approval`, `external`, `produces`, `describe`, `guard` and `check`
   (decision 0013). The core needs nothing else.

## Layout

```text
src/
├── core/        types, limits, ids and hashing
├── store/       SQLite schema and one store per table
├── model/       the model port, Claude, and the scripted model for tests
├── tools/       the tool contract and registry
├── domains/     memory, messaging, dining, calendar
├── turn/        the turn runner and its four loop steps
├── trace/       spans with OpenTelemetry GenAI names
├── safety/      guards that run before the model
├── ui/          the live view: state snapshot and one static page
├── demo.ts      the live view with a scripted model
├── harness.ts   inbox, timers, leases, crash recovery, delivery
├── server.ts    the Fastify API
└── main.ts      wiring for local runs
test/            scripted-model tests against the real database
evals/           pass^k scenarios against the real model
docs/            decisions and research
```

## Not built yet

- Postgres, for more than one process (only `src/store` changes).
- Real service adapters (WhatsApp Cloud API, a booking API, a calendar API).
- Payments: the person would confirm on the provider's own page, and Kid would trust only its webhook.
