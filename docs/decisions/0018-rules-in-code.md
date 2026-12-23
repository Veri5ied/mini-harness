# 0018: Which rules can a weak model break?

**Question:** real runs on small models broke rules the prompt states. One prepared two bookings
for one request. One answered "remember I'm allergic to peanuts" with "Got it" and saved nothing.
One searched hotels, found good ones, said it couldn't book them, and the harness dropped that
answer and blamed a missing table. If a rule matters, can it live in the prompt?

**What the leaders do:** they put what must hold in code or in the shape of the answer. OpenAI's
Agents SDK runs guardrails beside the model; payment APIs key actions so one intent runs once;
ChatGPT's memory is a tool call, not a sentence; structured outputs make a field a decision the
model can't skip.

**Decision:** a rule the person relies on is enforced by the harness, not asked of the model.

- **One per task.** A tool can declare `onePerTask` (the dining booking does). The harness refuses
  a second one in the same turn ("ask the person which"), refuses one after the first is done or
  under way, and, if two approvals still arrive, runs the first and lets the other go with a
  message. A new one in a later turn still replaces an unanswered one, so a change of mind works.
- **Remembering is a field.** Triage's answer has a required `remember` list. The harness saves
  each fact before anything is said, and every triage call sees what is remembered, so a quick
  reply can recall it.
- **"I can't" is a tool.** `cannot_do(reason, found)` ends the task as not done and sends Kid's
  reason and findings as one plain reply. The tool can only say "I couldn't", so no status line is
  needed to keep a false "done" out. It must also say the next step, such as "Which one? I can
  message them on WhatsApp to book for you." With one, the task stays open for the answer, so the
  person picks and Kid carries on with everything it found; it ends only if nothing more can be
  offered. Kid's free text after a failed check is never sent: a model
  that only claims success would be believed, so there the harness speaks for itself.
- **Checks must fit.** Triage is told a table is not a hotel room: a check that doesn't fit the
  request is what made the hotel task fail in words about a table.
- **Failures in words.** A task that ends without its check says what never happened in plain
  words, not the fact's name.

**Proof:** `test/dining.test.ts` (one booking per request), `test/memory.test.ts`, and the
"saying it can't be done" test in `test/any-model.test.ts`.

**Cost:** a tool that legitimately does several of a thing in one task, such as messaging three
people, simply doesn't declare `onePerTask`. The domain decides; the core knows no domain (0013).

**Find or do.** Triage also says whether the person wants to find something out or to do something.
For "find", code drops every check: on gpt-4.1-nano, "find a hotel's phone number" came with the
check "someone Kid messaged has replied", and the task failed though the number was found. A
binary choice is far harder to get wrong than picking facts from a list.
