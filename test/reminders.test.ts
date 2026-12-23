import { describe, expect, it } from "vitest";
import { localOf, zonedToUtc } from "../src/core/time";
import { whenOf } from "../src/domains/reminders";
import { call, json, say } from "../src/model/scripted";
import { HOUR, OWNER, newTask, setup } from "./helpers";

describe("local times (decision 0022)", () => {
  it("turns a wall-clock time in a time zone into the right instant", () => {
    expect(zonedToUtc("2026-12-23T18:00", "Africa/Lagos")?.toISOString()).toBe("2026-12-23T17:00:00.000Z");
    expect(zonedToUtc("2026-07-01T09:00", "Europe/London")?.toISOString()).toBe("2026-07-01T08:00:00.000Z");
    expect(zonedToUtc("2026-12-01T09:00", "America/New_York")?.toISOString()).toBe("2026-12-01T14:00:00.000Z");
    expect(localOf(new Date("2026-12-23T17:00:00Z"), "Africa/Lagos")).toBe("2026-12-23T18:00");
  });

  it("refuses an hour that a clock change skips, and a malformed time", () => {
    expect(zonedToUtc("2026-03-29T01:30", "Europe/London")).toBeUndefined();
    expect(zonedToUtc("6pm", "Africa/Lagos")).toBeUndefined();
  });
});

describe("the time a reminder names (decision 0022)", () => {
  const now = new Date("2026-12-23T10:00:00Z"); // Wednesday, 11:00 in Lagos
  it("works out today, tomorrow, the next weekday, a date and minutes from now", () => {
    expect(whenOf({ date: "today", time: "18:00", in_minutes: 0 }, now, "Africa/Lagos")).toEqual(new Date("2026-12-23T17:00:00Z"));
    expect(whenOf({ date: "Tomorrow", time: "9:00", in_minutes: 0 }, now, "Africa/Lagos")).toEqual(new Date("2026-12-24T08:00:00Z"));
    expect(whenOf({ date: "friday", time: "08:30", in_minutes: 0 }, now, "Africa/Lagos")).toEqual(new Date("2026-12-25T07:30:00Z"));
    expect(whenOf({ date: "wednesday", time: "08:30", in_minutes: 0 }, now, "Africa/Lagos")).toEqual(new Date("2026-12-30T07:30:00Z"));
    expect(whenOf({ date: "2027-01-05", time: "12:00", in_minutes: 0 }, now, "Africa/Lagos")).toEqual(new Date("2027-01-05T11:00:00Z"));
    expect(whenOf({ date: "", time: "", in_minutes: 20 }, now, "Africa/Lagos")).toEqual(new Date("2026-12-23T10:20:00Z"));
  });

  it("says what is wrong with a time it can't read", () => {
    expect(whenOf({ date: "soon", time: "18:00", in_minutes: 0 }, now, "Africa/Lagos")).toContain("give the date as");
    expect(whenOf({ date: "today", time: "6pm", in_minutes: 0 }, now, "Africa/Lagos")).toContain("HH:mm");
  });
});

