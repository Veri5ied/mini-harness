# Agent harness design (late 2026): the core loop, context engineering, compaction and memory

Researched 2026-12-23. Dates are publication dates where the source gives one. Vendor docs pages (code.claude.com, platform.claude.com, developers.openai.com, ai-sdk.dev, adk.dev, docs.langchain.com) are live docs read on 2026-12-23. They mostly carry no publication date and describe current behaviour.

## 1. How the major SDKs structure the agent loop (stop conditions, budgets, tool results, streaming, parallel calls, planning tools)

### Takeaway
Every major harness runs the same loop. The model is called, any tool calls are run, the results are appended, and the loop repeats until the model answers with no tool calls. Each SDK adds a hard step or turn cap and, increasingly, a spend cap. They differ mainly in where conversation state lives (your store or the provider's server), in their per-step hooks for rewriting context, and in how they decide which tool calls can run in parallel.

### Cited Findings
**Claude Agent SDK / Claude Code (Anthropic)**
- The loop works like this. Claude receives the prompt plus the system prompt, tool definitions and history. It responds with text and/or tool calls, the SDK runs the tools and feeds the results back, and this repeats "until it produces a response with no tool calls". A final `ResultMessage` then carries the text, usage, cost and session ID. — [Claude Agent SDK: How the agent loop works](https://code.claude.com/docs/en/agent-sdk/agent-loop)
- Caps: `maxTurns` and `maxBudgetUsd` both default to "No limit". Hitting one ends the run with result subtype `error_max_turns` or `error_max_budget_usd`. Other subtypes are `success`, `error_during_execution` and `error_max_structured_output_retries`. The docs say "Setting a budget is a good default for production agents." — [Agent loop docs](https://code.claude.com/docs/en/agent-sdk/agent-loop)
- The budget is checked only after each model response arrives, so spend can pass the cap by one response plus whatever running subagents spend. Subagent spend counts toward the cap. — [Agent loop docs](https://code.claude.com/docs/en/agent-sdk/agent-loop)
- Within a turn, read-only tools (including MCP tools marked read-only) run concurrently and state-changing tools run one at a time. Custom tools default to sequential unless they are annotated `readOnlyHint`. — [Agent loop docs](https://code.claude.com/docs/en/agent-sdk/agent-loop)
- A denied tool call comes back to Claude as a rejection message in the tool result, and the model "typically attempts a different approach". — [Agent loop docs](https://code.claude.com/docs/en/agent-sdk/agent-loop)
- Hooks run in the host process, not in context: `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Stop`, `SubagentStart`/`SubagentStop` and `PreCompact`. A `PreToolUse` rejection short-circuits the tool call. — [Agent loop docs](https://code.claude.com/docs/en/agent-sdk/agent-loop)
- Built-in orchestration tools include `Agent` (subagents), `Skill`, `AskUserQuestion`, `TaskCreate`/`TaskUpdate` (task tracking, which replaces the older todo tool) and `ToolSearch`. — [Agent loop docs](https://code.claude.com/docs/en/agent-sdk/agent-loop)
- Streaming uses typed messages: `SystemMessage` (init, compact_boundary), `AssistantMessage` (one per content block), `UserMessage` (tool results), `StreamEvent` (raw deltas, opt-in through `includePartialMessages`) and `ResultMessage`. Sessions can be resumed or forked by ID. A `sessionStore` adapter copies transcripts to your own backend for stateless hosts. — [Agent loop docs](https://code.claude.com/docs/en/agent-sdk/agent-loop)
- An `effort` setting (low, medium, high, xhigh or max) trades reasoning depth for cost. It can be set per subagent. — [Agent loop docs](https://code.claude.com/docs/en/agent-sdk/agent-loop)
- At the raw API level, Anthropic SDKs ship a "tool runner" (`client.beta.messages.toolRunner`, with `max_iterations`) that runs the loop over your tools. The Go and Ruby examples show the manual loop: keep calling while `stop_reason == tool_use`. — [Memory tool docs (code examples)](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)

**OpenAI Agents SDK / Responses API**
- The `Runner` loop calls the LLM, then classifies the output. A final output (text of the desired type with no tool calls) ends the run, a handoff swaps the current agent, and tool calls are run and appended. Going past `max_turns` raises `MaxTurnsExceeded`, and `max_turns=None` disables the cap. — [OpenAI Agents SDK: Running agents](https://openai.github.io/openai-agents-python/running_agents/)
- `ModelSettings.parallel_tool_calls` controls parallel emission. By default the SDK starts every emitted function call, and `tool_execution.max_function_tool_concurrency` caps concurrency. — [Running agents](https://openai.github.io/openai-agents-python/running_agents/)
- There are four ways to manage conversation state: manual `result.to_input_list()`, a client-side `session` store, server-side `conversation_id` (Conversations API), or `previous_response_id`/`auto_previous_response_id` (Responses chaining). They are mutually exclusive in certain combinations. — [Running agents](https://openai.github.io/openai-agents-python/running_agents/)
- `call_model_input_filter` runs right before each model call and can rewrite the input. The docs warn that when trimming you must keep each tool call with its output and keep any required reasoning items. — [Running agents](https://openai.github.io/openai-agents-python/running_agents/)
- `error_handlers` can return fallback outputs for `max_turns`, `model_refusal` and `invalid_final_output` instead of raising. `MaxTurnsExceeded.run_data` exposes the tool calls that completed. — [Running agents](https://openai.github.io/openai-agents-python/running_agents/)
- `nest_handoff_history` (opt-in beta) compacts history into ordered summary segments on handoff. — [Running agents](https://openai.github.io/openai-agents-python/running_agents/)

**Vercel AI SDK (TypeScript)**
- The loop stops when the finish reason is not tool-calls, when a called tool has no `execute`, when a tool call needs approval, or when a `stopWhen` condition is met. The result's `stoppedBy` reports which one applied. — [AI SDK: Loop control](https://ai-sdk.dev/docs/agents/loop-control)
- Built-in stop conditions are `isStepCount(n)`, `hasToolCall(...names)` and `isLoopFinished()`. Custom `StopCondition` functions receive all steps, for example to enforce a token or cost budget. Current docs use `isStepCount`; the older name `stepCountIs` seen in earlier versions appears superseded. — [AI SDK: Loop control](https://ai-sdk.dev/docs/agents/loop-control)
- `ToolLoopAgent` stops after 20 steps by default and logs a warning if that cuts off a loop. `WorkflowAgent.stream()` has no default limit. — [AI SDK: Loop control](https://ai-sdk.dev/docs/agents/loop-control)
- `prepareStep` runs before each step and can override the model, settings, `activeTools`/`toolChoice` and `messages` for that step. For example, it can call `pruneMessages` to drop old reasoning and tool calls past a token estimate. Returned messages carry forward to later steps. — [AI SDK: Loop control](https://ai-sdk.dev/docs/agents/loop-control)

**LangChain / LangGraph (`create_agent` + middleware)**
- Loop controls are composed as middleware:
  - `ModelCallLimitMiddleware` (`thread_limit`, `run_limit`, `exit_behavior` end/error)
  - `ToolCallLimitMiddleware` (global or per tool)
  - `ToolRetryMiddleware` (exponential backoff, `max_retries` default 2)
  - `ModelFallbackMiddleware`
  - `TodoListMiddleware` (a `write_todos` planning tool)
  - `LLMToolSelectorMiddleware` (an LLM preselects up to `max_tools` tools)
  - `HumanInTheLoopMiddleware` (needs a checkpointer)
  - `PIIMiddleware`
  — [LangChain built-in middleware](https://docs.langchain.com/oss/python/langchain/middleware/built-in)

**Google ADK**
- ADK models a session as a sequence of events and invocations. Compaction is checked before a model call (SingleFlow) and again in the `Runner` after each invocation (details in section 3). — [ADK: Context compaction](https://adk.dev/context/compaction/)

### Inferences
- The minimal loop every one of these SDKs converges on, for a small TypeScript team:
  ```
  while (true) {
    prepareStep()                  // choose tools, rewrite context
    call model (streaming)
    if no tool calls -> stop
    preToolUse gate                // policy / approval
    run tools                      // parallel only for read-only ones
    append results, including errors
    check turn / cost / time caps
  }
  ```
- End with a typed result (`success | max_turns | max_budget | error | needs_approval`) rather than throwing.
- For an assistant that books things and sends WhatsApp messages, mark only lookups (search availability, read calendar) as parallel-safe. Run every side-effecting tool (send message, create booking, request payment) one at a time, behind a `PreToolUse`-style gate. This mirrors Anthropic's readOnlyHint rule and the AI SDK's "approval needed stops the loop" rule.
- The default caps differ sharply: none in the Claude SDK, 20 steps in the AI SDK's `ToolLoopAgent`. Set explicit caps per task type rather than relying on defaults.

### Gaps
- I did not read the default value of `max_turns` in the OpenAI Agents SDK or its `tool_use_behavior`/`StopAtTools` options. The fetched page did not cover them.
- I did not read LangGraph's graph-level `recursion_limit` default or ADK's exact loop/stop API, so I make no claims about either.
- I did not read the OpenAI Responses/Conversations API reference directly, beyond what the Agents SDK and compaction pages describe.

## 2. Context engineering: Anthropic, Manus, Cognition and others; prompt caching

### Takeaway
The consensus is to treat context as a scarce "attention budget". Keep the prefix stable and append-only so the KV/prompt cache holds. Load data just in time through identifiers rather than up front. Keep the plan recited near the end of the context. Leave errors in. Avoid uniform repetition that the model will imitate. Cognition adds that any context split, such as between subagents, loses implicit decisions.

### Cited Findings
**Anthropic, "Effective context engineering for AI agents" (Sep 29, 2025)**
- The goal is "the smallest possible set of high-signal tokens". Context rot means recall degrades as the window grows, so context is a finite resource with diminishing returns. — [Anthropic Engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- Write the system prompt at the "right altitude": neither brittle if-else logic nor vague guidance. Start minimal on the best model, add instructions in response to observed failures, and organise sections with XML or Markdown headers. — [Anthropic Engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- Keep the tool set minimal, with little overlap and token-efficient returns. If a human can't say which tool to use, the agent can't either. — [Anthropic Engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- Use a few diverse, canonical few-shot examples rather than an exhaustive list of edge-case rules. — [Anthropic Engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- Just-in-time retrieval: keep lightweight identifiers (paths, queries, links) and load data with tools at runtime. A hybrid also works, with some data loaded up front the way Claude Code loads CLAUDE.md. — [Anthropic Engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- Which technique to use: compaction for long back-and-forth, note-taking for iterative work with milestones, multi-agent for parallel research. The overall advice is "do the simplest thing that works". — [Anthropic Engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)

**Manus, "Context Engineering for AI Agents: Lessons from Building Manus" (Yichao "Peak" Ji, Jul 18, 2025)**
- KV-cache hit rate is called "the most important metric for a production agent". Manus averages about 100:1 input-to-output tokens. On Claude Sonnet, cached input cost $0.30/MTok against $3/MTok uncached, a tenfold gap (prices as of Jul 2025). — [Manus blog](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
- Keep the prefix stable: a timestamp to the second at the top of the system prompt breaks the cache. Keep context append-only, serialise JSON deterministically (key order), put cache breakpoints at least at the end of the system prompt, and route sessions consistently. — [Manus blog](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
- "Mask, don't remove": adding or removing tools mid-task invalidates the cache and confuses the model when past actions reference tools that are gone. Manus masks token logits with a state machine instead, using prefill modes (Auto, Required, Specified) and consistent tool-name prefixes (`browser_`, `shell_`) to allow or block groups of tools. — [Manus blog](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
- Use the file system as unlimited external memory, and make compression restorable: drop a page's content but keep its URL, drop a document but keep its path. — [Manus blog](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
- Recitation: a typical task takes about 50 tool calls. The agent rewrites `todo.md` as it goes, which keeps the global plan at the end of the context and counters lost-in-the-middle drift. — [Manus blog](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
- "Keep the wrong stuff in": failed actions and stack traces let the model update its beliefs. Error recovery is called a clear marker of agentic behaviour. — [Manus blog](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
- "Don't get few-shotted": repetitive action-observation pairs push the agent into a rut, as in a 20-resume review. The fix is controlled variation in serialisation and phrasing. — [Manus blog](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)

**Cognition**
- "Don't Build Multi-Agents" (Walden Yan, Jun 12, 2025) gives two principles: "Share context" and "Actions carry implicit decisions". In its Flappy Bird example, subagents with partial context produce parts that don't fit together. The post argues that architectures violating these principles should be ruled out by default. — [Cognition blog](https://cognition.ai/blog/dont-build-multi-agents)
- An April 2026 follow-up, "Multi-Agents: What's Actually Working", says a narrower pattern works, where extra agents contribute intelligence but writes stay single-threaded. The original warnings still hold for parallel-writer swarms. (Seen via search summary; I did not read the full post.) — [Cognition blog](https://cognition.ai/blog/multi-agents-working)

**Prompt caching in harnesses**
- The Claude Agent SDK automatically prompt-caches content that is stable across turns: the system prompt, tool definitions and CLAUDE.md. — [Agent loop docs](https://code.claude.com/docs/en/agent-sdk/agent-loop)
- Anthropic's tool-result clearing invalidates cached prefixes, so its `clear_at_least` parameter exists "to make clearing worth the cache write". — [Claude context editing docs](https://platform.claude.com/docs/en/build-with-claude/context-editing)

### Inferences
- Lay the context out in a fixed order:
  1. Static system prompt with no timestamps
  2. Stable tool list (gate tools with policy, not by removing them)
  3. Static user profile and memory block
  4. Append-only conversation
  5. A small dynamic tail: current time, the task plan or todo, and pending approvals
- This keeps the cache warm while still reciting the plan near the end.
- Put the current date/time and per-turn state in the latest user message or the tail, never at the top of the system prompt.
- For WhatsApp and booking tools, return compact, human-readable IDs and keep failed attempts visible. Examples are "booking failed: slot taken" and "WhatsApp send rejected: template not approved". The model should not retry blindly.
- The AI SDK's `activeTools` changes the tool list per step, which can break the cache. Manus's advice suggests keeping the full list stable and enforcing allowed actions in the tool executor or a pre-tool gate instead. This is my inference; I found no AI SDK measurements.

### Gaps
- I found no 2026 update from Manus. The Jul 2025 post is the latest primary source I read, and its Sonnet prices are mid-2025 figures.
- I did not read Anthropic's or OpenAI's current prompt-caching docs (TTLs, breakpoint limits, pricing), so I cite no 2026 cache prices.

## 3. Compaction and summarisation of long histories; tool-result clearing; sub-agent isolation

### Takeaway
By late 2026 compaction has moved server-side at both Anthropic (`compact_20260112` edit) and OpenAI (`context_management` with `compact_threshold`, or a `/responses/compact` endpoint). Anthropic's client-side SDK compaction is deprecated. A lighter tier, clearing old tool results and thinking blocks, sits below full summarisation. Framework SDKs (ADK, LangChain, AI SDK) provide token- or turn-triggered summarisers you configure yourself. Subagents remain the main way to keep a big subtask's transcript out of the parent context.

### Cited Findings
**Anthropic**
- Context editing (beta header `context-management-2025-06-27`) is applied server-side before the prompt reaches Claude, and the app keeps the full history. — [Context editing docs](https://platform.claude.com/docs/en/build-with-claude/context-editing)
- `clear_tool_uses_20250919` replaces the oldest tool results with placeholders. Parameters:
  - `trigger`: default 100k input tokens
  - `keep`: default 3 tool uses
  - `clear_at_least`
  - `exclude_tools`
  - `clear_tool_inputs`
  Tool calls still running (`status: "running"`) are never cleared. — [Context editing docs](https://platform.claude.com/docs/en/build-with-claude/context-editing)
- `clear_thinking_20251015` keeps thinking for the last N turns. Keeping thinking preserves the cache, and clearing it invalidates the cache from that point. — [Context editing docs](https://platform.claude.com/docs/en/build-with-claude/context-editing)
- The responses report `context_management.applied_edits` (cleared tool uses and tokens), and `count_tokens` accepts `context_management`. — [Context editing docs](https://platform.claude.com/docs/en/build-with-claude/context-editing)
- Server-side compaction (`compact_20260112`) is described as "the primary context management strategy for most use cases". Client-side SDK `compaction_control` is deprecated and was removed from the Python SDK in v1.0. It summarised history once tokens crossed a threshold (default 100k). — [Context editing docs](https://platform.claude.com/docs/en/build-with-claude/context-editing) (parameters on the [compaction page](https://platform.claude.com/docs/en/build-with-claude/compaction), which I did not read)
- Pair the memory tool with context editing or compaction: memory holds what must survive summarisation. On Opus 5.6 and Sonnet 5.6 the API no longer sends a pre-clearing warning, so test whether the model saves what it needs, or add critical tools to `exclude_tools`. — [Context editing docs](https://platform.claude.com/docs/en/build-with-claude/context-editing); [Memory tool docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)
- In the Claude Agent SDK, auto-compaction summarises older history while keeping recent exchanges and key decisions. It emits `compact_boundary`. You can steer the compactor with a "Summary instructions" section in CLAUDE.md, run a `PreCompact` hook (for example to archive the full transcript), or trigger it manually with `/compact`. Early instructions may be lost, so persistent rules belong in CLAUDE.md, which is re-injected on every request. — [Agent loop docs](https://code.claude.com/docs/en/agent-sdk/agent-loop)
- Anthropic's guidance for compaction prompts: tune first for recall, then for precision. Tool-result clearing is "the lightest form of compaction". — [Anthropic Engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)

**OpenAI**
- Server-side compaction: set `context_management: [{type:"compaction", compact_threshold: 200000}]` on `/responses`. When the threshold is crossed, the server compacts before continuing. The stream includes an encrypted, opaque `compaction` item that carries prior state and reasoning. — [OpenAI compaction guide](https://developers.openai.com/api/docs/guides/compaction)
- You can also compact explicitly by appending `{type:"compaction_trigger"}`. The standalone `/responses/compact` endpoint is stateless and ZDR-friendly: it takes the full window and returns a compacted window, which "Don't prune". — [OpenAI compaction guide](https://developers.openai.com/api/docs/guides/compaction)
- With input arrays you may drop items before the latest compaction item. With `previous_response_id` you send only the new message and must not prune by hand. Hosted MCP servers keep their `server_label` across compaction, but you resupply endpoints and credentials. — [OpenAI compaction guide](https://developers.openai.com/api/docs/guides/compaction)

**Google ADK** (`EventsCompactionConfig`)
- There are two triggers:
  - Token-based (primary): `token_threshold`, with `event_retention_size` raw events kept.
  - Sliding window: `compaction_interval` and `overlap_size`. For example, interval 3 and overlap 1 compacts after invocations 3, 6 and 9, with overlap.
  Token-based wins when both are set. There is a pluggable `LlmEventSummarizer`/`LlmSummarizer` with a custom prompt. Minimum versions: Python v1.16.0, TypeScript v0.6.0, Go v2.3.0. — [ADK compaction](https://adk.dev/context/compaction/)

**LangChain**
- `SummarizationMiddleware` has a `trigger` (tokens, messages or a fraction of the context) and a `keep` setting (default the last 20 messages). `ContextEditingMiddleware` with `ClearToolUsesEdit` clears old tool outputs. — [LangChain middleware](https://docs.langchain.com/oss/python/langchain/middleware/built-in)

**Vercel AI SDK**
- Compaction is done by hand in `prepareStep`, for example with `pruneMessages`. — [AI SDK loop control](https://ai-sdk.dev/docs/agents/loop-control)

**Sub-agent isolation**
- Subagents work in clean context windows and return condensed summaries, "often 1,000–2,000 tokens". — [Anthropic Engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- In the Agent SDK, a subagent returns only its final response, so the parent grows by a summary rather than a transcript. Tools can be scoped per subagent. — [Agent loop docs](https://code.claude.com/docs/en/agent-sdk/agent-loop)
- Counterpoint: subagents lose implicit decisions (Cognition, above). Their 2026 position allows helper agents but keeps writes single-threaded. — [Cognition](https://cognition.ai/blog/dont-build-multi-agents); [Cognition 2026](https://cognition.ai/blog/multi-agents-working)

### Inferences
- A three-tier strategy fits a personal assistant:
  1. Clear stale tool results, but exempt approvals, booking confirmations and payment references, the equivalent of `exclude_tools`.
  2. Summarise the conversation at a token threshold, with a compaction prompt that must preserve open commitments, pending approvals, the user's stated constraints and IDs of external actions.
  3. Before either tier runs, write durable facts and task state to a store (memory or the task DB) so nothing that matters lives only in the transcript.
- If you call Claude directly, the server-side `compact_20260112` edit plus `clear_tool_uses` covers tiers 1 and 2. On the AI SDK you implement the same thing in `prepareStep`.
- Archive the full transcript before compacting (Anthropic's `PreCompact` pattern) so audits and debugging don't depend on the summary.

### Gaps
- I did not read the exact parameters of Anthropic's `compact_20260112` (threshold, custom instructions, pause-after-compaction) from its own page.
- No source I read gives a measured quality loss from compaction or the auto-compact threshold percentages Claude Code uses (they are on a model-config page I did not read).

## 4. Memory across tasks: Letta/MemGPT, Anthropic memory tool, OpenAI memory, Mem0, Zep/Graphiti; failure modes

### Takeaway
There are two families. (a) Agent-edited, always-in-context memory blocks or files: Letta core memory blocks and Anthropic's client-side `/memories` file tool. (b) Extraction pipelines that distil facts from conversations into a store and retrieve them per turn: Mem0 (LLM-decided add/update/delete) and Zep/Graphiti (a temporal knowledge graph whose facts carry validity windows). For a personal assistant, the patterns that hold up are a small curated profile block in context, plus retrieved and timestamped facts, plus explicit handling of contradictions and expiry. The main failure modes are stale facts, contradictory facts, unbounded growth and sensitive data written to memory.

### Cited Findings
**Anthropic memory tool (`memory_20250818`)**
- The tool is client-side: Claude issues `view`, `create`, `str_replace`, `insert`, `delete` and `rename` against `/memories`, and your handler maps them onto your storage, such as a per-user directory or DB keys. — [Memory tool docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)
- The API auto-injects a protocol into the system prompt: "ALWAYS VIEW YOUR MEMORY DIRECTORY BEFORE DOING ANYTHING ELSE … ASSUME INTERRUPTION". — [Memory tool docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)
- The docs list these responsibilities for your handler:
  - Strip sensitive data
  - Cap file sizes and `view` output
  - Expire files not accessed for a long time
  - Prevent path traversal (`../`, URL-encoded variants)
  — [Memory tool docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)
- The suggested prompt asks Claude to keep memory "up-to-date, coherent and organized" and to rename or delete irrelevant files. This implies clutter is a known failure. — [Memory tool docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)
- Multi-session pattern: an initializer session writes a progress log and a feature checklist, each later session reads them first and updates them at the end, and a feature is marked complete only after end-to-end verification. — [Memory tool docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool); [Effective harnesses for long-running agents (Nov 26, 2025)](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
- In that harness, the feature list is JSON with a `passes` field and agents may change only `passes`. JSON was chosen because models are less likely to overwrite it than Markdown. — [Effective harnesses](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)

**Letta (MemGPT lineage)**
- Memory blocks are "structured sections of the agent's context window that persist across all interactions". Each has a `label`, a `description` (the agent's main guide for reading and writing it), a `value` and a `limit` (character cap), plus an optional `read_only`. The common defaults are `human` and `persona`. — [Letta memory blocks](https://docs.letta.com/guides/agents/memory-blocks)
- Blocks can be shared across agents. Setting `value` replaces the whole content, and concurrent writers are last-write-wins. — [Letta memory blocks](https://docs.letta.com/guides/agents/memory-blocks)

**Mem0** (arXiv 2504.19413, Apr 28, 2025)
- Mem0 extracts and consolidates salient facts. Against OpenAI's memory on LOCOMO it reports a 26% relative gain on an LLM-as-judge metric, 91% lower p95 latency and more than 90% token savings versus full context. The graph variant scores about 2% higher. — [arXiv abstract](https://arxiv.org/abs/2504.19413)
- The update step has the LLM add, update or delete memories depending on similarity or contradiction with existing ones. This is from secondary coverage; I did not verify the exact op set in the paper. — [VentureBeat](https://venturebeat.com/ai/mem0s-scalable-memory-promises-more-reliable-ai-agents-that-remembers-context-across-lengthy-conversations)
- These are vendor-authored benchmark claims. A secondary blog reports the metric labels inconsistently. — [arXiv](https://arxiv.org/abs/2504.19413)

**Zep / Graphiti** (arXiv 2501.13956, Jan 20, 2025)
- Graphiti is a temporally-aware knowledge graph that is bi-temporal: one timeline for when events happened and one for when data was ingested. It keeps history instead of discarding facts, and its edges are facts with validity windows. The paper reports beating MemGPT on Deep Memory Retrieval and LongMemEval (vendor-authored). — [Zep paper](https://arxiv.org/abs/2501.13956); [Graphiti repo](https://github.com/getzep/graphiti)

### Inferences
- A personal assistant needs:
  - A small, structured, always-loaded **profile block**: name, home city, time zone, payment-approval rules, preferred contacts and channels. It should be edited only through a tool with validation, Letta-style, and kept read-only for safety-critical fields such as approval thresholds.
  - A **fact store** with `observed_at`, `source` and `valid_until`/`superseded_by`, Graphiti-style, so that "prefers aisle seat (2025)" can be superseded rather than duplicated.
  - **Retrieval per turn**, not dumping everything into the prompt.
- Failure modes and the mitigation the sources imply:
  - Stale facts: validity windows and expiry (Graphiti, Anthropic's expiry advice).
  - Contradictions: an update/delete step at write time (Mem0).
  - Clutter: caps and a periodic consolidation pass (Anthropic's guidance, Letta block limits).
  - Sensitive data persisted: a write-time filter (Anthropic).
  - Concurrent overwrites: last-write-wins in Letta, so serialise writes.
- Keep transactional state (bookings, approvals, payments) in the task DB, not in model-edited memory. Memory is for preferences and context. The source of truth for actions should be deterministic records.

### Gaps
- Letta core/archival/recall distinctions, memory tool names and sleep-time agents: the Letta sleep-time blog returned 403 and the memory-blocks page did not cover them. I have no primary citation for sleep-time compute.
- I did not research OpenAI ChatGPT memory or an OpenAI Agents SDK memory primitive, so I make no claims.
- I found no independent (non-vendor) benchmark comparing Mem0, Zep and Letta. All the numbers above are self-reported.
- No source I read quantifies wrong-recall rates in production assistants.

## 5. Tool design: how many tools, descriptions, tool search and deferred loading, MCP, structured outputs, error returns

### Takeaway
Use fewer, consolidated, namespaced tools with new-hire-quality descriptions, compact human-readable outputs, size caps and actionable error messages. When the catalogue grows, defer tool schemas and let the model search for them; Anthropic reports large token and accuracy gains. Return errors as tool results the model can act on, not exceptions.

### Cited Findings
**Anthropic, "Writing effective tools for AI agents" (Sep 11, 2025)**
- Consolidate multi-step workflows into one tool; their example is a scheduling tool that finds availability and creates the event. — [Anthropic Engineering](https://www.anthropic.com/engineering/writing-tools-for-agents)
- Namespace tools by service and resource (`asana_search`, `jira_search`). — [Anthropic Engineering](https://www.anthropic.com/engineering/writing-tools-for-agents)
- Prefer human-readable identifiers over UUIDs, which reduced hallucinations. Offer a `response_format` parameter (concise or detailed); concise output used about a third of the tokens. — [Anthropic Engineering](https://www.anthropic.com/engineering/writing-tools-for-agents)
- Paginate, filter or truncate with sensible defaults; Claude Code caps tool responses at 25,000 tokens by default. — [Anthropic Engineering](https://www.anthropic.com/engineering/writing-tools-for-agents)
- Errors should say what went wrong and how to fix it, with examples of valid input, not opaque codes or tracebacks. — [Anthropic Engineering](https://www.anthropic.com/engineering/writing-tools-for-agents)
- Use unambiguous parameter names (`user_id`, not `user`). Small description edits can produce large gains. — [Anthropic Engineering](https://www.anthropic.com/engineering/writing-tools-for-agents)

**Anthropic, "Advanced tool use" (Nov 24, 2025; beta header `advanced-tool-use-2025-11-20`)**
- Tool Search with `defer_loading: true`: in their example, context fell from about 77K to about 8.7K tokens (85% less). MCP eval accuracy rose from 49% to 74% on Opus 4 and from 79.5% to 88.1% on Opus 4.5. — [Anthropic Engineering](https://www.anthropic.com/engineering/advanced-tool-use)
- Programmatic Tool Calling (the model writes code that calls tools, opted in through `allowed_callers`) used 37% fewer tokens on complex research tasks. — [Anthropic Engineering](https://www.anthropic.com/engineering/advanced-tool-use)
- Tool Use Examples (`input_examples`, 1–5 per tool) raised complex-parameter accuracy from 72% to 90%. — [Anthropic Engineering](https://www.anthropic.com/engineering/advanced-tool-use)

**Tool search in Claude Code / Agent SDK**
- By late 2026 tool search is on by default for MCP tools and non-core built-in tools. Only core tools such as Bash, Read and Edit load up front. Without tool search, each MCP server adds all its schemas to every request. — [Agent loop docs](https://code.claude.com/docs/en/agent-sdk/agent-loop)

**Other selection mechanisms**
- LangChain's `LLMToolSelectorMiddleware` preselects tools with a smaller LLM call. — [LangChain middleware](https://docs.langchain.com/oss/python/langchain/middleware/built-in)
- The AI SDK's `activeTools` limits tools per step. — [AI SDK](https://ai-sdk.dev/docs/agents/loop-control)
- Manus warns that changing the tool list mid-task hurts caching and coherence. — [Manus](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)

**Error returns**
- Anthropic tool results carry `is_error: true` with a message in `content`. — [Memory tool docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)
- Permission denials come back as tool results. — [Agent loop docs](https://code.claude.com/docs/en/agent-sdk/agent-loop)
- LangChain's `ToolRetryMiddleware` retries transient failures before surfacing them. — [LangChain](https://docs.langchain.com/oss/python/langchain/middleware/built-in)

**Structured outputs**
- The Claude Agent SDK validates structured output with retries, ending in `error_max_structured_output_retries` if validation keeps failing. — [Agent loop docs](https://code.claude.com/docs/en/agent-sdk/agent-loop)
- The OpenAI Agents SDK checks final output against `output_type` and has an `invalid_final_output` handler. — [OpenAI Agents SDK](https://openai.github.io/openai-agents-python/running_agents/)

### Inferences
- For a personal assistant that acts in the world, consolidated domain tools beat thin API wrappers. Examples: `booking_find_and_hold`, `whatsapp_send`, `payment_request_approval`, `calendar_check`. Use prefixes per domain and concise outputs with stable short IDs.
- Return structured error results such as `{ok:false, code, message, how_to_fix}` and let transient errors retry in code before the model sees them.
- Under roughly 20–30 tools, tool search is probably unnecessary. Beyond that, or with MCP catalogues, defer schemas. This threshold is my inference; Anthropic gives no number.

### Gaps
- I did not read MCP specification updates for 2026 (for example tool annotations beyond `readOnlyHint`), so I make no claims about MCP spec changes.
- No source gives a hard "maximum number of tools" figure.

## 6. Where platforms put deterministic code versus model judgement

### Takeaway
Leading harnesses keep the model in charge of deciding what to do next. Code owns the loop's guardrails: caps, budgets, permission gates and hooks, approvals, schema validation, retries, compaction triggers and success checks. Anthropic's long-running harness shows that "done" must be verified by tests or end-to-end checks, not by the model saying so.

### Cited Findings
- **Permissions and gates.** Code-level permission modes, allow and deny rules, a `canUseTool` callback and `PreToolUse` hooks gate every tool call. Hooks run outside the context window. — [Agent loop docs](https://code.claude.com/docs/en/agent-sdk/agent-loop)
- **Stop conditions and approvals.** Caps (`maxTurns`, `maxBudgetUsd`, `isStepCount`, `ModelCallLimit`/`ToolCallLimit`) are deterministic. In the AI SDK, approvals stop the loop. — [Agent loop docs](https://code.claude.com/docs/en/agent-sdk/agent-loop); [AI SDK](https://ai-sdk.dev/docs/agents/loop-control); [LangChain](https://docs.langchain.com/oss/python/langchain/middleware/built-in)
- **Verifying done.** Known failure modes are declaring victory early and marking features done prematurely. The fixes are a JSON feature list, verification required before setting `passes`, and end-to-end browser testing, because unit tests and curl missed failures. — [Effective harnesses](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
- **Constraining actions.** Manus constrains which actions are allowed with a code-level state machine (logit masking and prefill), not by prompt alone. — [Manus](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
- **Structured output.** Validation and retries live in the SDK (`error_max_structured_output_retries`; `invalid_final_output`). — [Agent loop docs](https://code.claude.com/docs/en/agent-sdk/agent-loop); [OpenAI Agents SDK](https://openai.github.io/openai-agents-python/running_agents/)

### Inferences
- For bookings, messages and payments, code should decide whether an action succeeded: the booking API returned a confirmation ID, the WhatsApp API returned a message ID, the payment status is `approved`. The model then narrates that recorded fact. The model should never assert success that has not been recorded.
- A state machine per task type (draft, awaiting approval, executing, confirmed or failed) gates which tools the executor accepts. This is Manus's masking idea, enforced in the executor rather than with logits, which hosted APIs don't expose.

### Gaps
- Human approvals, durable execution and evals are out of scope here (covered by other researchers). This section notes only where they touch the loop.
