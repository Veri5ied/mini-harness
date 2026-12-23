# 0016. How do we run on another provider?

## Question

When Claude credits run out, or someone wants to try a cheaper or free model, how does the harness
reach another provider without the core knowing about it?

## What others do

- The Vercel AI SDK and LangChain put every provider behind one interface, and an adapter per
  provider translates messages and tool calls.
- OpenRouter gives one OpenAI-style Chat Completions API in front of hundreds of models, Claude
  included, with one key and one bill. It also reports what each call cost.

## Decision

One more adapter behind the model port: `OpenRouterModel`, over Chat Completions. `PROVIDER` picks
the adapter (`anthropic` by default, or `openrouter`), and `MODEL` the model, in the provider's own
naming.

- **The core doesn't change.** The conversation stays in Anthropic's block format; the adapter
  translates each way. tool_use blocks become tool_calls, tool_result blocks become "tool"
  messages, and the answer comes back as text and tool_use blocks. Thinking blocks are dropped,
  since other providers can't read them.
- **The same failure rule.** A tool call whose arguments aren't JSON is treated like
  `schema_enforcement_failed`: the answer is thrown away, none of it runs, and the call is resent.
- **Cost is the provider's own number.** OpenRouter returns the cost of each call, so spans and
  evals use it instead of a price table.
- **No attribution page.** The adapter sends a title header but no `HTTP-Referer`, because a new
  referer makes OpenRouter create a public page for the app.

## What this path gives up

Claude direct stays the default because these only exist there:

- server-side compaction (decision 0008): long tasks on OpenRouter fill the context window
- server-side fallbacks on a refusal
- the guarantee that tool inputs match their schema. Zod still checks every input before a tool
  runs, so a bad input is refused, never run.

## Not taken

- OpenRouter's Anthropic-compatible endpoint: it would reuse the Claude adapter, but its docs don't
  say whether it accepts the beta features that adapter sends, and it only promises to work with
  Claude models.
- Free models as the default: they share a limit of 50 requests a day without credits, and a
  booking takes four or five calls.
