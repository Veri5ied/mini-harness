# 0008 Stable prefix, append-only conversation

**Question:** What does the model see, and how do we keep it cheap and correct?

**What the leaders do:** cache hit rate is the key cost metric (Manus). Keep the start of the prompt
stable and append only, keep errors in, load data when needed (Anthropic). Current Claude models
also check that earlier history was not edited.

**Decision:**
- The system prompt and the tool list never change within a deployment, and tools are sorted.
- The conversation is append-only. The time, the task's facts and the person's memory go in a
  dated note that the context step appends at the start of each turn, never in the system prompt.
- The full model answer, thinking blocks included, is saved and sent back as it was.
- Tool errors stay in the conversation, so the model can correct itself.
- The ledger, approvals and waits live in tables, not in the conversation, so compaction can never
  lose them.

- **Compaction (added):** agent calls compact on the server once input reaches 150,000 tokens
  (`compact_20260112`). We send our own summary instructions: keep the person's details, the ids
  tools returned, what is waiting and what is left, and call no tools (with tools defined, the
  model otherwise sometimes calls one instead of summarizing). The `compaction` block is saved and
  sent back like any other; the API ignores what comes before it, so we still send every message
  and our history stays append-only. Token counts add up `usage.iterations`, because the
  top-level counts leave out the summary step. The summary is never shown to the person.
- A second cache breakpoint on the system prompt keeps it cached when a compaction rewrites what
  follows.

**Cost:** a compaction is an extra model call, and the summary loses thinking from before it. The
ledger, facts and turn note hold the real state, so what a summary can lose is reasoning, not
facts. Eval 12 checks that a detail buried in 55,000 tokens survives one.
