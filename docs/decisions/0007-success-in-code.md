# 0007 Code decides a task is done

**Question:** Who says the task succeeded: the model or the harness?

**What the leaders do:** Anthropic found long-running agents declare victory too early unless
verification is required before "done". Code owns caps, permissions and the check that a task
succeeded.

**Decision:** each tool declares the facts it can produce (`produces`). Triage picks the task's
success checks from that list, for example `booking_confirmation` or `calendar_event`, or none for
a task that only finds or tells something. Only tools and the harness put facts on the task, never
the model's text. At exit, code checks the facts:
- met: done, and the model's last words go to the person
- missed, while an approval is still open: wait for the answer
- missed, and the person declined an action: cancelled, in the model's words
- missed, and a service already said no to an action: failed, without another try
- missed, and nothing other people can see was sent: one more try, once per task
- otherwise: failed, and the person is told what is missing

**Cost:** each new kind of task needs a fact that a tool can produce.
