import { describe, expect, it } from "vitest";
import { json } from "../src/model/scripted";
import { setup } from "./helpers";

describe("remembering from a quick reply (decision 0018)", () => {
  it("saves what triage was told to remember, in code, and recalls it in a later reply", async () => {
    const t = setup();
    t.model.triage(
      json({ decision: "reply", task_id: "", title: "", checks: [], reply: "Noted: you're allergic to peanuts.", remember: [{ key: "Food Allergy", value: "peanuts" }] }),
      (request) => {
        expect(JSON.stringify(request.messages)).toContain("- food_allergy: peanuts");
        return json({ decision: "reply", task_id: "", title: "", checks: [], reply: "Peanuts.", remember: [] });
      },
    );
    t.send("Remember that I'm allergic to peanuts");
    await t.harness.settle();
    expect(t.harness.stores.memory.current("usr_ada", 10)).toMatchObject([{ key: "food_allergy", value: "peanuts" }]);
    t.send("What am I allergic to?");
    await t.harness.settle();
    expect(t.said()).toEqual(["Noted: you're allergic to peanuts.", "Peanuts."]);
  });

  it("still reads a triage answer from a model that leaves out remember", async () => {
    const t = setup();
    t.model.triage(json({ decision: "reply", task_id: "", title: "", checks: [], reply: "Hi!" }));
    t.send("Hello");
    await t.harness.settle();
    expect(t.said()).toEqual(["Hi!"]);
  });
});
