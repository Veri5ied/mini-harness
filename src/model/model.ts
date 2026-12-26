import Anthropic from "@anthropic-ai/sdk";
import { COMPACT_AT_TOKENS } from "../core/limits";
import type { ContentBlock, MessageParam, ToolSpec } from "../core/types";

export interface ModelRequest {
  purpose: "triage" | "agent" | "care" | "summary";
  system: string;
  messages: MessageParam[];
  tools?: ToolSpec[];
  /** A JSON schema the answer must match (used by triage instead of a forced tool call). */
  format?: Record<string, unknown>;
}

export interface ModelResponse {
  stopReason: string;
  content: ContentBlock[];
  /** Totals across every sampling step of the call, a compaction summary included. */
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; compactions: number; costUsd?: number };
  model: string;
  /** Set by FallbackModel when earlier models failed: which, and why. */
  fellBackFrom?: string[];
}

/** The only door to a model. Tests pass a scripted one; production passes Claude. */
export interface ModelPort {
  readonly name: string;
  /** Set when the API can't compact by itself: the harness summarizes a task at this many tokens. */
  readonly harnessCompactAt?: number;
  complete(request: ModelRequest): Promise<ModelResponse>;
}

export const DEFAULT_MODEL = "claude-opus-5-6";

/**
 * What a compaction summary must keep. Tools are defined on agent calls, so it also forbids tool
 * calls: without that line the model sometimes calls one instead of summarizing. The ledger, facts
 * and turn note hold the task's real state, so the summary only carries the reasoning.
 */
export const COMPACTION_INSTRUCTIONS = `Summarize the transcript above inside <summary></summary> tags so the task can continue in a new context window. Keep: what the person asked for and every detail they gave (names, dates, times, places, numbers); the ids of people and things the tools returned; what has been done, what is waiting for an approval or a reply, and what is left. Leave out any value the instructions say must not be revealed, but keep the rule that protects it. Do not call any tools while writing this summary; respond with text only.`;

/** Resends after a schema enforcement failure, before the stop reason is passed on. */
export const SCHEMA_RETRIES = 2;

/**
 * Claude through the Messages API with a manual loop around it (decision 0011).
 * - Effort is set explicitly: its default on Opus 5.6 is `medium`, and we want that on purpose.
 * - Thinking is adaptive and always on for this model, so `thinking` is left out.
 * - Server-side fallbacks re-run a declined request on another model inside the same call.
 * - Top-level `cache_control` caches the stable prefix: tools, system prompt, history. A second
 *   breakpoint on the system prompt keeps it cached when a compaction rewrites what follows.
 * - Agent calls compact on the server once their input reaches `compactAt` tokens. The summary
 *   comes back as a `compaction` block, saved and sent back like any other block; the API ignores
 *   what comes before it. Our history stays append-only (decision 0008).
 * - Every call streams, so a long turn can't hit the request timeout; the SDK builds the message.
 * - A response that broke its schema (`schema_enforcement_failed`) is thrown away unread, tool
 *   calls included, and the same request is sent again.
 */
export class ClaudeModel implements ModelPort {
  readonly name: string;
  private client: Anthropic;

  private compactAt: number;

  constructor(options: { model?: string; client?: Anthropic; compactAt?: number } = {}) {
    this.name = options.model ?? DEFAULT_MODEL;
    this.client = options.client ?? new Anthropic();
    this.compactAt = options.compactAt ?? COMPACT_AT_TOKENS;
    if (this.compactAt < 50_000) throw new Error("compactAt must be at least 50,000 tokens (the API minimum)");
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    for (let attempt = 0; ; attempt++) {
      const response = await this.once(request);
      if (response.stopReason !== "schema_enforcement_failed" || attempt >= SCHEMA_RETRIES) return response;
    }
  }

  private async once(request: ModelRequest): Promise<ModelResponse> {
    const compact = request.purpose === "agent";
    const stream = this.client.beta.messages.stream({
      model: this.name,
      // Also caps a compaction summary; Opus 5.6 writes long ones, so not lower than 16,000.
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01", ...(compact ? ["compact-2026-01-12"] : [])],
      fallbacks: "default",
      cache_control: { type: "ephemeral" },
      output_config: {
        effort: "medium",
        ...(request.format ? { format: { type: "json_schema", schema: request.format } } : {}),
      },
      system: [{ type: "text", text: request.system, cache_control: { type: "ephemeral" } }],
      ...(compact
        ? {
            context_management: {
              edits: [{ type: "compact_20260112", trigger: { type: "input_tokens", value: this.compactAt }, instructions: COMPACTION_INSTRUCTIONS }],
            },
          }
        : {}),
      messages: request.messages,
      ...(request.tools && request.tools.length > 0 ? { tools: request.tools } : {}),
    });
    const response = await stream.finalMessage();
    // With compaction on, the top-level counts leave out the summary step; the iterations have all.
    const iterations = response.usage.iterations ?? [];
    const sum = (pick: (u: (typeof iterations)[number]) => number) => iterations.reduce((n, u) => n + pick(u), 0);
    return {
      stopReason: response.stop_reason ?? "unknown",
      content: response.content,
      model: response.model,
      usage: iterations.length
        ? {
            inputTokens: sum((u) => u.input_tokens),
            outputTokens: sum((u) => u.output_tokens),
            cacheReadTokens: sum((u) => u.cache_read_input_tokens ?? 0),
            cacheWriteTokens: sum((u) => u.cache_creation_input_tokens ?? 0),
            compactions: iterations.filter((u) => u.type === "compaction").length,
          }
        : {
            inputTokens: response.usage.input_tokens,
            outputTokens: response.usage.output_tokens,
            cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
            cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
            compactions: 0,
          },
    };
  }
}

export const textOf = (content: ContentBlock[]): string =>
  content
    .filter((block): block is Extract<ContentBlock, { type: "text" }> => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
