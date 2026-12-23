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
