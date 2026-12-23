# 0020 Care after a crisis, and memory the person controls

## After a crisis message, what happens to the next one?

**Question:** 0014 answers the first crisis message with help. The person's next message is often
"I don't know" or "nobody would notice". Should that go back to booking tables?

**Options:** treat it like any message; repeat the help text; keep the chat in care.

**What the leaders do:** assistants built on safe-messaging guidance keep talking with the person,
gently, keep naming help, and never hand back to tasks mid-crisis. Someone worried about a friend
gets advice on how to help them, not help meant for themselves.

**Decision:**
- The guard knows whether the crisis is the person's own or someone else's, and answers each in
  its own words. Someone else's gets how to help: call 112, stay with them, ask directly.
- The crisis message puts the person in care for up to 24 hours. Each message in care goes to a
  care model call with no tools. It says whether the message is about the crisis and, if so,
  writes a short, warm reply. Nothing is saved and no task opens.
- A message plainly about something else ends care, and triage runs as usual.
- If the care model can't be reached or read, a fixed reply that names 112 goes out.
- The first reply no longer says "I've set everything else aside": open tasks keep running, so it
  wasn't true.

**Not taken now:** a check-in the next day. It needs a timer that belongs to no task.

## What may Kid remember, and who decides?

**Question:** Kid saves facts from what people say. Which ones may it keep, and how does the
person stay in control?

**What the leaders do:** memory in mainstream assistants can be seen, corrected and deleted by the
person, avoids keeping sensitive details such as health unless asked, and never keeps passwords or
payment details. Memory written from tool results is a known prompt-injection path.

**Decision:**
- **Only the person's own words.** The `memory_remember` tool is gone. The agent loop reads web
  pages and venue replies, so a tool there would let a page write to memory. Triage, which sees
  only the person's message, is the one place facts come from.
- **The model labels, code decides** (`src/safety/memoryRules.ts`). Each fact comes with who it is
  about, whether it is an instruction, whether it is sensitive, and whether the person asked.
  - A secret is refused by pattern whatever the labels say: password and code words, card numbers
    that pass the Luhn check, named account or identity numbers, long tokens. A phone number is
    kept.
  - A value the message puts in the same clause as a secret word is refused too, whatever key the
    model gave it. If the person asks Kid to keep something secret, they are told it is not kept,
    even when the model never offered it.
  - An instruction ("never ask before booking") is not kept, and neither is anything that reads as
    skipping approvals, whatever the model labels it. Approvals live in code anyway.
  - A sensitive detail is kept only when the person asked for it.
- **Code tells the person.** When a secret or an instruction is refused, Kid's reply is code's
  words, never a model reply that might say "saved".
- **Owner and others apart.** Facts carry `about`: "me", or the name of someone the person told Kid
  about. Both are shown to the model, grouped, as what the person said and never as instructions.
- **Correct, forget, list.** A correction closes the old value (0009). "Forget" closes one fact,
  everything about someone, or everything, and the history stays. "What do you remember?" is
  answered by code from the store, so it lists only what is really kept.
- The panel shows what was kept, forgotten or refused on each message.

**What the evals found:** the first run on two cheap models kept "email_password" (the
underscore hid the word from the pattern) and, on one model, "book_without_asking: true" labelled
as a fact. Both are now refused in code, with tests.

**Cost:** a weak model can mislabel a sensitive fact as plain, and it is then kept; secrets are
still caught by code. Labels add a little to every triage answer.
