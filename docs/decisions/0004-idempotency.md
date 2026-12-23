# 0004 Intent keys and an action ledger

**Question:** How do we make sure a booking, message or payment never happens twice?

**What the leaders do:** key each action on what the person wants, not on the run or the attempt,
so a retry or a new plan can't repeat it. Provider dedupe runs out (Stripe and Inngest keep keys
about 24 hours), but our tasks wait for days, so we keep our own ledger with an `unknown` state and
check it again later.

**Decision:**
- An action's **intent key** is a hash of the task, the tool and its exact arguments. The ledger
  has one row per intent key; asking again returns the same row.
- States: `proposed`, `approved`, `submitted`, then `confirmed`, `failed` or `unknown`
  (also `rejected` and `expired`).
- The intent key goes to the outside service as its idempotency key.
- A call that fails without an answer is `unknown`, never `failed`. A timer checks it with the
  tool's `check()` before anything else runs.
- Every message to the person has a stable key in the outbox, and a key is sent once.
- Incoming messages and webhooks are deduplicated on their own IDs.

**Cost:** each tool that changes something must offer `check()`.
