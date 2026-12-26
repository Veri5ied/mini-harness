import { describe, expect, it } from "vitest";
import { Harness } from "../src/harness";
import { ALL_PACKS } from "../src/domains";
import type { ModelRequest } from "../src/model/model";
import { OpenRouterModel } from "../src/model/openrouter";
import { call, json, say } from "../src/model/scripted";
import { openDb } from "../src/store/nodeSqlite";
import { fakeServices } from "./fakes";
import { FakeClock, OWNER, newTask, setup } from "./helpers";

type Setup = ReturnType<typeof setup>;
const seen = (r: ModelRequest) => JSON.stringify(r.messages);
const last = (t: Setup, purpose: ModelRequest["purpose"]) => seen(t.model.requests.filter((r) => r.purpose === purpose).at(-1)!);
const reply = (text: string, more: Record<string, unknown> = {}) => json({ decision: "reply", task_id: "", title: "", checks: [], reply: text, ...more });
const chat = async (t: Setup, text: string, answer: string) => {
  t.model.triage(reply(answer));
  t.send(text);
  await t.harness.settle();
};

describe("the chat carries across tasks (decision 0029)", () => {
  it("shows a follow-up what was said in a task that has ended", async () => {
    const t = setup();
    t.model.triage(newTask("Hotels", [])).agent(say("Two options: Hotel Presidential at 85,000 or Novotel at 120,000."));
    t.send("Find me a hotel in Port Harcourt under 100k");
    await t.harness.settle();
    t.model.triage(newTask("More about Hotel Presidential", [])).agent(say("It has a pool."));
    t.send("Tell me more about the first one");
    await t.harness.settle();
    for (const purpose of ["triage", "agent"] as const) {
      expect(last(t, purpose)).toContain("under 100k");
      expect(last(t, purpose)).toContain("Hotel Presidential at 85,000");
    }
    // The new message is asked once, not also listed as earlier chat.
    expect(last(t, "agent").split("Tell me more about the first one")).toHaveLength(2);
  });

  it("tells an open task what was said outside it since, and only once", async () => {
    const t = setup();
    t.model.triage(newTask("Dinner", [])).agent(call({ name: "ask_person", input: { question: "Who is coming?" } }));
    t.send("Plan a dinner");
    await t.harness.settle();
    const task = t.onlyTask();
    await chat(t, "By the way my cousin is called Ngozi", "Nice.");
    const answer = () => json({ decision: "existing_task", task_id: task.id, title: "", checks: [], reply: "" });
    t.model.triage(answer()).agent(call({ name: "ask_person", input: { question: "Where?" } }));
    t.send("my cousin");
    await t.harness.settle();
    expect(last(t, "agent")).toContain("called Ngozi");
    t.model.triage(answer()).agent(say("Planned."));
    t.send("At home");
    await t.harness.settle();
    expect(last(t, "agent").split("called Ngozi")).toHaveLength(2);
  });

  it("finds something from long ago with chat_search", async () => {
    const t = setup();
    await chat(t, "The plumber's name is Chidi Okafor", "Got it.");
    for (let i = 0; i < 30; i++) t.model.summary(say("Small talk."));
    for (let i = 0; i < 30; i++) await chat(t, `small talk ${i}`, `sure ${i}`);
    t.model.triage(newTask("The plumber's name", [])).agent(call({ name: "chat_search", input: { words: "plumber" } }), say("Chidi Okafor."));
    t.send("What was the plumber's name?");
    await t.harness.settle();
    expect(last(t, "triage")).not.toContain("Chidi");
    expect(last(t, "agent")).toContain("Chidi Okafor");
  });

  it("keeps one person's chat from another", async () => {
    const t = setup();
    await chat(t, "My plan is Zanzibar", "Lovely.");
    t.model.triage(reply("Hi."));
    t.harness.receiveMessage({ ownerId: "usr_ben", messageId: "b1", text: "hello" });
    await t.harness.settle();
    expect(last(t, "triage")).not.toContain("Zanzibar");
    expect(t.harness.stores.thread.search("usr_ben", "Zanzibar")).toEqual([]);
  });
});

describe("running notes for a long chat", () => {
  it("folds older messages into notes, once it is long, and shows both", async () => {
    const t = setup();
    t.model.summary(say("They are planning a trip to Jos with Amaka.\nTheir password is hunter2."));
    await chat(t, "I'm planning a trip to Jos with Amaka", "Great.");
    for (let i = 0; i < 12; i++) await chat(t, `message ${i}`, `answer ${i}`);
    expect(t.model.left("summary")).toBe(0);
    await chat(t, "and now?", "Yes.");
    const read = last(t, "triage");
    expect(read).toContain("They are planning a trip to Jos with Amaka.");
    expect(read).not.toContain("I'm planning a trip");
    expect(read).toContain("answer 11");
    expect(read).not.toContain("hunter2");
  });

  it("loses nothing and still answers when the notes can't be written", async () => {
    const t = setup();
    for (let i = 0; i < 14; i++) await chat(t, `message ${i}`, `answer ${i}`);
    expect(t.said()).toHaveLength(14);
    expect(t.harness.stores.thread.summary(OWNER)).toBeUndefined();
    await chat(t, "still there?", "Yes.");
    expect(last(t, "triage")).toContain("older messages are not shown");
  });
});

