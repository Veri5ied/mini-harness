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
| A crisis gets help first, and care after | a phrase guard before any model; then replies with no tools until the person moves on | 0014, 0020 |
| Sums, conversions and dates are exact | worked out in code; the model only reads the answer | 0023 |
| Each person's data is apart from everyone else's | one Durable Object and SQLite per person on Cloudflare | 0025 |
| The shared playground serves only people with the code | refuses to face a network without one | 0024 |
| Kid opens only links it was given, never private addresses | URLs from the person, a search or a page; addresses checked as the socket connects | 0022 |
| A reminder arrives once, at the person's local time | code converts local time, the harness sends it with no model call | 0022 |
| Memory holds only what the person said, and never a secret | facts from triage only; code refuses secrets and instructions; the person can list, correct and forget | 0009, 0020 |
| Kid follows the chat after a task ends, without secrets, crises or forgotten things | recent messages, running notes and `chat_search`; code leaves the rest out | 0029 |

## Run it

Node 24 or later.

```bash
npm install
npm test
```

## Watch it run

```bash
npm run play                                   # Claude: ant auth login, or set ANTHROPIC_API_KEY
PROVIDER=openrouter npm run play               # OpenRouter: set OPENROUTER_API_KEY
PROVIDER=openrouter MODEL=z-ai/glm-5.3:free npm run play   # a free model
MODELS=anthropic:claude-opus-5-6,openrouter:z-ai/glm-5.3:free npm run play   # Claude, and a free model when Claude can't answer
```

Or start it with no key at all, click the model chip in the page, paste your own OpenRouter key and
pick any of the models that can run Kid (they take tools and a JSON schema), with their prices and
a free filter. The key is saved in that browser only and sent only to the playground on your
computer, which keeps it in memory to call OpenRouter and never logs or saves it.

Then open http://localhost:3000/ui and talk to Kid. Every model call and every service is real.
Kid only gets tools for services that are connected: today that is web search (with an OpenRouter
key), reading pages, maps, weather, currency, reminders, lists and a calculator. Only web search
needs a key. It listens on 127.0.0.1 only.

- **The chat** shows your messages, and under each one the steps Kid took: each model call with
  what it decided, each tool it used or prepared, and each check. Open a step to see the model,
  time, tokens, cost, the tool's input and what it returned. Approve or decline in the chat.
- **Inside the harness**, always beside the chat: what it is doing right now, the turn runner,
  tasks with their checks and waits, the action ledger, timers counting down, and the raw trace.
- **Things to try**: a web search (about $0.007 a search, on your OpenRouter credits), reading a
  hotel's own page, a reminder, a booking Kid can't do yet, a vague request, remembering, a secret
  it refuses, and what it remembers.

On the real server the same page is at `/ui`, and its data is for the operator only: open
`/ui?token=<OPERATOR_TOKEN>`, and add `&owner=<id>` to follow one person.

To run the server against Claude. It loads only the services whose credentials are set; with
`OPENROUTER_API_KEY` it has web search (`WEB_MODEL` picks the model that reads the pages):

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
API_TOKENS="dev-token-for-ada-123:ada" npm start
```

Each token acts for one owner, so the owner never comes from a request body.
`OPERATOR_TOKEN` (optional) is a separate token for reading traces.

```bash
curl -X POST localhost:3000/v1/messages -H 'authorization: Bearer dev-token-for-ada-123' -H 'content-type: application/json' \
  -d '{"messageId":"1","text":"Find me a good place to eat in Port Harcourt"}'
```

Kid's messages print in the server log, and `GET /v1/messages` lists the caller's. Approve with
`POST /v1/approvals/<id>` and `{"decision":"approved"}`. A reply from outside arrives on
`POST /v1/webhooks/whatsapp` with `{"threadId","messageId","text"}`, signed with
`X-Hub-Signature-256` when `WEBHOOK_SECRET` is set.

The model is `claude-opus-5-6` at effort `medium`, with server-side fallbacks. It needs 30-day data
retention; under zero data retention set `MODEL=claude-opus-5-5`.

To use any model on OpenRouter instead, set `PROVIDER=openrouter` and `OPENROUTER_API_KEY`, and
optionally `MODEL` in OpenRouter's naming (default `anthropic/claude-opus-5.6`). The server, the
playground and the evals all read these. That path has no server-side compaction or fallbacks, and tool
inputs are not guaranteed to match their schema (Zod still refuses a bad one); see decision 0016.

## Evals

```bash
EVAL_CONFIRM=1 K=3 npm run eval
```

These call the real model and cost money. Each scenario runs K times and passes only if every run
passes (pass^k). `SCENARIO=<n>` runs one, `SCENARIO=3,7` several. The 17 scenarios cover the happy paths, an unclear
request, answering Kid's question, a change of mind, a decline, a service that is down, memory,
reminders, reading a page, prompt injection and a compacted context; each line reports tokens, cost and time per run.

## Add a domain

1. Write `src/domains/<name>.ts`: the service interface and its tools.
2. Add the pack to `ALL_PACKS` in `src/domains/index.ts`, and a stand-in to `test/fakes.ts` for
   tests and evals.
3. Write the real adapter and put it in the server's services when its credentials are set. Kid
   gets the domain's tools only then (decision 0021).
4. Each write tool declares `approval`, `external`, `produces`, `describe`, `guard` and `check`
   (decision 0013). The core needs nothing else.

## Layout

```text
src/
├── core/        types, limits, ids and hashing
├── store/       SQLite schema and one store per table
├── model/       the model port, Claude, OpenRouter, and the scripted model for tests
├── tools/       the tool contract and registry
├── domains/     messaging, dining, calendar, web search
├── turn/        the turn runner and its four loop steps
├── trace/       spans with OpenTelemetry GenAI names
├── safety/      the crisis guard and care, and what memory may keep
├── ui/          the live view: state snapshot and one static page
├── playground.ts  chat with Kid on a real model, with the live view
├── harness.ts   inbox, timers, leases, crash recovery, delivery
├── server.ts    the Fastify API
└── main.ts      wiring for local runs
test/            scripted-model tests against the real database
evals/           pass^k scenarios against the real model
docs/            decisions and research
```

## Not built yet

- Postgres, for more than one process (only `src/store` changes).
- Real adapters for messaging, dining and calendar. Their tools exist and are tested against
  stand-ins, but Kid isn't offered them until a real service is connected.
- Payments: the person would confirm on the provider's own page, and Kid would trust only its webhook.

## Deploy

Kid runs free on Cloudflare Workers: one Durable Object per person, holding that person's own
SQLite (memory, tasks, reminders, lists), with alarms as the clock and invite links as accounts.
See [docs/deploy.md](docs/deploy.md) and decision 0025.
