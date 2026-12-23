import { describe, expect, it } from "vitest";
import { modelFromEnv } from "../src/model/choose";
import { ClaudeModel } from "../src/model/model";
import { OpenRouterModel, toChat } from "../src/model/openrouter";

/** A fetch that answers from a list and keeps every request body. */
function fakeFetch(...answers: { status?: number; body: unknown }[]) {
  const sent: Record<string, unknown>[] = [];
  const fn = (async (_url: string, init: { body: string }) => {
    sent.push(JSON.parse(init.body));
    const next = answers.shift()!;
    return new Response(JSON.stringify(next.body), { status: next.status ?? 200 });
  }) as unknown as typeof fetch;
  return { fn, sent };
}
const choice = (message: unknown, finish_reason: string) => ({ choices: [{ message, finish_reason }], usage: { prompt_tokens: 120, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 100 }, cost: 0.0012 } });

describe("the OpenRouter model", () => {
  it("turns tool calls into tool_use blocks, and reports cached tokens and cost apart", async () => {
    const { fn, sent } = fakeFetch({ body: choice({ content: null, tool_calls: [{ id: "c1", function: { name: "dining_search_venues", arguments: '{"area":"Ikoyi"}' } }] }, "tool_calls") });
    const model = new OpenRouterModel({ apiKey: "k", model: "z-ai/glm-5.3:free", fetch: fn });
    const out = await model.complete({ purpose: "agent", system: "be kind", messages: [{ role: "user", content: "dinner" }], tools: [{ name: "dining_search_venues", description: "d", input_schema: { type: "object", properties: {} } }] });
    expect(out.stopReason).toBe("tool_use");
    expect(out.content).toEqual([{ type: "tool_use", id: "c1", name: "dining_search_venues", input: { area: "Ikoyi" } }]);
    expect(out.usage).toMatchObject({ inputTokens: 20, cacheReadTokens: 100, outputTokens: 30, costUsd: 0.0012 });
    expect(sent[0]).toMatchObject({ model: "z-ai/glm-5.3:free", messages: [{ role: "system", content: "be kind" }, { role: "user", content: "dinner" }], tools: [{ type: "function", function: { name: "dining_search_venues" } }] });
  });

  it("asks again when a tool call's arguments are not JSON, and never returns that call", async () => {
    const { fn, sent } = fakeFetch(
      { body: choice({ tool_calls: [{ id: "c1", function: { name: "x", arguments: "{oops" } }] }, "tool_calls") },
      { body: choice({ content: "Done." }, "stop") },
    );
    const out = await new OpenRouterModel({ apiKey: "k", fetch: fn }).complete({ purpose: "agent", system: "s", messages: [{ role: "user", content: "hi" }] });
    expect([sent.length, out.stopReason, out.content]).toEqual([2, "end_turn", [{ type: "text", text: "Done.", citations: null }]]);
  });

  it("asks for JSON matching the triage schema", async () => {
    const { fn, sent } = fakeFetch({ body: choice({ content: "{}" }, "stop") });
    await new OpenRouterModel({ apiKey: "k", fetch: fn }).complete({ purpose: "triage", system: "s", messages: [{ role: "user", content: "hi" }], format: { type: "object" } });
    expect(sent[0]!.response_format).toEqual({ type: "json_schema", json_schema: { name: "answer", strict: true, schema: { type: "object" } } });
  });

  it("throws the provider's own words when it refuses the call", async () => {
    const { fn } = fakeFetch({ status: 402, body: { error: { code: 402, message: "Insufficient credits" } } });
    await expect(new OpenRouterModel({ apiKey: "k", fetch: fn }).complete({ purpose: "agent", system: "s", messages: [{ role: "user", content: "hi" }] })).rejects.toThrow("OpenRouter 402: Insufficient credits");
  });

  it("sends tool results back as tool messages, after the call they answer, and drops thinking", () => {
    const chat = toChat([
      { role: "user", content: "book it" },
      { role: "assistant", content: [{ type: "thinking", thinking: "", signature: "s" }, { type: "text", text: "Looking." }, { type: "tool_use", id: "c1", name: "t", input: { a: 1 } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: [{ type: "text", text: "2 venues" }] }, { type: "text", text: "note" }] },
    ]);
    expect(chat).toEqual([
      { role: "user", content: "book it" },
      { role: "assistant", content: "Looking.", tool_calls: [{ id: "c1", type: "function", function: { name: "t", arguments: '{"a":1}' } }] },
      { role: "tool", tool_call_id: "c1", content: "2 venues" },
      { role: "user", content: "note" },
    ]);
  });

  it("is picked by PROVIDER, and Claude stays the default", () => {
    expect(modelFromEnv({ PROVIDER: "openrouter", OPENROUTER_API_KEY: "k" }).name).toBe("anthropic/claude-opus-5.6");
    expect(modelFromEnv({ ANTHROPIC_API_KEY: "x" })).toBeInstanceOf(ClaudeModel);
    expect(() => modelFromEnv({ PROVIDER: "openrouter" })).toThrow("OPENROUTER_API_KEY");
  });
});

