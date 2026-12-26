# 0026 Each person brings their own key

**Question:** Who pays for model calls on the hosted Kid, and where does the key live?

**Decision:**
- Each person pastes their own OpenRouter key and picks a model. There is no shared key.
- The key is checked with OpenRouter first, then sealed with AES-GCM under a secret of the Worker's
  and the person's id, and kept in that person's own Durable Object. It is never sent back to the
  browser. It has to be on the server, or reminders and long tasks would stop with the tab.
- Forgetting the key deletes it.
- When a model doesn't answer, Kid says why in the person's terms: rate-limited, can't chat, or
  out of credits.
