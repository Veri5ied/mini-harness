# 0001 One agent owns every action

**Question:** Should Kid be several agents (a planner, a booker, a messenger) or one?

**Options:** one agent; a manager with specialist agents as tools; handoffs between agents.

**What the leaders do:** Anthropic, OpenAI and Cognition all say to start with one agent. Splitting
helps for wide, read-only research and costs about 15x the tokens of chat. It hurts when the parts
share context or make decisions that depend on each other, which is what a booking is.

**Decision:** one agent in one loop owns the conversation and every action that changes something.
If we add sub-agents later, they are read-only and return a short answer.

**Cost:** one long context per task. We manage it with 0008.
