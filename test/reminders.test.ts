import { describe, expect, it } from "vitest";
import { localOf, zonedToUtc } from "../src/core/time";
import { call, say } from "../src/model/scripted";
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

describe("reminders (decision 0022)", () => {
  it("sends the reminder at the local time asked, in the harness's words, with no model call", async () => {
    const t = setup();
    t.model
      .triage(newTask("Remind me to call the hotel", ["reminder_set"]))
      .agent((request) => {
        expect(JSON.stringify(request.messages)).toContain("in Africa/Lagos, the person's time zone (local 2026-12-23T11:00");
        return call({ name: "reminders_set", input: { text: "call the hotel", at: "2026-12-23T18:00" } });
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
    t.model.triage(newTask("Reminder", [])).agent(call({ name: "reminders_set", input: { text: "x", at: "2026-12-23T09:00" } }), (request) => {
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
      call({ name: "reminders_set", input: { text: "pay rent", at: "2026-12-24T09:00" } }),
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
    t.model.triage(newTask("Reminder", [])).agent(call({ name: "reminders_set", input: { text: "standup", at: "2026-12-23T09:00" } }), say("Set."));
    t.send("Remind me at 9am my time about standup");
    await t.harness.settle();
    expect(t.harness.stores.reminders.upcoming(OWNER)).toMatchObject([{ fireAt: "2026-12-23T14:00:00.000Z" }]);
  });
});
