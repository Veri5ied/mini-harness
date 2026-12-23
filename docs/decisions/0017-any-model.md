# 0017: Does the harness hold up whatever the model?

**Question:** a strong model follows the schema, picks real tools and stops when it is done. A
weaker or cheaper one wraps JSON in prose, guesses tool names, calls the same tool again and again,
says "tool calls" and sends none, or can't be reached at all. Which of these does the harness catch,
so a task still ends right?

**What the leaders do:** OpenAI's Agents SDK and Vercel's AI SDK repair or re-ask on malformed
output, and stop a loop after a step limit. LangGraph caps recursion. OpenRouter and LiteLLM pass a
failed call to the next model in a list. Claude's own fallbacks move a refused request to another
Claude model. No one trusts the model to say a task is done: the check is in code.

**Decision:** the harness never trusts what the model says about the world, only what it can check.

| The model… | The harness |
|---|---|
| wraps triage JSON in prose or code fences | reads the object out; only one that passes the schema counts |
| answers triage in words | asks once more, saying exactly what was wrong |
| guesses a tool name | answers with the real tool names, so it can correct itself |
| sends a tool input that doesn't fit | refuses it with the reason (Zod check before every tool) |
| calls the same tool with the same input a third time in a turn | refuses it: "use those results, change the input, or finish" |
| says "tool calls" and sends none, or the reverse | goes by what came back, not the label |
| says it booked when it didn't | the task fails its check (0007); Kid never says it is done |
| can't be reached (credits, outage, bad key) | the next model in `MODELS` answers; with none left, backoff (0003) |

`MODELS=anthropic:claude-opus-5-6,openrouter:z-ai/glm-5.3:free` lists models in order. Each call
goes to the first that answers, and the trace and the chat name the one that did. The conversation
is kept in one format, so switching mid-task is safe: each adapter drops what its model can't read.

**Proof:** `test/any-model.test.ts` and `test/fallback.test.ts` script each behaviour above. For a
real model, `EVAL_MODELS=anthropic:claude-opus-5-6,openrouter:z-ai/glm-5.3:free npm run eval` runs
every scenario on each model alone and prints a pass table.

**Cost:** a fallback model is usually weaker, so it may ask more or fail more checks; that is a
failed task, never a wrong one. A refusal is an answer and is not passed to another provider.
