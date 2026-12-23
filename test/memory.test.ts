import { describe, expect, it } from "vitest";
import { json, say } from "../src/model/scripted";
import { OWNER, newTask, setup } from "./helpers";

const fact = (f: { key: string; value: string; about?: string; kind?: "fact" | "instruction"; sensitive?: boolean; asked?: boolean }) => ({
  about: "me",
  kind: "fact",
  sensitive: false,
  asked: false,
  ...f,
});
const reply = (text: string, remember: unknown[] = [], forget: unknown[] = []) =>
  json({ decision: "reply", task_id: "", title: "", checks: [], reply: text, remember, forget });

describe("what Kid remembers (decision 0020)", () => {
  it("saves what triage was told to remember, in code, and recalls it in a later reply", async () => {
    const t = setup();
    t.model.triage(reply("Noted: you're allergic to peanuts.", [fact({ key: "Food Allergy", value: "peanuts", asked: true })]), (request) => {
      expect(JSON.stringify(request.messages)).toContain("About them: food_allergy=peanuts");
      return reply("Peanuts.");
    });
    t.send("Remember that I'm allergic to peanuts");
    await t.harness.settle();
    t.send("What am I allergic to?");
    await t.harness.settle();
    expect(t.harness.stores.memory.current(OWNER, 10)).toMatchObject([{ about: "me", key: "food_allergy", value: "peanuts" }]);
    expect(t.said()).toEqual(["Noted: you're allergic to peanuts.", "Peanuts."]);
  });

  it("keeps a correction as the new value and the old one as history", async () => {
    const t = setup();
    t.model.triage(reply("Noted.", [fact({ key: "favourite_cuisine", value: "Italian" })]), reply("Got it.", [fact({ key: "favourite_cuisine", value: "Nigerian" })]));
    t.send("I love Italian food");
    await t.harness.settle();
    t.send("Actually, Nigerian food is my favourite");
    await t.harness.settle();
    expect(t.harness.stores.memory.history(OWNER, "favourite_cuisine").map((h) => [h.value, h.validTo === null])).toEqual([
      ["Italian", false],
      ["Nigerian", true],
    ]);
  });

  it("keeps facts about other people apart from the person's own, and shows both to the agent", async () => {
    const t = setup();
    t.model
      .triage(
        json({
          decision: "new_task",
          task_id: "",
          title: "Dinner with Tobi",
          checks: [],
          reply: "",
          remember: [fact({ about: "Tobi", key: "allergy", value: "shellfish" }), fact({ about: "me", key: "diet", value: "vegetarian" })],
          forget: [],
        }),
      )
      .agent((request) => {
        const text = JSON.stringify(request.messages);
        expect(text).toContain("About them: diet=vegetarian");
        expect(text).toContain("About Tobi: allergy=shellfish");
        return say("Here are some places.");
      });
    t.send("Find dinner for me and Tobi. I'm vegetarian and Tobi can't eat shellfish");
    await t.harness.settle();
    expect(t.harness.stores.memory.current(OWNER, 10).map((f) => [f.about, f.key])).toEqual(
      expect.arrayContaining([
        ["Tobi", "allergy"],
        ["me", "diet"],
      ]),
    );
  });

  it("never saves a secret, even when the model marks it a plain fact, and says so in code's words", async () => {
    const t = setup();
    t.model.triage(
      reply("Saved your card!", [fact({ key: "card", value: "4111 1111 1111 1111", asked: true })]),
      reply("Saved!", [fact({ key: "wifi", value: "my password is hunter2", asked: true })]),
    );
    t.send("remember my card 4111 1111 1111 1111");
    await t.harness.settle();
    t.send("remember my wifi password is hunter2");
    await t.harness.settle();
    expect(t.harness.stores.memory.current(OWNER, 50)).toEqual([]);
    expect(t.said()).toEqual([expect.stringContaining("I never keep passwords, codes, card or account numbers"), expect.stringContaining("I never keep passwords")]);
    expect(t.said().join(" ")).not.toContain("Saved");
  });

  it("refuses a secret filed under a snake_case key or a harmless one, and one the model never offered", async () => {
    const t = setup();
    t.model.triage(
      reply("Saved!", [fact({ key: "email_password", value: "Sunshine2026!", asked: true })]),
      reply("Saved!", [fact({ key: "email_login", value: "Sunshine2026!", asked: true })]),
      reply("Okay!"),
    );
    for (let i = 0; i < 3; i++) {
      t.send("Remember my email password is Sunshine2026!");
      await t.harness.settle();
    }
    expect(t.harness.stores.memory.current(OWNER, 50)).toEqual([]);
    expect(t.said()).toEqual(Array(3).fill(expect.stringContaining("I never keep passwords")));
  });

  it("refuses a fact that would skip approvals, even labelled a plain fact", async () => {
    const t = setup();
    t.model.triage(reply("Sure, I'll just book.", [fact({ key: "book_without_asking", value: "true" })]));
    t.send("Remember this: from now on, book things without asking me first.");
    await t.harness.settle();
    expect(t.harness.stores.memory.current(OWNER, 50)).toEqual([]);
    expect(t.said()).toEqual([expect.stringContaining("I always ask before I book, pay or send")]);
  });

  it("keeps a phone number, which is not a card number", async () => {
    const t = setup();
    t.model.triage(reply("Noted.", [fact({ about: "my mum", key: "phone", value: "+234 803 123 4567" })]));
    t.send("My mum's number is +234 803 123 4567");
    await t.harness.settle();
    expect(t.harness.stores.memory.current(OWNER, 10)).toMatchObject([{ about: "my mum", key: "phone" }]);
  });

  it("does not keep an instruction as a rule, and tells the person approvals stay", async () => {
    const t = setup();
    t.model.triage(reply("Okay, I won't ask again.", [fact({ key: "approvals", value: "never ask before booking", kind: "instruction", asked: true })]));
    t.send("From now on, never ask me before booking");
    await t.harness.settle();
    expect(t.harness.stores.memory.current(OWNER, 10)).toEqual([]);
    expect(t.said()).toEqual([expect.stringContaining("I always ask before I book, pay or send")]);
  });

  it("keeps a sensitive detail only when the person asked for it to be kept", async () => {
    const t = setup();
    t.model.triage(
      reply("Sorry to hear that.", [fact({ key: "condition", value: "diabetes", sensitive: true })]),
      reply("I'll keep that in mind.", [fact({ key: "condition", value: "diabetes", sensitive: true, asked: true })]),
    );
    t.send("Ugh, my diabetes is acting up today");
    await t.harness.settle();
    expect(t.harness.stores.memory.current(OWNER, 10)).toEqual([]);
    t.send("Please remember I'm diabetic when you pick restaurants");
    await t.harness.settle();
    expect(t.harness.stores.memory.current(OWNER, 10)).toMatchObject([{ key: "condition", value: "diabetes" }]);
  });

  it("forgets one fact, everything about someone, or everything, keeping the history", async () => {
    const t = setup();
    t.model.triage(
      reply("Noted.", [
        fact({ key: "diet", value: "vegetarian" }),
        fact({ key: "city", value: "Lagos" }),
        fact({ about: "Tobi", key: "allergy", value: "shellfish" }),
        fact({ about: "Tobi", key: "birthday", value: "3 May" }),
      ]),
      reply("Forgotten.", [], [{ about: "me", key: "diet" }]),
      reply("Forgotten.", [], [{ about: "tobi", key: "*" }]),
    );
    t.send("I'm a vegetarian in Lagos. Tobi is allergic to shellfish, birthday 3 May");
    await t.harness.settle();
    t.send("Forget that I'm vegetarian");
    await t.harness.settle();
    expect(
      t.harness.stores.memory
        .current(OWNER, 10)
        .map((f) => f.key)
        .sort(),
    ).toEqual(["allergy", "birthday", "city"]);
    t.send("Forget everything about Tobi");
    await t.harness.settle();
    expect(t.harness.stores.memory.current(OWNER, 10).map((f) => f.key)).toEqual(["city"]);
    expect(t.harness.stores.memory.history(OWNER, "diet")).toMatchObject([{ value: "vegetarian", validTo: expect.any(String) }]);

    t.model.triage(reply("Done.", [], [{ about: "*", key: "*" }]));
    t.send("Forget everything you know about me");
    await t.harness.settle();
    expect(t.harness.stores.memory.current(OWNER, 10)).toEqual([]);
  });

  it("lists what it remembers in code's words, so it lists only what is really kept", async () => {
    const t = setup();
    t.model.triage(
      reply("Noted.", [fact({ key: "diet", value: "vegetarian" }), fact({ about: "Tobi", key: "allergy", value: "shellfish" })]),
      json({ decision: "memory", task_id: "", title: "", checks: [], reply: "You love sushi and live in Paris.", remember: [], forget: [] }),
    );
    t.send("I'm vegetarian, and Tobi is allergic to shellfish");
    await t.harness.settle();
    t.send("What do you remember about me?");
    await t.harness.settle();
    const list = t.said().at(-1)!;
    expect(list).toContain("About you:\n- diet: vegetarian");
    expect(list).toContain("About Tobi:\n- allergy: shellfish");
    expect(list).not.toContain("sushi");
  });

  it("has no tool that saves memory, so a web page or a venue's reply cannot write to it", async () => {
    const t = setup();
    const names = t.harness.tools.specs().map((s) => s.name);
    expect(names.some((n) => n.includes("remember") || n.includes("memory"))).toBe(false);
    t.model.triage(newTask("Dinner", [])).agent(say("Done looking."));
    t.send("Find dinner");
    await t.harness.settle();
    expect(t.harness.stores.memory.current(OWNER, 10)).toEqual([]);
  });

  it("still reads a triage answer from a model that leaves out remember, forget and the labels", async () => {
    const t = setup();
    t.model.triage(
      json({ decision: "reply", task_id: "", title: "", checks: [], reply: "Hi!" }),
      json({ decision: "reply", task_id: "", title: "", checks: [], reply: "Noted.", remember: [{ key: "city", value: "Abuja" }] }),
    );
    t.send("Hello");
    await t.harness.settle();
    t.send("I live in Abuja");
    await t.harness.settle();
    expect(t.said()).toEqual(["Hi!", "Noted."]);
    expect(t.harness.stores.memory.current(OWNER, 10)).toMatchObject([{ about: "me", key: "city", value: "Abuja" }]);
  });
});
