import type { ContentBlock, MessageParam, ToolSpec } from "../core/types";
import { HARNESS_COMPACT_AT_TOKENS } from "../core/limits";
import { type ModelPort, type ModelRequest, type ModelResponse, SCHEMA_RETRIES } from "./model";

/**
 * Any model on OpenRouter, through its OpenAI-style Chat Completions API (decision 0016).
 *
 * The harness keeps its conversation in Anthropic's block format, so this adapter translates each
 * way: tool_use blocks become tool_calls, tool_result blocks become "tool" messages, and the answer
 * comes back as text and tool_use blocks. Thinking blocks are dropped: other providers can't read
 * them. What this path does not have, next to calling Claude directly: server-side compaction (the
 * harness does it instead, decision 0029), server-side fallbacks, and the API's guarantee that tool inputs match their schema. Zod still
 * checks every input before a tool runs, so a bad input is refused, never run.
 */
export const OPENROUTER_DEFAULT_MODEL = "anthropic/claude-opus-5.6";

interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}

interface ChatResponse {
  model?: string;
  choices?: {
    finish_reason?: string | null;
    message?: { content?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] };
    error?: { code?: number; message?: string; metadata?: { raw?: unknown; provider_name?: string } };
  }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
    cost?: number;
  };
  error?: { code?: number; message?: string; metadata?: { raw?: unknown; provider_name?: string } };
}

const STOP: Record<string, string> = { tool_calls: "tool_use", stop: "end_turn", length: "max_tokens", content_filter: "refusal" };

/** OpenRouter puts the provider's own reason in metadata.raw, e.g. "rate-limited upstream". */
function detailOf(failure: { metadata?: { raw?: unknown; provider_name?: string } } | undefined): string {
  const raw = failure?.metadata?.raw;
  if (raw == null) return "";
  const text = (typeof raw === "string" ? raw : JSON.stringify(raw)).slice(0, 200);
  return ` (${failure?.metadata?.provider_name ? `${failure.metadata.provider_name}: ` : ""}${text})`;
}

const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);
const TRANSIENT_RETRIES = 2;

export class OpenRouterModel implements ModelPort {
  readonly name: string;
  readonly harnessCompactAt: number;
  private apiKey: string;
  private baseUrl: string;
  private fetch: typeof fetch;
  private sleep: (ms: number) => Promise<void>;

  constructor(options: { model?: string; compactAt?: number; apiKey?: string; baseUrl?: string; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {}) {
    const apiKey = options.apiKey ?? globalThis.process?.env?.OPENROUTER_API_KEY;
    if (!apiKey) throw new Error("Set OPENROUTER_API_KEY to use OpenRouter");
    this.apiKey = apiKey;
    this.name = options.model ?? OPENROUTER_DEFAULT_MODEL;
    this.harnessCompactAt = options.compactAt ?? HARNESS_COMPACT_AT_TOKENS;
    this.baseUrl = options.baseUrl ?? "https://openrouter.ai/api/v1";
    // Called through a wrapper: on Cloudflare, fetch must not be called with another object as `this`.
    this.fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    // A tool call whose arguments are not JSON is the same failure as schema_enforcement_failed:
    // throw the answer away, run none of it, and ask again.
    for (let attempt = 0; ; attempt++) {
      const response = await this.once(request);
      if (response.stopReason !== "schema_enforcement_failed" || attempt >= SCHEMA_RETRIES) return response;
    }
  }

  private async once(request: ModelRequest): Promise<ModelResponse> {
    const body = {
      model: this.name,
      max_tokens: 16000,
      messages: [{ role: "system", content: request.system }, ...toChat(request.messages)],
      ...(request.tools?.length ? { tools: request.tools.map(toFunction) } : {}),
      ...(request.format ? { response_format: { type: "json_schema", json_schema: { name: "answer", strict: true, schema: request.format } } } : {}),
      usage: { include: true },
    };
    // Busy, rate limited or briefly down: wait and send it again, as Anthropic's SDK does for
    // Claude (two retries, waiting as long as Retry-After asks, at most 20 s).
    let res: Response;
    let data: ChatResponse;
    for (let attempt = 0; ; attempt++) {
      res = await this.fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json", "x-openrouter-title": "mini-harness" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(180_000),
      });
      data = (await res.json().catch(() => ({}))) as ChatResponse;
      const failure = data.error ?? data.choices?.[0]?.error;
      if (res.ok && !failure) break;
      const code = Number(failure?.code ?? res.status);
      if (!RETRYABLE.has(code) || attempt >= TRANSIENT_RETRIES) throw new Error(`OpenRouter ${failure?.code ?? res.status}: ${failure?.message ?? res.statusText}${detailOf(failure)}`);
      const asked = Number(res.headers.get("retry-after"));
      await this.sleep(Math.min(asked > 0 ? asked * 1000 : 1000 * 2 ** attempt, 20_000));
    }