describe("reminders (decision 0022)", () => {
  it("sends the reminder at the local time asked, in the harness's words, with no model call", async () => {
    const t = setup();
    t.model
      .triage(newTask("Remind me to call the hotel", ["reminder_set"]))
      .agent((request) => {
        expect(JSON.stringify(request.messages)).toContain("in Africa/Lagos, the person's time zone (local 2026-12-23T11:00");
        return call({ name: "reminders_set", input: { text: "call the hotel", date: "today", time: "18:00", in_minutes: 0, repeat: "none" } });
      }, say("I'll remind you at 6pm."));
    t.send("Remind me at 6pm to call the hotel");
    await t.harness.settle();
    expect(t.onlyTask().state).toBe("done");
    expect(t.said()).toEqual(["I'll remind you at 6pm."]);

    const calls = t.model.requests.length;
    t.clock.advance(6 * HOUR + 59 * 60_000);
    await t.harness.settle();
    expect(t.said()).toHaveLength(1);
    t.clock.advance(60_000);
    await t.harness.settle();
    await t.harness.settle();
    expect(t.said().at(-1)).toBe("⏰ Reminder: call the hotel");
    expect(t.said().filter((s) => s.includes("Reminder"))).toHaveLength(1);
    expect(t.model.requests.length).toBe(calls);
  });

  it("refuses a time that has passed, and says what time it is", async () => {
    const t = setup();
    t.model.triage(newTask("Reminder", [])).agent(call({ name: "reminders_set", input: { text: "x", date: "today", time: "09:00", in_minutes: 0, repeat: "none" } }), (request) => {
      expect(JSON.stringify(request.messages.at(-1))).toContain("has already passed; it is now 2026-12-23T11:00");
      return say("That time has passed. When should I remind you?");
    });
    t.send("Remind me at 9am");
    await t.harness.settle();
    expect(t.harness.stores.reminders.upcoming(OWNER)).toEqual([]);
  });

  it("lists and cancels only the person's own reminders, and a cancelled one never goes out", async () => {
    const t = setup();
    t.model.triage(newTask("Reminders", [])).agent(
      call({ name: "reminders_set", input: { text: "pay rent", date: "tomorrow", time: "09:00", in_minutes: 0, repeat: "none" } }),
      call({ name: "reminders_list", input: {} }),
      (request) => {
        const id = /(rem_[a-z0-9]+)/i.exec(JSON.stringify(request.messages.at(-1)))![1]!;
        return call({ name: "reminders_cancel", input: { id } });
      },
      say("Cancelled."),
    );
    t.send("Remind me tomorrow at 9 to pay rent. Actually, cancel that.");
    await t.harness.settle();
    expect(t.harness.stores.reminders.upcoming(OWNER)).toEqual([]);
    t.clock.advance(48 * HOUR);
    await t.harness.settle();
    expect(t.said().some((s) => s.includes("pay rent"))).toBe(false);
  });

  it("uses each person's own time zone", async () => {
    const t = setup({ timeZoneOf: () => "America/New_York" });
    t.model.triage(newTask("Reminder", [])).agent(call({ name: "reminders_set", input: { text: "standup", date: "2026-12-23", time: "09:00", in_minutes: 0, repeat: "none" } }), say("Set."));
    t.send("Remind me at 9am my time about standup");
    await t.harness.settle();
    expect(t.harness.stores.reminders.upcoming(OWNER)).toMatchObject([{ fireAt: "2026-12-23T14:00:00.000Z" }]);
  });
});

describe("what a task to find something needs (decision 0018)", () => {
  it("drops checks a model attached to a lookup, so finding a number can't fail for want of a reply", async () => {
    const t = setup();
    t.model
      .triage(json({ decision: "new_task", task_id: "", title: "Hotel phone", goal: "find", checks: ["external_reply"], reply: "", remember: [], forget: [] }))
      .agent(say("The front desk is +234 816 282 3170."));
    t.send("Find the phone number for Coral Reef Hotel");
    await t.harness.settle();
    expect(t.onlyTask()).toMatchObject({ state: "done", checks: [] });
    expect(t.said()).toEqual(["The front desk is +234 816 282 3170."]);
  });
});

describe("asking the person (decision 0022)", () => {
  it("won't ask them the date or their time zone, and hands Kid both instead", async () => {
    const t = setup();
    t.model
      .triage(newTask("Reminder", ["reminder_set"]))
      .agent(call({ name: "ask_person", input: { question: "What is the exact date for tomorrow, and your time zone?" } }), (request) => {
        expect(JSON.stringify(request.messages.at(-1))).toContain("local 2026-12-23T11:00) in Africa/Lagos");
        return call({ name: "reminders_set", input: { text: "call Ada", date: "tomorrow", time: "09:00", in_minutes: 0, repeat: "none" } });
      }, say("I'll remind you tomorrow at 9."));
    t.send("Remind me tomorrow at 9am to call Ada");
    await t.harness.settle();
    expect(t.onlyTask().state).toBe("done");
    expect(t.said()).toEqual(["I'll remind you tomorrow at 9."]);
  });
});
