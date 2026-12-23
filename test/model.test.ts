import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { COMPACTION_INSTRUCTIONS, ClaudeModel, SCHEMA_RETRIES } from "../src/model/model";

/** A stand-in for the SDK client that answers each streamed call from a list. */
function fakeClient(stopReasons: string[], usage: Record<string, unknown> = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 }) {
  const calls: Record<string, unknown>[] = [];
  const client = {
    beta: {
      messages: {
        stream(params: Record<string, unknown>) {
          calls.push(params);
          const stop = stopReasons[calls.length - 1] ?? "end_turn";
          return {
            finalMessage: async () => ({
              stop_reason: stop,
              model: "claude-opus-5-6",
              content: [{ type: "text", text: stop }],
              usage,
            }),
          };
        },
      },
    },
  };
  return { client: client as unknown as Anthropic, calls };
}

const request = { purpose: "agent" as const, system: "s", messages: [{ role: "user" as const, content: "hi" }] };

describe("the Claude client", () => {
  it("streams every call", async () => {
    const { client, calls } = fakeClient(["end_turn"]);
    const out = await new ClaudeModel({ client }).complete(request);
    expect([calls.length, out.stopReason, calls[0]!.output_config]).toEqual([1, "end_turn", { effort: "medium" }]);
  });

  it("throws away a response that broke its schema and sends the same request again", async () => {
    const { client, calls } = fakeClient(["schema_enforcement_failed", "end_turn"]);
    const out = await new ClaudeModel({ client }).complete(request);
    expect(out).toMatchObject({ stopReason: "end_turn", content: [{ text: "end_turn" }] });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(calls[0]);
  });

  it(`passes the failure on after ${SCHEMA_RETRIES} resends`, async () => {
    const { client, calls } = fakeClient(Array(10).fill("schema_enforcement_failed"));
    const out = await new ClaudeModel({ client }).complete(request);
    expect([out.stopReason, calls.length]).toEqual(["schema_enforcement_failed", SCHEMA_RETRIES + 1]);
  });
});

describe("compaction", () => {
  it("is on for agent calls, with our instructions and threshold, and off for triage", async () => {
    const { client, calls } = fakeClient([]);
    const model = new ClaudeModel({ client, compactAt: 80_000 });
    await model.complete(request);
    await model.complete({ ...request, purpose: "triage" });
    const [agent, triage] = calls as Record<string, any>[];
    expect(agent!.betas).toContain("compact-2026-01-12");
    expect(agent!.context_management.edits).toEqual([
      { type: "compact_20260112", trigger: { type: "input_tokens", value: 80_000 }, instructions: COMPACTION_INSTRUCTIONS },
    ]);
    expect(COMPACTION_INSTRUCTIONS).toContain("Do not call any tools");
    expect([triage!.betas.includes("compact-2026-01-12"), triage!.context_management]).toEqual([false, undefined]);
    expect(agent!.system).toEqual([{ type: "text", text: "s", cache_control: { type: "ephemeral" } }]);
  });

  it("counts the tokens of the summary step, which the top-level usage leaves out", async () => {
    const usage = {
      input_tokens: 20,
      output_tokens: 5,
      cache_read_input_tokens: 0,
      iterations: [
        { type: "compaction", input_tokens: 160_000, output_tokens: 3_000, cache_read_input_tokens: 0 },
        { type: "message", input_tokens: 20, output_tokens: 5, cache_read_input_tokens: 10 },
      ],
    };
    const { client } = fakeClient([], usage);
    const out = await new ClaudeModel({ client }).complete(request);
    expect(out.usage).toEqual({ inputTokens: 160_020, outputTokens: 3_005, cacheReadTokens: 10, cacheWriteTokens: 0, compactions: 1 });
  });

  it("refuses a threshold below the API minimum", () => {
    expect(() => new ClaudeModel({ client: fakeClient([]).client, compactAt: 10_000 })).toThrow("at least 50,000");
  });
});
