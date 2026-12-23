import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { ClaudeModel, SCHEMA_RETRIES } from "../src/model/model";

/** A stand-in for the SDK client that answers each streamed call from a list. */
function fakeClient(stopReasons: string[]) {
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
              usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 },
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
