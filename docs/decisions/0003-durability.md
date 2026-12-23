# 0003 Save after every effect, then rerun the turn

**Question:** What happens when the process dies in the middle of a turn?

**Options:** a replay engine (Temporal, Restate, Inngest, Vercel Workflow); checkpoints (DBOS,
LangGraph); our own tables, with "load state, run one turn, save".

**What the leaders do:** every engine reruns a step that crashed. None makes an outside action
happen exactly once; they only record its result once. Replay engines also require deterministic
code and careful versioning.

**Decision:** our own tables. Every effect is saved before the next one: each model answer and tool
result is appended to the conversation, each action is in the ledger, each message is in the outbox.
A task left `active` with no lease holder crashed mid-turn, and the next tick runs it again. The
rerun is safe because of 0004.

A crash backs off before the rerun: 2 seconds, then 4, doubling up to a minute, like Temporal's
default retry policy. The task the turn reached waits too, whichever key ran it. Three crashes in a
row fail a task and tell the person. A new message whose turn crashes three times before any task
exists, most often because the model can't be reached, gets "I can't reach my model right now" and
is let go. Without these, a provider that refuses every call (no credits, a bad key) was retried on
every tick, forever.

**Cost:** we write the inbox, timers and leases ourselves (about 200 lines). There is no replay, so
no determinism rules and no versioning problem for paused tasks. If this grows, DBOS on the same
database is the smallest step up.
