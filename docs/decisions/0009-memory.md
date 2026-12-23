# 0009 Dated facts, never the ledger

**Question:** What should Kid remember about a person between tasks?

**What the leaders do:** two families: small memory the agent edits and always sees (Letta blocks,
Anthropic's memory tool), and facts extracted from conversations, with dates so old ones are
superseded (Zep/Graphiti, Mem0). Known failures: stale facts, contradictions, clutter, two writers
overwriting each other, and sensitive data being saved.

**Decision:**
- Memory is a list of facts per person: key, value, `valid_from`, `valid_to`.
- Remembering a key closes the old fact and opens a new one in one transaction, so history stays.
- Only current facts go into the turn note, capped at 50.
- Facts come only from the person's own words, and code refuses secrets, instructions and unasked sensitive details (0020).
- Bookings, approvals and payments are never stored in memory: the ledger is the record.

**Cost:** no recall by meaning yet. A person with hundreds of facts would need search.
