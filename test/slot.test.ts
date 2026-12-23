import { describe, expect, it } from "vitest";
import { ScriptedModel, say } from "../src/model/scripted";
import { ModelSlot } from "../src/model/slot";
import { newTask, setup } from "./helpers";

describe("the playground's swappable model", () => {
  it("fails a call like an unreachable model until one is chosen, then sends every call to it", async () => {
    const slot = new ModelSlot();
    const ask = { purpose: "agent" as const, system: "s", messages: [{ role: "user" as const, content: "hi" }] };
    await expect(slot.complete(ask)).rejects.toThrow("no model chosen yet");
    expect([slot.ready, slot.name]).toEqual([false, "no model yet"]);
    slot.set(new ScriptedModel().agent(say("Hi.")));
    expect((await slot.complete(ask)).content).toEqual(say("Hi.").content);
    expect([slot.ready, slot.name]).toEqual([true, "scripted"]);
  });

  it("lets the next turn run on a model chosen mid-chat", async () => {
    const t = setup();
    const slot = new ModelSlot(new ScriptedModel().triage(newTask("Dinner", [])).agent(say("Found it.")));
    (t.harness as unknown as { deps: { model: unknown } }).deps.model = slot;
    t.send("Find dinner");
    await t.harness.settle();
    const second = new ScriptedModel().triage(newTask("Lunch", [])).agent(say("Found lunch."));
    slot.set(second);
    t.send("Find lunch");
    await t.harness.settle();
    expect(second.requests.map((r) => r.purpose)).toEqual(["triage", "agent"]);
    expect(t.said()).toEqual(["Found it.", "Found lunch."]);
  });
});