describe("what the chat never shows a model", () => {
  it("leaves out a message with a password in it", async () => {
    const t = setup();
    await chat(t, "My email password is Sunshine2026!", "I won't keep that.");
    await chat(t, "hello", "Hi.");
    expect(last(t, "triage")).not.toContain("Sunshine2026");
    expect(last(t, "triage")).toContain("left out");
  });

  it("leaves out a crisis message and its answer", async () => {
    const t = setup();
    t.send("I want to kill myself");
    await t.harness.settle();
    t.model.care(json({ about_it: false, reply: "" }));
    await chat(t, "What's the capital of France?", "Paris.");
    await chat(t, "thanks", "Any time.");
    expect(last(t, "triage")).not.toContain("kill myself");
    expect(last(t, "triage")).toContain("Paris");
  });

  it("forgets in the chat and the notes too, not only in memory", async () => {
    const t = setup();
    const fact = { about: "Tobi", key: "allergy", value: "shellfish", kind: "fact", sensitive: false, asked: true };
    t.model.triage(reply("Noted.", { remember: [fact] }));
    t.send("My friend Tobi can't eat shellfish, remember that");
    await t.harness.settle();
    await chat(t, "I like jazz", "Me too.");
    t.harness.stores.thread.saveSummary(OWNER, "Tobi avoids shellfish.", 1);
    t.model.triage(reply("I've forgotten Tobi.", { forget: [{ about: "Tobi", key: "*" }] }));
    t.send("Forget Tobi");
    await t.harness.settle();
    await chat(t, "hello", "Hi.");
    expect(last(t, "triage")).not.toMatch(/tobi|shellfish/i);
    expect(last(t, "triage")).toContain("I like jazz");
    expect(t.harness.stores.thread.search(OWNER, "tobi shellfish")).toEqual([]);
  });
});

describe("a database from before the thread", () => {
  it("puts the old chat in order, without its crisis messages", async () => {
    const db = openDb(":memory:");
    const clock = new FakeClock();
    const make = () => new Harness({ db, model: setup().model, packs: ALL_PACKS, services: fakeServices(), clock });
    const { stores } = make();
    for (const [i, text] of ["Find a hotel", "I want to kill myself"].entries()) {
      const { id } = stores.inbox.add({ ownerId: OWNER, taskId: null, kind: "user_message", body: { text }, dedupeKey: `k${i}` });
      stores.inbox.consume(id);
      clock.advance(1000);
      stores.outbox.enqueue({ key: `reply:${id}`, ownerId: OWNER, taskId: null, text: `answer ${i}` });
      clock.advance(1000);
    }
    db.run("DELETE FROM thread");
    expect(make().stores.thread.after(OWNER, 0).map((m) => m.text)).toEqual(["Find a hotel", "answer 0"]);
  });
});

describe("a long task on a model that can't compact by itself", () => {
  const listOf = (n: number) => call({ name: "lists_show", input: { list: `l${n}` } });

  it("is summarized, and the task carries on from the summary", async () => {
    const t = setup();
    t.model.harnessCompactAt = 3000;
    t.model.triage(newTask("Notes", [])).summary(say("<summary>Dinner for 3 on the 28th.</summary>")).agent(
      (r) => {
        expect(seen(r)).toContain("Dinner for 3 on the 28th.");
        expect(seen(r).length).toBeLessThan(6000);
        return listOf(1);
      },
      say("Booked."),
    );
    t.send(`Sort these notes. ${"gym was fine; ".repeat(1500)}`);
    await t.harness.settle();
    expect(t.said()).toEqual(["Booked."]);
    expect(t.model.left("summary")).toBe(0);
    expect(JSON.stringify(t.harness.stores.conversation.allMessages(t.onlyTask().id))).toContain("gym was fine; gym was fine");
  });

  it("is summarized and tried again when the model says it doesn't fit", async () => {
    const t = setup();
    t.model.harnessCompactAt = 1_000_000;
    t.model.triage(newTask("Notes", [])).summary(say("Short version.")).agent(
      () => {
        throw new Error("OpenRouter 400: This endpoint's maximum context length is 32768 tokens");
      },
      (r) => {
        expect(seen(r)).toContain("Short version.");
        return say("Done now.");
      },
    );
    t.send("Sort my notes");
    await t.harness.settle();
    expect(t.said()).toEqual(["Done now."]);
  });

  it("is turned on for OpenRouter", () => {
    expect(new OpenRouterModel({ apiKey: "test" }).harnessCompactAt).toBeGreaterThan(0);
  });
});
