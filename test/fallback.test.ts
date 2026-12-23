import { describe, expect, it } from "vitest";
import { modelFromEnv } from "../src/model/choose";
import { FallbackModel } from "../src/model/fallback";
import type { ModelPort, ModelRequest } from "../src/model/model";
import { ClaudeModel } from "../src/model/model";
import { OpenRouterModel } from "../src/model/openrouter";
import { ScriptedModel, json, refuse, say } from "../src/model/scripted";
import { newTask, setup } from "./helpers";

const down = (name: string, why: string): ModelPort => ({
  name,
  complete: async () => {
    throw new Error(why);
  },
});
const ask: ModelRequest = { purpose: "agent", system: "s", messages: [{ role: "user", content: "hi" }] };

describe("the fallback chain", () => {
  it("sends the same request to the next model when one can't be reached, and says so", async () => {
    const backup = new ScriptedModel().agent(say("Hi from the backup."));
    const out = await new FallbackModel([down("claude", "credit balance is too low"), backup]).complete(ask);
    expect(out.content).toEqual(say("Hi from the backup.").content);
    expect(out.fellBackFrom).toEqual(["claude: credit balance is too low"]);
    expect(backup.requests[0]).toEqual(ask);
  });

  it("passes a refusal on as the answer, without trying another model", async () => {
    const backup = new ScriptedModel();
    const out = await new FallbackModel([new ScriptedModel().agent(refuse()), backup]).complete(ask);
    expect([out.stopReason, backup.requests.length]).toEqual(["refusal", 0]);
  });

  it("fails with every model's reason when all of them fail", async () => {
    await expect(new FallbackModel([down("a", "no credits"), down("b", "bad key")]).complete(ask)).rejects.toThrow("every model failed. a: no credits | b: bad key");
  });

  it("is built from MODELS, in order, with model names that contain colons", () => {
    const chain = modelFromEnv({ MODELS: "anthropic:claude-opus-5-6, openrouter:z-ai/glm-5.3:free", OPENROUTER_API_KEY: "k", ANTHROPIC_API_KEY: "x" });
    expect(chain.name).toBe("claude-opus-5-6 → z-ai/glm-5.3:free");
    expect(modelFromEnv({ MODELS: "openrouter:z-ai/glm-5.3:free", OPENROUTER_API_KEY: "k" })).toBeInstanceOf(OpenRouterModel);
    expect(modelFromEnv({ ANTHROPIC_API_KEY: "x" })).toBeInstanceOf(ClaudeModel);
    expect(() => modelFromEnv({ MODELS: "claude-opus-5-6" })).toThrow("provider:model");
  });

  it("finishes a task when the main model is down, and the trace names the model that answered", async () => {
    const t = setup();
    const backup = new ScriptedModel().triage(newTask("Dinner", [])).agent(say("Found it."));
    (t.harness as unknown as { deps: { model: ModelPort } }).deps.model = new FallbackModel([down("claude", "credit balance is too low"), backup]);
    t.send("Find dinner");
    await t.harness.settle();
    expect(t.onlyTask().state).toBe("done");
    const chats = t.harness.stores.db.all("SELECT attrs FROM spans WHERE name LIKE 'chat %'").map((r) => JSON.parse(String(r.attrs)));
    expect(chats.map((a) => [a["gen_ai.response.model"], a["harness.model.fell_back_from"]])).toEqual([
      ["scripted", ["claude: credit balance is too low"]],
      ["scripted", ["claude: credit balance is too low"]],
    ]);
  });
});
