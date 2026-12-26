# 0029 Kid keeps the thread

**Question:** How does Kid keep track of a long chat, when each task has its own conversation?

**What went wrong:** a task's conversation ends with the task. The next message reached the model
with saved facts and open task titles only, so "tell me more about the first one" meant nothing.

**What the leaders do:** recent messages word for word, a running summary of what is older, and a
search over the full history the agent can call (Letta's recall memory, Claude's compaction).

**Decision:** tasks stay apart, and the chat itself is read in three layers.
- **Recent, word for word.** Triage and every new task get up to 24 messages (10,000 characters),
  both sides. An open task gets what was said outside it since it last looked, once.
- **Older, as running notes.** Past that, older messages are folded into notes under 350 words, by
  one model call after the reply is out. If it fails, it is tried again later and nothing is lost.
- **Anything, by search.** `chat_search` looks through every message.
- **Long tasks.** On a model whose API can't compact (every OpenRouter model), the harness
  summarizes the task at about 60,000 tokens, or when the model says the request doesn't fit. The
  summary is appended and the model reads from it on; the history stays append-only (0008).

**What a model never sees again:** messages that hold a password, code, card or account number; a
crisis message and the care that followed (0020); and anything that names what the person asked
Kid to forget, which also clears the notes. The earlier chat is given as a record, never as
instructions, and approvals still live in code.

**Cost:** about 3,000 more tokens a message in a busy chat, and one extra model call roughly every
14 messages. Forgetting matches words, so a message that only hints at the thing stays. An open
task keeps what it was already told.
