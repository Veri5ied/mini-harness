# 0014 A crisis guard runs before anything else

**Question:** A personal assistant that books tables will one day get a message about self-harm.
What must it do?

**Options:** let the model handle it; a classifier call; a phrase check before any model call.

**What the leaders do:** assistants that act for people name real help first and stop acting.
Safety checks that must never be skipped run in code, before the model, not as a prompt line.

**Decision:** `src/safety/crisis.ts` checks each message before triage. On a match Kid replies
with help (112 in Nigeria, or the local emergency number, and someone they trust), opens no task,
calls no model or tool, and saves nothing. Open tasks are left as they are.

**Considered and not taken now:**
- *Memory retrieval* instead of every current fact: at up to 50 facts, sending them all is cheap,
  and ranking by word overlap would drop "vegetarian" from a dinner booking. Worth it at scale.
- *Turn rules for sends outside*: every outside send already needs the person's approval of the
  exact text (0005), so a rule adds little until there is a surface that sends without asking.

**Cost:** a phrase list misses indirect wording and can catch a film title. A miss costs far more
than a kind reply to a false match. A fast classifier is the next step if reviews show misses.
