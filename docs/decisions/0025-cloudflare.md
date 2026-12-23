# 0025 Kid on Cloudflare Workers

**Question:** How does Kid run for real, always on and free, with each person's data kept apart?

**What the leaders do:** Cloudflare's own agent platform gives each agent instance a Durable Object:
one single-threaded object per user, holding its own SQLite and waking on alarms. Stateful agent
hosts put one user's state in one place, and never in a shared process's memory.

**Decision:**
- **One Durable Object per person** (`src/cloud/kid.ts`). Its SQLite holds that person's whole
  harness database: memory, tasks, the ledger, approvals, reminders, lists and traces. Nobody's data
  sits in the same database as anyone else's.
- **The same harness code.** The database layer takes an engine (`SqlDriver`): node:sqlite on a
  server (`NodeSqlite`) and a Durable Object's SQL on Cloudflare (`DurableSqlite`). Both are
  synchronous SQLite, so the turn runner, stores and tools don't change.
- **Alarms are the clock.** A message or an approval sets the alarm for now. The alarm runs ticks
  until there is no work, then sets itself for `Harness.nextWake()`: the next timer, reminder,
  lease or retry. With nothing scheduled, the object sleeps and costs nothing.
- **Invite links are the accounts.** A link is the person's id signed with `INVITE_SECRET` (HMAC,
  Web Crypto). Opening it sets an HttpOnly, Secure, SameSite=Lax cookie. The Worker gets the person
  from that cookie only, never from a body or a query. `REVOKED` lists ids whose links no longer
  work. Writes need a JSON body and, when the browser sends one, this site's own origin.
- **Pages** are read with `fetch` and `HTMLRewriter`. Parsing a 200 KB page in JavaScript took
  11–19 ms of CPU, more than the Free plan's 10 ms; HTMLRewriter parses in native code. Workers
  reach only the public internet, and IP literals, local names, odd ports, credentials and non-web
  schemes are refused at every redirect.
- **Free by default.** Only free OpenRouter models are listed (`MODELS`), and web search, which
  costs per search, is off (`WEB_SEARCH`). The page polls every 3 s, every 1 s while a turn runs, and
  every 15 s when the tab is hidden, since every poll counts against the daily request quota.

**Checked in `wrangler dev`**, Cloudflare's local runtime:
- A forged invite, or one person's signature on another's name: 403. No cookie: 401.
- A form post: 415. A post from another origin: 403.
- A full turn ran on the alarm. With no model it retried and then told the person, and a second
  person saw nothing of it.
- Pages: GitHub (`http` redirected to `https`) and Wikipedia were read. `127.0.0.1:8787`,
  `169.254.169.254`, `localhost`, `file:` and port 8443 were refused.
- After the fix below, the alarm stays quiet once there is no work.

**Found and fixed while checking:** with no outside sender, unsent messages made `nextWake` answer
"now" for ever. The alarm fired every second, which would have used up the free quota in a day.

**Limits of the Free plan:**
- 100,000 Worker requests a day, and as many Durable Object requests.
- 10 ms of CPU per invocation. A warm turn took 3 ms on a Mac, but this hasn't been measured on
  Cloudflare yet.
- 5 GB of storage.
- OpenRouter free models allow about 50 requests a day with no credits. Each message is one to four
  model calls.

**Not built yet:** WebSockets in place of polling, Workers AI as a free model, and a way to export
or delete a person's data.