describe("the OpenRouter model's stop reason", () => {
  it("trusts what came back over the provider's label", async () => {
    const { fn } = fakeFetch(
      { body: choice({ tool_calls: [{ id: "c1", function: { name: "t", arguments: "{}" } }] }, "stop") },
      { body: choice({ content: "Done." }, "tool_calls") },
    );
    const model = new OpenRouterModel({ apiKey: "k", fetch: fn });
    const ask = { purpose: "agent" as const, system: "s", messages: [{ role: "user" as const, content: "hi" }] };
    expect((await model.complete(ask)).stopReason).toBe("tool_use");
    expect((await model.complete(ask)).stopReason).toBe("end_turn");
  });
});

describe("bring your own key", () => {
  it("lists only the OpenRouter models that take tools and a JSON schema, with prices per million tokens", async () => {
    const { listOpenRouterModels } = await import("../src/model/openrouter");
    const data = [
      { id: "b/tools-and-json", name: "B", context_length: 128000, pricing: { prompt: "0.000002", completion: "0.00001" }, supported_parameters: ["tools", "response_format"] },
      { id: "a/free:free", name: "A", pricing: { prompt: "0", completion: "0" }, supported_parameters: ["tools", "structured_outputs"] },
      { id: "c/no-tools", name: "C", supported_parameters: ["response_format"] },
      { id: "d/no-json", name: "D", supported_parameters: ["tools"] },
    ];
    const fn = (async () => new Response(JSON.stringify({ data }))) as unknown as typeof fetch;
    expect(await listOpenRouterModels(fn)).toEqual([
      { id: "a/free:free", name: "A", free: true, inputPerM: 0, outputPerM: 0, context: 0 },
      { id: "b/tools-and-json", name: "B", free: false, inputPerM: 2, outputPerM: 10, context: 128000 },
    ]);
  });

  it("says plainly when OpenRouter rejects a pasted key", async () => {
    const { checkOpenRouterKey } = await import("../src/model/openrouter");
    const seen: string[] = [];
    const fn = (async (_url: string, init: RequestInit) => {
      seen.push(String((init.headers as Record<string, string>).authorization));
      return new Response("{}", { status: 401 });
    }) as unknown as typeof fetch;
    const refused = await checkOpenRouterKey("sk-or-wrong", fn);
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.reason).toContain("starts with sk-or-v1-");
    expect(seen).toEqual(["Bearer sk-or-wrong"]);
  });
});

describe("the OpenRouter model when the provider is busy", () => {
  const ask = { purpose: "agent" as const, system: "s", messages: [{ role: "user" as const, content: "hi" }] };
  const ok = { choices: [{ message: { content: "Hi." }, finish_reason: "stop" }] };

  it("waits as long as Retry-After asks and sends the call again", async () => {
    const waits: number[] = [];
    let calls = 0;
    const fn = (async () => {
      calls++;
      return calls === 1 ? new Response(JSON.stringify({ error: { code: 429, message: "rate limited" } }), { status: 429, headers: { "retry-after": "3" } }) : new Response(JSON.stringify(ok));
    }) as unknown as typeof fetch;
    const model = new OpenRouterModel({ apiKey: "k", fetch: fn, sleep: async (ms) => void waits.push(ms) });
    expect((await model.complete(ask)).content).toEqual([{ type: "text", text: "Hi.", citations: null }]);
    expect(waits).toEqual([3000]);
  });

  it("gives up after two retries, and never retries an error that won't change", async () => {
    let calls = 0;
    const busy = (async () => {
      calls++;
      return new Response(JSON.stringify({ error: { code: 503, message: "busy" } }), { status: 503 });
    }) as unknown as typeof fetch;
    await expect(new OpenRouterModel({ apiKey: "k", fetch: busy, sleep: async () => {} }).complete(ask)).rejects.toThrow("OpenRouter 503: busy");
    expect(calls).toBe(3);
    calls = 0;
    const broke = (async () => {
      calls++;
      return new Response(JSON.stringify({ error: { code: 402, message: "no credits" } }), { status: 402 });
    }) as unknown as typeof fetch;
    await expect(new OpenRouterModel({ apiKey: "k", fetch: broke, sleep: async () => {} }).complete(ask)).rejects.toThrow("OpenRouter 402");
    expect(calls).toBe(1);
  });
});

describe("the OpenRouter model's errors", () => {
  it("say the provider's own reason", async () => {
    const fn = (async () =>
      new Response(JSON.stringify({ error: { code: 400, message: "Provider returned error", metadata: { provider_name: "Z.AI", raw: "glm-5.3:free is temporarily rate-limited upstream" } } }), { status: 400 })) as unknown as typeof fetch;
    const ask = { purpose: "agent" as const, system: "s", messages: [{ role: "user" as const, content: "hi" }] };
    await expect(new OpenRouterModel({ apiKey: "k", fetch: fn }).complete(ask)).rejects.toThrow(
      "OpenRouter 400: Provider returned error (Z.AI: glm-5.3:free is temporarily rate-limited upstream)",
    );
  });
});
