# 0005 Approvals bound to exact arguments, with an expiry, used once

**Question:** How does the person approve an action, maybe hours later, safely?

**What the leaders do:** every framework pauses on a pending item and resumes on a decision. SDK
snapshots are not safe to rely on across days or SDK upgrades, and OpenAI's docs warn that saved
state isn't authenticated and approvals must be consumed atomically.

**Decision:**
- The approval is a row in our database, not a paused SDK state.
- It stores a hash of the exact arguments and an expiry. The person sees the exact action.
- Running the action consumes the approval in one statement, which checks the decision, the hash,
  the expiry and that it was not used. Changed arguments need a new approval.
- Each tool sets its tier: `read` tools run freely; `write` tools with `approval: "never"` (memory)
  run without asking; `approval: "always"` (messages, bookings, calendar changes) ask every time.
  Payments are not in this repo: the person would confirm them on the payment provider's own
  page, and Kid would trust only the provider's webhook.

**A change of mind (added):** when Kid asks for new approvals, any older one on the same task the
person hasn't answered is withdrawn: marked answered, its action parked, and the person told to
ignore it. Otherwise the task would wait for an answer to a request Kid no longer means, and a
late yes to the old request could still book it.

**Cost:** one more round trip with the person for each write.