    const choice = data.choices?.[0];
    const content: ContentBlock[] = [];
    if (choice?.message?.content) content.push({ type: "text", text: choice.message.content, citations: null } as ContentBlock);
    let unreadable = false;
    for (const call of choice?.message?.tool_calls ?? []) {
      let input: unknown;
      try {
        input = JSON.parse(call.function.arguments || "{}");
      } catch {
        unreadable = true;
      }
      content.push({ type: "tool_use", id: call.id, name: call.function.name, input } as ContentBlock);
    }
    const finish = choice?.finish_reason ?? "unknown";
    const usage = data.usage ?? {};
    const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
    return {
      // Trust what came back over the label: some providers say "stop" and send tool calls, or the reverse.
      stopReason: unreadable ? "schema_enforcement_failed" : choice?.message?.tool_calls?.length ? "tool_use" : finish === "tool_calls" ? "end_turn" : (STOP[finish] ?? finish),
      content,
      model: data.model ?? this.name,
      usage: {
        // Chat Completions counts cached tokens inside prompt_tokens; ours keeps them apart.
        inputTokens: (usage.prompt_tokens ?? 0) - cached,
        outputTokens: usage.completion_tokens ?? 0,
        cacheReadTokens: cached,
        cacheWriteTokens: usage.prompt_tokens_details?.cache_write_tokens ?? 0,
        compactions: 0,
        ...(usage.cost != null ? { costUsd: usage.cost } : {}),
      },
    };
  }
}

function toFunction(tool: ToolSpec) {
  return { type: "function", function: { name: tool.name, description: tool.description ?? "", parameters: tool.input_schema } };
}

/** Anthropic-format messages to Chat Completions messages. */
export function toChat(messages: MessageParam[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const message of messages) {
    if (typeof message.content === "string") {
      out.push({ role: message.role, content: message.content });
      continue;
    }
    const blocks = message.content as unknown as Record<string, unknown>[];
    const text = blocks
      .filter((b) => b.type === "text")
      .map((b) => String(b.text))
      .join("\n");
    if (message.role === "assistant") {
      const calls = blocks
        .filter((b) => b.type === "tool_use")
        .map((b) => ({ id: String(b.id), type: "function" as const, function: { name: String(b.name), arguments: JSON.stringify(b.input ?? {}) } }));
      if (text || calls.length) out.push({ role: "assistant", content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    // Tool results answer the assistant message right before them, so they go first.
    for (const b of blocks.filter((b) => b.type === "tool_result")) {
      out.push({ role: "tool", tool_call_id: String(b.tool_use_id), content: resultText(b.content, b.is_error === true) });
    }
    if (text) out.push({ role: "user", content: text });
  }
  return out;
}

function resultText(content: unknown, isError: boolean): string {
  const text = typeof content === "string" ? content : Array.isArray(content) ? content.map((c) => (c as { text?: string }).text ?? "").join("\n") : "";
  return isError ? `Error: ${text}` : text;
}

/** A model on OpenRouter that can run Kid: it takes tools and a JSON schema for its answer. */
export interface OpenRouterListing {
  id: string;
  name: string;
  free: boolean;
  /** US dollars per million tokens. */
  inputPerM: number;
  outputPerM: number;
  context: number;
}

/** OpenRouter's public model list, cut to the models Kid can run on. Needs no key. */
export async function listOpenRouterModels(fetchFn: typeof fetch = fetch): Promise<OpenRouterListing[]> {
  const response = await fetchFn("https://openrouter.ai/api/v1/models");
  if (!response.ok) throw new Error(`OpenRouter's model list answered ${response.status}`);
  const body = (await response.json()) as {
    data: { id: string; name: string; context_length?: number; pricing?: { prompt?: string; completion?: string }; supported_parameters?: string[] }[];
  };
  return body.data
    .filter((m) => {
      const can = m.supported_parameters ?? [];
      // Batch variants answer only OpenRouter's batch API, never a chat (found in use: 404).
      if (/:batch$/i.test(m.id)) return false;
      return can.includes("tools") && (can.includes("response_format") || can.includes("structured_outputs"));
    })
    .map((m) => {
      const inputPerM = Number(m.pricing?.prompt ?? 0) * 1e6;
      const outputPerM = Number(m.pricing?.completion ?? 0) * 1e6;
      return { id: m.id, name: m.name, free: inputPerM === 0 && outputPerM === 0, inputPerM, outputPerM, context: m.context_length ?? 0 };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Whether OpenRouter accepts this key, asked before any model call so a typo shows at once. */
export async function checkOpenRouterKey(apiKey: string, fetchFn: typeof fetch = fetch): Promise<{ ok: true } | { ok: false; reason: string }> {
  const response = await fetchFn("https://openrouter.ai/api/v1/key", { headers: { authorization: `Bearer ${apiKey}` } });
  if (response.ok) return { ok: true };
  if (response.status === 401 || response.status === 403) {
    const shape = /^sk-or-v1-[0-9a-f]{64}$/i.test(apiKey) ? "" : " It doesn't look like an OpenRouter key, which starts with sk-or-v1-.";
    return { ok: false, reason: `OpenRouter says this key isn't valid: it may have been deleted or disabled, or copied only in part.${shape} Make a new one at openrouter.ai/settings/keys and paste it here.` };
  }
  return { ok: false, reason: `OpenRouter answered ${response.status} while checking the key; try again in a moment.` };
}
