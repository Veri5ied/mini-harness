# 0010 Untrusted text is data; code picks recipients

**Question:** A reply from outside (a venue, a contact, a web page) can contain instructions. How do we stop it steering Kid?

**What the leaders do:** the "lethal trifecta" is private data, untrusted content and a way to send
things out. Kid has all three by design. Even the best safeguards still let about 1% of attacks
through, so the approval gate is the main defence, not an extra.

**Decision:**
- Outside replies enter the conversation wrapped in `<untrusted_external_message>`, with a note
  that they are data.
- Who or what Kid may act on comes from the task's **targets**, which only tools write (a search, a
  contact lookup). A tool's `guard` refuses any other target, whatever the model asks.
- Every message and booking still needs the person's approval of the exact text and details (0005).

**Cost:** Kid can't act on anything a tool didn't return for this task.
