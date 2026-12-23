import Anthropic from "@anthropic-ai/sdk";
import type { ContentBlock, MessageParam, ToolSpec } from "../core/types";

export interface ModelRequest {
  purpose: "triage" | "agent";
  system: string;
  messages: MessageParam[];
  tools?: ToolSpec[];
  /** A JSON schema the answer must match (used by triage instead of a forced tool call). */
  format?: Record<string, unknown>;
}

export interface ModelResponse {
  stopReason: string;
  content: ContentBlock[];
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number };
  model: string;
}

/** The only door to a model. Tests pass a scripted one; production passes Claude. */
export interface ModelPort {
  readonly name: string;
  complete(request: ModelRequest): Promise<ModelResponse>;
}

export const DEFAULT_MODEL = "claude-opus-5-6";

/** Resends after a schema enforcement failure, before the stop reason is passed on. */
export const SCHEMA_RETRIES = 2;

/**
 * Claude through the Messages API with a manual loop around it (decision 0011).
 * - Effort is set explicitly: its default on Opus 5.6 is `medium`, and we want that on purpose.
 * - Thinking is adaptive and always on for this model, so `thinking` is left out.
 * - Server-side fallbacks re-run a declined request on another model inside the same call.
 * - Top-level `cache_control` caches the stable prefix: tools, system prompt, history.
 * - Every call streams, so a long turn can't hit the request timeout; the SDK builds the message.
 * - A response that broke its schema (`schema_enforcement_failed`) is thrown away unread, tool
 *   calls included, and the same request is sent again.
 */
export class ClaudeModel implements ModelPort {
  readonly name: string;
  private client: Anthropic;

  constructor(options: { model?: string; client?: Anthropic } = {}) {
    this.name = options.model ?? DEFAULT_MODEL;
    this.client = options.client ?? new Anthropic();
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    for (let attempt = 0; ; attempt++) {
      const response = await this.once(request);
      if (response.stopReason !== "schema_enforcement_failed" || attempt >= SCHEMA_RETRIES) return response;
    }
  }

  private async once(request: ModelRequest): Promise<ModelResponse> {
    const stream = this.client.beta.messages.stream({
      model: this.name,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      cache_control: { type: "ephemeral" },
      output_config: {
        effort: "medium",
        ...(request.format ? { format: { type: "json_schema", schema: request.format } } : {}),
      },
      system: request.system,
      messages: request.messages,
      ...(request.tools && request.tools.length > 0 ? { tools: request.tools } : {}),
    });
    const response = await stream.finalMessage();
    return {
      stopReason: response.stop_reason ?? "unknown",
      content: response.content,
      model: response.model,
      usage: {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
        cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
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
