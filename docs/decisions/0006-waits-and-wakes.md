# 0006 Saved waits, timers, and an inbox

**Question:** How does a task wait days for a venue's reply, and what happens when a new message
arrives while a turn is running?

**What the leaders do:** durable sleeps and "wait for event" with a timeout (Cloudflare, Inngest,
Vercel, Temporal); one writer per key with a queue (Restate, Inngest singleton).

**Decision:**
- A waiting task saves what it waits for and when to give up. A timer fires at give-up time.
- Everything that arrives goes into an **inbox** first, deduplicated, and is picked up by the
  context step at the start of the next turn. Nothing races a running turn.
- One turn per task at a time, enforced by a **lease** in the database.
- Kid tells the person what it waits for, once per wait.

**Asking the person (added):** a question is a wait like any other. The core `ask_person` tool
stops the turn, sends the question once, and waits up to three days; the person's next message
about the task wakes it. Before this, a question ended the plan unfinished and the task failed.

**Cost:** a task notices new input at the next tick (one second by default), not mid-turn.
