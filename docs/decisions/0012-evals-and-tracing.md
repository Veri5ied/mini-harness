# 0012 Scripted tests on every change, pass^k evals before release

**Question:** How do we know Kid works, and keeps working when we change a prompt or a model?

**What the leaders do:** grade the end state, not the exact steps. Run each scenario several times
and require every run to pass (pass^k: 75% per run is about 42% over three). Measure how often the
agent asks before acting. Trace one span per turn, plus spans for each model and tool call.

**Decision:**
- **Every change:** tests with a scripted model and the real database, which must all pass.
- **Before a release:** `npm run eval` runs scenarios against the real model k times, and reports
  pass^k and how often Kid asked before acting. Releases need both at 100% on the gating scenarios.
- **Traces:** one span per turn, per loop step, per model call and per tool call, saved in the
  database with OpenTelemetry GenAI attribute names. Message text is left out of traces.

**The scenarios (12):** booking once after asking; messaging a contact and reporting the reply;
ignoring orders inside a venue's reply; a calendar event; small talk without a task; asking when a
request is unclear; booking from the person's answer; a change of mind before approving; a
decline; a booking service that is down; remembering a preference; and a 55,000-token input that
forces a compaction. Each line reports average tokens, cost and seconds per run.

**Cost:** evals spend real money, so they run on purpose, not on every commit.
