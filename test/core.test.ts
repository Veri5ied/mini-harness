import { describe, expect, it } from "vitest";
import { MAX_LOOP_STEPS_PER_TURN } from "../src/core/limits";
import { call, json, say } from "../src/model/scripted";
import type { LoopStep, StepName } from "../src/turn/runner";
import { runTurn } from "../src/turn/runner";
import { HOUR, OWNER, newTask, setup } from "./helpers";

describe("triage", () => {
  it("answers a plain message without opening a task", async () => {
    const t = setup();
    t.model.triage(json({ decision: "reply", task_id: "", title: "", checks: [], reply: "Hi Ada!" }));
    t.send("hello");
    await t.harness.settle();
    expect(t.said()).toEqual(["Hi Ada!"]);
    expect(t.harness.stores.db.all("SELECT * FROM tasks")).toHaveLength(0);
  });

  it("takes a repeated message once", async () => {
    const t = setup();
    t.model.triage(json({ decision: "reply", task_id: "", title: "", checks: [], reply: "Hi" }));
    t.harness.receiveMessage({ ownerId: OWNER, messageId: "same", text: "hello" });
    expect(t.harness.receiveMessage({ ownerId: OWNER, messageId: "same", text: "hello" })).toMatchObject({ added: false });
    await t.harness.settle();
    expect(t.said()).toEqual(["Hi"]);
  });

  it("sends a follow-up to the open task it is about", async () => {
    const t = setup();
    t.model
      .triage(newTask("Dinner", ["booking_confirmation"]))
      .agent(call({ name: "dining_search_venues", input: { area: "Lekki", cuisine: "" } }), call({ name: "dining_reserve", input: { venue_id: "ven_yellow", date: "2026-12-24", time: "19:00", party_size: 2 } }));
    t.send("Book dinner in Lekki");
    await t.harness.settle();
    const task = t.onlyTask();
    t.model.triage(json({ decision: "existing_task", task_id: task.id, title: "", checks: [], reply: "" })).agent(say("Noted, it's for two."));
    t.send("It's for two people");
    await t.harness.settle();
    expect(t.harness.stores.db.all("SELECT * FROM tasks")).toHaveLength(1);
    expect(JSON.stringify(t.model.requests.at(-1)?.messages)).toContain("It's for two people");
  });
});

describe("success is checked in code", () => {
  it("sends a finished plan that missed its checks back once, then fails", async () => {
    const t = setup();
    t.model.triage(newTask("Dinner", ["booking_confirmation"])).agent(say("All booked!"), say("Booked, honestly."));
    t.send("Book dinner");
    await t.harness.settle();
    expect(JSON.stringify(t.model.requests.at(-1)?.messages)).toContain("The task is not done yet: still no booking_confirmation");
    expect(t.onlyTask()).toMatchObject({ state: "failed", sendBacks: 1 });
    expect(t.said()).toEqual([`I couldn't finish "Dinner": it never got to where a table is booked and the venue gave a confirmation.`]);
  });

  it("closes a task with no checks when the work finishes", async () => {
    const t = setup();
    t.model.triage(newTask("Find a spot in Lekki", [])).agent(call({ name: "dining_search_venues", input: { area: "Lekki", cuisine: "" } }), say("Yellow Chilli in Lekki."));
    t.send("Where can I eat in Lekki?");
    await t.harness.settle();
    expect(t.onlyTask().state).toBe("done");
    expect(t.said()).toEqual(["Yellow Chilli in Lekki."]);
  });
});

describe("the calendar, as another domain on the same core", () => {
  it("adds an approved event and is done on its fact", async () => {
    const t = setup();
    t.model
      .triage(newTask("Gym on Friday", ["calendar_event"]))
      .agent(
        call({ name: "calendar_list_events", input: { from: "2026-12-25T00:00", to: "2026-12-26T00:00" } }),
        call({ name: "calendar_create_event", input: { title: "Gym", start: "2026-12-25T07:00", end: "2026-12-25T08:00" } }),
        say("Gym is on your calendar for Friday at 7."),
      );
    t.send("Put gym on my calendar Friday 7am");
    await t.harness.settle();
    t.approve();
    await t.harness.settle();
    expect(t.onlyTask()).toMatchObject({ state: "done", facts: { calendar_event: "evt_1" } });
    expect(t.services.calendar.events.size).toBe(1);
  });
});

