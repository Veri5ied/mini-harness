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

**Cost:** long tasks grow their context. Server-side compaction is the next step when we need it.
