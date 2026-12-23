# 0015. How do people see the harness work?

## Question

A harness is hard to trust from logs. How does someone see a turn run, step by step, without
reading traces by hand?

## What others do

- LangGraph Studio draws the graph and lights the node that is running.
- Temporal's UI shows each workflow's event history and its timers.
- The Inngest and Trigger.dev dashboards show each run as a timeline of steps.
- Langfuse and other tracing tools show a trace as a waterfall of spans.

They all draw from data the engine already keeps. None adds a second record just for the view.

## Decision

One page at `/ui`, served by the harness itself, polling one state endpoint.

- **Same data, no second record.** The page reads the tables the harness already writes: inbox,
  outbox, tasks, actions, approvals, timers and spans. The tracer also keeps the spans that have
  not ended yet, in memory, so the page can show the step that is running now.
- **No build step.** One HTML file with plain JavaScript. Anyone can read it.
- **Polling, not a socket.** Three times a second is enough to watch a turn, and it needs no
  connection state. Each panel redraws only when its own data changed.
- **Operators only on a real server.** The state holds every owner's messages, so it needs the
  operator token, like the trace endpoint. Owner tokens get 403.
- **A demo anyone can run.** `npm run demo` runs the real harness with a scripted model that
  takes a moment per call. It needs no key and books nothing, and the page says plainly that no
  model is called. `npm run demo:live` sends every model call to a real model. Both have six
  scenarios, and buttons to approve, decline and move the clock forward.
- **A story, not a trace.** The main column says what happened in plain words: each message, each
  model call with what it decided and what it cost, and each tool run with what it returned. It is
  built from the spans and each task's conversation. The raw spans are one click away.

## Not taken

- Server-sent events: less traffic, but a connection to manage for a view that is fine at 300 ms.
- A React app: a build step and a dependency tree for one page.
- Exporting to a hosted tracing tool: worth doing for production, but it does not show the
  ledger, the approvals or the timers, and it needs an account to look at.