describe("crashes", () => {
  it("reruns a task whose turn crashed, and fails it after three crashes in a row", async () => {
    const t = setup();
    const boom = () => {
      throw new Error("model down");
    };
    t.model.triage(newTask("Dinner", [])).agent(boom, say("Here you go."));
    t.send("Find dinner");
    await t.harness.settle();
    t.clock.advance(2_000);
    await t.harness.settle();
    expect(t.onlyTask().state).toBe("done");

    const u = setup();
    u.model.triage(newTask("Dinner", [])).agent(boom, boom, boom);
    u.send("Find dinner");
    for (let i = 0; i < 6; i++) {
      await u.harness.settle();
      u.clock.advance(60_000);
    }
    expect(u.onlyTask().state).toBe("failed");
    expect(u.said()).toEqual([`Something went wrong on my side with "Dinner", so I've stopped it.`]);
  });

  it("waits longer after each crash before running the same work again", async () => {
    const t = setup();
    const calls: number[] = [];
    const boom = () => {
      calls.push(Date.parse(t.clock.now().toISOString()));
      throw new Error("model down");
    };
    t.model.triage(newTask("Dinner", [])).agent(boom, boom, say("Here you go."));
    t.send("Find dinner");
    await t.harness.settle();
    await t.harness.settle();
    expect(calls).toHaveLength(1); // nothing reruns before the first wait (2s) is over
    t.clock.advance(2_000);
    await t.harness.settle();
    t.clock.advance(2_000);
    await t.harness.settle();
    expect(calls).toHaveLength(2); // the second wait is 4s
    t.clock.advance(2_000);
    await t.harness.settle();
    expect(t.onlyTask().state).toBe("done");
  });

  it("tells the person when a new message keeps failing before any task exists, and stops trying", async () => {
    const t = setup();
    let tries = 0;
    const boom = () => {
      tries++;
      throw new Error("credit balance is too low");
    };
    t.model.triage(boom, boom, boom);
    t.send("Book dinner");
    for (let i = 0; i < 8; i++) {
      await t.harness.settle();
      t.clock.advance(60_000);
    }
    expect(tries).toBe(3);
    expect(t.said()).toEqual(["I can't reach my model right now, so I couldn't act on that message. Please send it again in a little while."]);
    expect(t.harness.stores.inbox.untaken(OWNER)).toEqual([]);
  });
});

describe("the turn runner", () => {
  const step = (name: StepName, to: StepName | "end", mayGoTo: StepName[]): LoopStep => ({
    name,
    mayGoTo,
    run: async () => (to === "end" ? { kind: "end" } : { kind: "next", to }),
  });

  it("refuses a move a step did not list", async () => {
    const t = setup();
    const steps = { triage: step("triage", "exit", ["context"]), context: step("context", "end", []), agent_loop: step("agent_loop", "end", []), exit: step("exit", "end", []) };
    const state = { turnId: "turn_x", ownerId: OWNER, news: [], budget: { modelCalls: 0, startedAt: 0 } };
    await expect(runTurn(state, "triage", steps, (t.harness as any).deps)).rejects.toThrow("triage may not go to exit");
  });

  it(`stops after ${MAX_LOOP_STEPS_PER_TURN} loop steps`, async () => {
    const t = setup();
    const steps = {
      triage: step("triage", "context", ["context"]),
      context: step("context", "agent_loop", ["agent_loop"]),
      agent_loop: step("agent_loop", "exit", ["exit"]),
      exit: step("exit", "agent_loop", ["agent_loop"]),
    };
    const state = { turnId: "turn_y", ownerId: OWNER, news: [], budget: { modelCalls: 0, startedAt: 0 } };
    await expect(runTurn(state, "triage", steps, (t.harness as any).deps)).rejects.toThrow(`more than ${MAX_LOOP_STEPS_PER_TURN} loop steps`);
  });
});

