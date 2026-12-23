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
- **Real calls only.** `npm run play` is a chat with Kid on a real model (Claude, or any model on
  OpenRouter), against real services only (0021). A scripted demo was tried first and dropped: people could
  not tell it apart from the real thing, which is the opposite of what the view is for.
- **Bring your own key.** The page has a model picker: paste an OpenRouter key and choose from the
  models that take tools and a JSON schema, which is what Kid needs. The key stays in the browser
  and goes only to the playground on the same machine, which listens on 127.0.0.1 and holds it in
  memory. Anyone can try Kid on their own account and on any model, which is also the plainest
  way to show that the harness, not the model, keeps a task right (0017).
- **Everything on screen.** The chat is on the left. Beside it, always open, is what the harness
  is doing now, the turn runner, tasks, the ledger, timers and the raw trace, so someone watching
  sees the whole system without asking for it.
- **A story, not a trace.** Under each message the chat shows the steps Kid took in plain words:
  each model call with what it decided, and each tool used or prepared. Opening a step shows the
  model, time, tokens, cost, the tool's input and what it returned. It is built from the spans and
  each task's conversation.

## Not taken

- Server-sent events: less traffic, but a connection to manage for a view that is fine at 300 ms.
- A React app: a build step and a dependency tree for one page.
- Exporting to a hosted tracing tool: worth doing for production, but it does not show the
  ledger, the approvals or the timers, and it needs an account to look at.
