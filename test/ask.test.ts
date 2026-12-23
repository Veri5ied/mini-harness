import { describe, expect, it } from "vitest";
import { call, compactedThen, json, say } from "../src/model/scripted";
import { HOUR, newTask, setup } from "./helpers";

const ask = (question: string) => call({ name: "ask_person", input: { question } });
const followUp = (taskId: string) => json({ decision: "existing_task", task_id: taskId, title: "", checks: [], reply: "" });

describe("asking the person", () => {
  it("sends the question once, waits, and carries on with the answer", async () => {
    const t = setup();
    t.model.triage(newTask("Dinner", ["booking_confirmation"])).agent(ask("Which area, and for how many?"));
    t.send("Book me a table");
    await t.harness.settle();

    expect(t.said()).toEqual(["Which area, and for how many?"]);
    expect(t.onlyTask()).toMatchObject({ state: "waiting", wait: { kind: "person", question: "Which area, and for how many?" } });
    await t.harness.settle();
    expect(t.said()).toHaveLength(1);

    const task = t.onlyTask();
    t.model
      .triage(followUp(task.id))
      .agent(
        call({ name: "dining_search_venues", input: { area: "Victoria Island", cuisine: "" } }),
        call({ name: "dining_reserve", input: { venue_id: "ven_alara", date: "2026-12-24", time: "19:00", party_size: 2 } }),
        say("Booked for two."),
      );
    t.send("Victoria Island, two of us, tomorrow 7pm");
    await t.harness.settle();
    t.approve();
    await t.harness.settle();

    expect(t.onlyTask()).toMatchObject({ state: "done", sendBacks: 0 });
    expect(JSON.stringify(t.model.requests.at(-1)?.messages)).toContain("Victoria Island, two of us");
  });

  it("delivers a second question in the same task too", async () => {
    const t = setup();
    t.model.triage(newTask("Dinner", ["booking_confirmation"])).agent(ask("Which area?"));
    t.send("Book me a table");
    await t.harness.settle();
    t.model.triage(followUp(t.onlyTask().id)).agent(ask("For how many people?"));
    t.send("Lekki");
    await t.harness.settle();
    expect(t.said()).toEqual(["Which area?", "For how many people?"]);
  });

  it("gives up when the person never answers", async () => {
    const t = setup();
    t.model.triage(newTask("Dinner", ["booking_confirmation"])).agent(ask("Which area?"));
    t.send("Book me a table");
    await t.harness.settle();
    t.clock.advance(73 * HOUR);
    await t.harness.settle();
    expect(t.onlyTask().state).toBe("failed");
    expect(t.said().at(-1)).toContain("I didn't hear back in time (waiting for your answer)");
  });
});

describe("a compacted conversation", () => {
  it("keeps the summary block in history, sends it back, and never shows it to the person", async () => {
    const t = setup();
    t.model
      .triage(newTask("Find a spot", []))
      .agent(
        compactedThen("SECRET SUMMARY of the earlier work", call({ name: "dining_search_venues", input: { area: "Lekki", cuisine: "" } })),
        say("Yellow Chilli in Lekki."),
      );
    t.send("Where can I eat in Lekki?");
    await t.harness.settle();

    const sentBack = JSON.stringify(t.model.requests.at(-1)?.messages);
    expect(sentBack).toContain('"type":"compaction"');
    expect(sentBack).toContain("SECRET SUMMARY");
    expect(t.said()).toEqual(["Yellow Chilli in Lekki."]);
    expect(t.onlyTask().state).toBe("done");
  });
});