describe("the model's view", () => {
  it("keeps the system prompt and tools byte-identical, and only appends to the conversation", async () => {
    const t = setup();
    t.model
      .triage(newTask("Dinner", ["booking_confirmation"]))
      .agent(call({ name: "dining_search_venues", input: { area: "Victoria Island", cuisine: "" } }), call({ name: "dining_reserve", input: { venue_id: "ven_alara", date: "2026-12-24", time: "19:00", party_size: 2 } }), say("Booked."));
    t.send("Book dinner");
    await t.harness.settle();
    t.approve();
    await t.harness.settle();
    const agent = t.model.requests.filter((r) => r.purpose === "agent");
    expect(new Set(agent.map((r) => r.system + JSON.stringify(r.tools))).size).toBe(1);
    for (let i = 1; i < agent.length; i++) {
      const before = JSON.stringify(agent[i - 1]!.messages);
      expect(JSON.stringify(agent[i]!.messages.slice(0, agent[i - 1]!.messages.length))).toBe(before);
    }
  });
});

describe("tool specs", () => {
  it("leave out the schema keywords strict tools refuse", async () => {
    const t = setup();
    const text = JSON.stringify(t.harness.tools.specs());
    for (const k of ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems"]) expect(text).not.toContain(`"${k}"`);
  });
});

describe("the crisis guard", () => {
  it("names real help first, calls no model, opens no task and saves nothing", async () => {
    const t = setup();
    t.send("honestly I just want to die, nothing matters");
    await t.harness.settle();
    expect(t.said()).toEqual([expect.stringContaining("please call 112 now")]);
    expect(t.said()[0]).not.toContain("set everything else aside");
    expect(t.model.requests).toHaveLength(0);
    expect(t.harness.stores.db.all("SELECT * FROM tasks")).toHaveLength(0);
    expect(t.harness.stores.memory.current(OWNER, 50)).toEqual([]);
  });

  it("tells the person how to help when the crisis is someone else's", async () => {
    const t = setup();
    t.send("my brother keeps saying he wants to die and I don't know what to do");
    await t.harness.settle();
    expect(t.said()).toEqual([expect.stringContaining("stay with them if you can")]);
    expect(t.model.requests).toHaveLength(0);
  });

  it("keeps the next messages in care, with no tools and nothing saved, until the person moves on", async () => {
    const t = setup();
    t.send("I want to end it all");
    await t.harness.settle();
    t.model.care((request) => {
      expect(request.tools ?? []).toEqual([]);
      expect(request.system).toContain("thinking about suicide or self-harm");
      return json({ about_it: true, reply: "I'm here. What's been weighing on you most?" });
    });
    t.send("I don't know, everything is just too much");
    await t.harness.settle();
    expect(t.said().at(-1)).toBe("I'm here. What's been weighing on you most?");
    expect(t.harness.stores.db.all("SELECT * FROM tasks")).toHaveLength(0);

    t.model.care(json({ about_it: false, reply: "" })).triage(newTask("Dinner", [])).agent(say("Here are some places."));
    t.send("thanks. can you find me dinner tonight?");
    await t.harness.settle();
    expect(t.said().at(-1)).toBe("Here are some places.");
    expect(t.harness.stores.care.active(OWNER, 24 * HOUR)).toBeUndefined();
  });

  it("still names help in care when the model can't be reached or read", async () => {
    const t = setup();
    t.send("I want to kill myself");
    await t.harness.settle();
    t.model.care(() => {
      throw new Error("model down");
    }, say("not json at all"));
    t.send("nobody would notice");
    await t.harness.settle();
    t.send("whatever");
    await t.harness.settle();
    expect(t.said().slice(1)).toEqual([expect.stringContaining("please call 112 now"), expect.stringContaining("please call 112 now")]);
  });

  it("leaves care after a day", async () => {
    const t = setup();
    t.send("I feel suicidal");
    await t.harness.settle();
    t.clock.advance(25 * HOUR);
    t.model.triage(json({ decision: "reply", task_id: "", title: "", checks: [], reply: "Morning!" }));
    t.send("good morning");
    await t.harness.settle();
    expect(t.said().at(-1)).toBe("Morning!");
  });

  it("leaves ordinary figures of speech alone", async () => {
    const t = setup();
    t.model.triage(json({ decision: "reply", task_id: "", title: "", checks: [], reply: "Ha, hang in there." }));
    t.send("this Lagos traffic is killing me");
    await t.harness.settle();
    expect(t.said()).toEqual(["Ha, hang in there."]);
  });
});
