import { describe, expect, it } from "vitest";
import type { ModelResponse } from "../src/model/model";
import { call, json, say } from "../src/model/scripted";
import { newTask, setup } from "./helpers";

/** What a weaker or differently-behaved model does, and what the harness does about it (decision 0017). */
const search = { name: "dining_search_venues", input: { area: "Victoria Island", cuisine: "" } };
const toolResults = (t: ReturnType<typeof setup>) =>
  t.model.requests
    .filter((r) => r.purpose === "agent")
    .at(-1)!
    .messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []))
    .filter((b) => b.type === "tool_result")
    .map((b) => (b as { content: string }).content);

describe("triage with any model", () => {
  it("reads the decision out of prose and code fences", async () => {
    const t = setup();
    t.model.triage(say('Sure! Here it is:\n```json\n{"decision":"new_task","task_id":"","title":"Dinner","checks":[],"reply":""}\n```')).agent(say("Found it."));
    t.send("Find dinner");
    await t.harness.settle();
    expect(t.onlyTask()).toMatchObject({ title: "Dinner", state: "done" });
  });

  it("asks once more when the answer can't be read, saying what was wrong", async () => {
    const t = setup();
    t.model.triage(say("I think this is a new task about dinner."), newTask("Dinner", [])).agent(say("Found it."));
    t.send("Find dinner");
    await t.harness.settle();
    expect(t.onlyTask().state).toBe("done");
    const retry = t.model.requests.filter((r) => r.purpose === "triage")[1]!;
    expect(retry.messages.at(-1)!.content).toContain("Reply with only the JSON object");
  });
});

describe("tool calls with any model", () => {
  it("refuses the same call with the same input after two, so a looping model can't burn the turn", async () => {
    const t = setup();
    t.model.triage(newTask("Dinner", [])).agent(call(search), call(search), call(search), say("Nok by Alara is free."));
    t.send("Find dinner");
    await t.harness.settle();
    expect(toolResults(t).at(-1)).toContain("You already called dining_search_venues with exactly this input 2 times this turn");
    expect(t.onlyTask().state).toBe("done");
  });

  it("names the real tools when the model guesses a name", async () => {
    const t = setup();
    t.model.triage(newTask("Dinner", [])).agent(call({ name: "search_restaurants", input: {} }), call(search), say("Found it."));
    t.send("Find dinner");
    await t.harness.settle();
    const first = t.model.requests.filter((r) => r.purpose === "agent")[1]!;
    const result = first.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((b) => b.type === "tool_result") as { content: string };
    expect(result.content).toMatch(/There is no tool called search_restaurants\. The tools are: .*dining_search_venues/);
  });

  it("treats a 'tool use' stop with no tool calls as a finished answer", async () => {
    const t = setup();
    const empty: ModelResponse = { ...say("All done."), stopReason: "tool_use" };
    t.model.triage(newTask("Dinner", [])).agent(empty);
    t.send("Find dinner");
    await t.harness.settle();
    expect(t.onlyTask().state).toBe("done");
    expect(t.said()).toEqual(["All done."]);
  });

  it("still won't say a booking is done when the model claims it without booking", async () => {
    const t = setup();
    t.model.triage(newTask("Dinner", ["booking_confirmation"])).agent(say("Booked! See you at 7."), say("Booked, truly."));
    t.send("Book dinner");
    await t.harness.settle();
    expect(t.onlyTask().state).toBe("failed");
    expect(t.said().join(" ")).not.toContain("Booked");
  });
});

describe("saying it can't be done (decision 0018)", () => {
  it("ends the task as not done and sends Kid's reason and findings as one plain reply", async () => {
    const t = setup();
    t.model
      .triage(newTask("Book a hotel in Port Harcourt", ["booking_confirmation"]))
      .agent(
        call({ name: "web_search", input: { query: "hotels Port Harcourt" } }),
        call({ name: "cannot_do", input: { reason: "I have no way to book hotels.", found: "Coral Reef Hotel, GRA: +234 816 282 3170", next_step: "" } }),
      );
    t.send("Book a hotel for me in Port Harcourt");
    await t.harness.settle();
    expect(t.onlyTask().state).toBe("failed");
    expect(t.said()).toEqual(["I have no way to book hotels. Coral Reef Hotel, GRA: +234 816 282 3170"]);
  });

  it("keeps the task open when Kid offers a next step, so the answer continues it with what was found", async () => {
    const t = setup();
    const offer = { reason: "I can't book hotels directly", found: "Novotel and Coral Reef have WhatsApp numbers.", next_step: "Which one? I can message them on WhatsApp to book for you." };
    t.model
      .triage(newTask("Book a hotel in Port Harcourt", []))
      .agent(call({ name: "cannot_do", input: offer }), (request) => {
        expect(JSON.stringify(request.messages)).toContain("Novotel and Coral Reef");
        return say("I'll message Novotel.");
      });
    t.send("Book a hotel for me in Port Harcourt");
    await t.harness.settle();
    expect(t.onlyTask()).toMatchObject({ state: "waiting", wait: { kind: "person" } });
    expect(t.said()).toEqual(["I can't book hotels directly. Novotel and Coral Reef have WhatsApp numbers. Which one? I can message them on WhatsApp to book for you."]);

    const taskId = t.onlyTask().id;
    t.model.triage(json({ decision: "existing_task", task_id: taskId, title: "", checks: [], reply: "" }));
    t.send("Novotel");
    await t.harness.settle();
    expect(t.said().at(-1)).toBe("I'll message Novotel.");
  });
});
